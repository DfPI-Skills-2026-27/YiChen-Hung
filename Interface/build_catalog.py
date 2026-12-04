"""Build an original cross-modal index from the collected IKEA, motion and GLB data."""
from __future__ import annotations

import json
import math
import re
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "ikea"
OUT = ROOT / "generated"
OUT.mkdir(exist_ok=True)


def load_json(path: Path, fallback):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return fallback


def slug(value: str) -> set[str]:
    words = re.findall(r"[a-z0-9]+", value.lower().replace("_", " "))
    stop = {"the", "with", "and", "for", "of", "set", "cm", "ikea"}
    return {word for word in words if len(word) > 2 and word not in stop}


def canonical_room(value: str) -> str:
    name = str(value or "Unsorted").upper()
    return name[:-5] if name.endswith("_ROOM") else name


def motion_drawing(signature: dict, seed: int) -> list[list[float]]:
    """Translate pose statistics into a repeatable 2D Lissajous drawing path."""
    span = max(0.15, min(1.8, float(signature.get("avg_hand_span", 0.75))))
    velocity = max(0.02, min(1.0, float(signature.get("avg_velocity", 0.2))))
    symmetry = max(0.0, min(1.0, float(signature.get("symmetry_score", 0.6))))
    elevation = max(-1.0, min(1.0, float(signature.get("avg_elevation", 0.0))))
    vertical = max(0.0, min(1.0, float(signature.get("vertical_ratio", 0.5))))
    fx = 2 + seed % 4
    fy = 3 + round((1 - symmetry) * 3) + seed % 2
    phase = seed * 0.37
    radius_x = min(0.46, 0.19 + span * 0.19)
    radius_y = min(0.43, 0.17 + velocity * 0.18 + vertical * 0.06)
    points = []
    for i in range(96):
        t = 2 * math.pi * i / 95
        x = 0.5 + radius_x * math.sin(fx * t + phase) * (0.82 + symmetry * 0.18)
        y = 0.5 + elevation * 0.13 + radius_y * math.sin(fy * t) * (1 - vertical * 0.16)
        points.append([round(max(0.02, min(0.98, x)), 4), round(max(0.02, min(0.98, y)), 4)])
    return points


