"""Build one white-model GLB per detected piece of furniture, inside Blender.

Run through Blender (normally via make_furniture.py from Jupyter):
    blender --background --factory-startup --python blender_furniture.py -- --limit 10

Reads  ikea/yolo_object_analysis.json and ikea/Images_Valid/
Writes ikea/Models_Objects/<photo>__<index>_<type>.glb and ikea/Models_Objects/objects_manifest.json
Files that already exist are skipped, so an interrupted run can simply be started again.
"""
import argparse
import json
import sys
from pathlib import Path

import bpy

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from furniture_plan import collect_jobs  # noqa: E402

DATA = HERE / "ikea"
OUT = DATA / "Models_Objects"


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser(description="Parametric furniture GLBs from YOLO detections")
    ap.add_argument("--limit", type=int, default=0, help="build at most N new pieces (0 = all)")
    ap.add_argument("--min-conf", type=float, default=0.45, help="minimum detection confidence")
    ap.add_argument("--per-image", type=int, default=4, help="pieces per photo, one per furniture type")
    ap.add_argument("--labels", default="", help="comma-separated furniture types to build, e.g. couch,cabinet")
    ap.add_argument("--rebuild", action="store_true", help="rebuild files that already exist")
    return ap.parse_args(argv)


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete()
    for block in (bpy.data.meshes, bpy.data.materials):
        for item in list(block):
            if item.users == 0:
                block.remove(item)


def make_material(name, rgb):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (rgb[0], rgb[1], rgb[2], 1.0)
        bsdf.inputs["Roughness"].default_value = 0.75
    mat.diffuse_color = (rgb[0], rgb[1], rgb[2], 1.0)
    return mat


def to_blender(at):
    """Plan coordinates are Y up with the front on +z; Blender is Z up with the front on -y."""
    x, y, z = at
    return (x, -z, y)


def add_part(part, materials):
    shape, size = part["shape"], part["size"]
    loc = to_blender(part["at"])
    if shape == "box":
        w, h, d = size
        bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
        obj = bpy.context.active_object
        obj.scale = (w, d, h)
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        soft = float(part.get("soft", 0))
        if soft > 0:
            bevel = obj.modifiers.new("Soft", "BEVEL")
            bevel.width = min(w, h, d) * 0.45 * soft
            bevel.segments = 2 + int(soft * 3)
            bevel.limit_method = "NONE"
            bpy.ops.object.modifier_apply(modifier=bevel.name)
    elif shape == "cyl":
        rb, h, rt = size
        bpy.ops.mesh.primitive_cone_add(vertices=24, radius1=rb, radius2=rt, depth=h, location=loc)
        obj = bpy.context.active_object
    else:
        bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12, radius=size[0], location=loc)
        obj = bpy.context.active_object
        bpy.ops.object.shade_smooth()
    tone = int(round(float(part.get("tone", 0)) * 4))
    obj.data.materials.append(materials[min(tone, len(materials) - 1)])
    return obj


def build(job):
    clear_scene()
    base = job["color"]
    # five tones: the detected colour and progressively darker versions for legs, frames and handles
    materials = [make_material(f"{job['label']}_{i}", [c * (1 - 0.14 * i) for c in base]) for i in range(5)]
    objs = [add_part(part, materials) for part in job["plan"]["parts"]]
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    piece = bpy.context.active_object
    piece.name = job["label"].replace(" ", "_")
    target = OUT / job["file"]
    bpy.ops.export_scene.gltf(filepath=str(target), export_format="GLB", use_selection=False, export_apply=True)
    return target


def main():
    args = parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    report = json.loads((DATA / "yolo_object_analysis.json").read_text(encoding="utf-8"))
    labels = {s.strip() for s in args.labels.split(",") if s.strip()} or None
    jobs = collect_jobs(report, DATA / "Images_Valid", min_conf=args.min_conf, per_image=args.per_image, labels=labels)
    manifest_path = OUT / "objects_manifest.json"
    manifest = {}
    if manifest_path.is_file():
        try:
            manifest = {row["file"]: row for row in json.loads(manifest_path.read_text(encoding="utf-8"))}
        except (OSError, ValueError, KeyError):
            manifest = {}
    built = skipped = failed = 0
    for job in jobs:
        target = OUT / job["file"]
        if target.is_file() and not args.rebuild:
            skipped += 1
            manifest.setdefault(job["file"], {k: v for k, v in job.items() if k != "plan"} | {"dims": job["plan"]["dims"]})
            continue
        if args.limit and built >= args.limit:
            break
        try:
            build(job)
            manifest[job["file"]] = {k: v for k, v in job.items() if k != "plan"} | {"dims": job["plan"]["dims"]}
            built += 1
            print(f"[{built}] {job['file']}", flush=True)
        except Exception as exc:  # keep going with the next piece
            failed += 1
            print(f"FAILED {job['file']}: {exc}", flush=True)
        if built % 20 == 0:
            manifest_path.write_text(json.dumps(list(manifest.values()), ensure_ascii=False, indent=1), encoding="utf-8")
    manifest_path.write_text(json.dumps(list(manifest.values()), ensure_ascii=False, indent=1), encoding="utf-8")
    # which pieces each photo produced, for reading at a glance
    by_photo = {}
    for row in manifest.values():
        by_photo.setdefault(row["image"], []).append({"file": row["file"], "label": row["label"], "dims": row.get("dims")})
    (OUT / "objects_by_photo.json").write_text(json.dumps(by_photo, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"DONE built={built} skipped={skipped} failed={failed} total_jobs={len(jobs)} manifest={manifest_path}", flush=True)


main()