def main() -> None:
    report = load_json(DATA / "yolo_object_analysis.json", [])
    motion = load_json(DATA / "motion_catalog.json", [])
    catalog = load_json(DATA / "auto_catalog.json", {"catalog": {}, "metadata": {}})
    # The annotated folder contains analysis/markup companions. Keep the public
    # image catalogue strictly on the curated, unannotated Images_Valid set.
    valid_dir = DATA / "Images_Valid"
    valid_images = {path.name for path in valid_dir.iterdir() if path.is_file()} if valid_dir.is_dir() else set()

    images = []
    for module_index, record in enumerate(report):
        filename = Path(record.get("filename", "")).name
        # Do not fall back to Images_Annotated or the broader Images folder.
        if not filename or filename not in valid_images:
            continue
        rel = "Images_Valid/" + filename
        annotated = "Images_Annotated/" + filename
        images.append({
            "id": "image:" + filename, "modality": "image",
            "title": Path(filename).stem,
            "room": canonical_room(record.get("room_type", "Unsorted")), "path": rel,
            "room_module_index": module_index,
            "annotated_path": annotated if (DATA / annotated).is_file() else None,
            "object_count": record.get("object_count", len(record.get("detections", []))),
            "objects": record.get("unique_objects", []),
            "detections": record.get("detections", []),
        })

    room_counts = Counter(item["room"] for item in images)

    motions = []
    for record in motion:
        signature = record.get("kinematic_signature", {})
        filename = record.get("filename", "")
        motions.append({
            "id": "motion:" + filename, "modality": "motion", "title": record.get("action_label", filename),
            "source_id": int(record.get("id", 0)), "matched_room": str(record.get("matched_room", record.get("room", "Unsorted"))),
            "room": canonical_room(record.get("matched_room", "Unsorted")),
            "path": record.get("relative_path", "").replace("\\", "/"),
            "thumbnail": record.get("thumbnail_path", "").replace("\\", "/"),
            "tags": record.get("action_tags", []), "objects": record.get("detected_objects", []),
            "signature": signature, "drawing": motion_drawing(signature, int(record.get("id", 0))),
        })

    model_dir = DATA / "Models_3D"
    models = []
    image_tokens = [(item, slug(item["title"]) | slug(" ".join(item["objects"]))) for item in images]
    for model_path in sorted(model_dir.glob("*.glb")):
        name = model_path.stem.replace("__", " ").replace("_", " ")
        tokens = slug(name)
        candidates = []
        for image, tokens2 in image_tokens:
            overlap = len(tokens & tokens2) / max(1, len(tokens | tokens2))
            if image["room"].replace("_", " ").lower() in name.lower():
                overlap += 0.18
            if overlap > 0:
                candidates.append((overlap, image))
        linked_image = max(candidates, key=lambda pair: pair[0])[1]["id"] if candidates else None
        models.append({
            "id": "model:" + model_path.name, "modality": "3d", "title": name,
            "room": canonical_room(next((room for room in catalog.get("metadata", {}) if room.lower().replace("_", " ") in name.lower()), "Furniture")),
            "path": "Models_3D/" + model_path.name, "bytes": model_path.stat().st_size,
            "linked_image": linked_image,
            # the older whole-room models stay in the index for photo pairing but are not listed in the archive
            "legacy_room": True,
        })

    # Parametric furniture built by blender_furniture.py: one GLB per detected piece, linked to its photo.
    objects = []
    manifest = load_json(DATA / "Models_Objects" / "objects_manifest.json", [])
    image_ids = {item["id"] for item in images}
    for row in manifest:
        glb = DATA / "Models_Objects" / str(row.get("file", ""))
        linked = "image:" + str(row.get("image", ""))
        if not glb.is_file() or linked not in image_ids:
            continue
        objects.append({
            "id": "object:" + glb.name, "modality": "3d", "kind": "object",
            "title": f"{row.get('label', 'object')} · {Path(str(row.get('image', ''))).stem}",
            "room": canonical_room(row.get("room", "Furniture")), "path": "Models_Objects/" + glb.name,
            "bytes": glb.stat().st_size, "linked_image": linked, "label": row.get("label"),
            "source_label": row.get("source_label"), "confidence": row.get("confidence"),
            "bbox_norm": row.get("bbox_norm"), "color": row.get("color"), "dims": row.get("dims"),
        })
    models = objects + models   # single furniture pieces first, the older room models after them
    by_image = {}
    for obj in objects:
        by_image.setdefault(obj["linked_image"], []).append(obj["id"])
    for item in images:
        item["furniture_objects"] = by_image.get(item["id"], [])

    # Connect the datasets through shared room and object vocabulary.
    for motion_item in motions:
        action_terms = slug(motion_item["title"] + " " + " ".join(motion_item["tags"]) + " " + " ".join(motion_item["objects"]))
        same_room = [item for item in images if canonical_room(item["room"]) == canonical_room(motion_item["room"])]
        scored = []
        for item in same_room:
            shared = action_terms & slug(" ".join(item["objects"]) + " " + item["title"])
            score = len(shared) / max(1, len(action_terms))
            if score:
                scored.append((score, item))
        motion_item["related_images"] = [item["id"] for _, item in sorted(scored, key=lambda pair: pair[0], reverse=True)[:4]]

    for model in models:
        model["search_terms"] = sorted(slug(model["title"]))
    for item in images:
        item["search_terms"] = sorted(slug(item["title"] + " " + item["room"] + " " + " ".join(item["objects"])))
    for item in motions:
        item["search_terms"] = sorted(slug(item["title"] + " " + item["room"] + " " + " ".join(item["tags"]) + " " + " ".join(item["objects"])))

    result = {
        "meta": {"image_count": len(images), "motion_count": len(motions), "model_count": len(models), "object_count": len(objects),
                 "room_counts": dict(room_counts), "generated_motion_paths": len(motions),
                 "method": "Local cross-modal index + deterministic pose-to-drawing translation"},
        "room_metadata": catalog.get("metadata", {}),
        "items": images + motions + models,
    }
    target = OUT / "catalog_index.json"
    target.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    print(f"Built {target}: {len(images)} images, {len(motions)} motion clips, {len(models)} GLB models "
          f"({len(objects)} furniture objects), {len(motions)} generated paths")


if __name__ == "__main__":
    main()
