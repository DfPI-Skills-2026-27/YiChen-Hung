"""Small stdio MCP server exposing Blender GLB preview rendering."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MODEL_DIR = (ROOT / "ikea" / "Models_3D").resolve()
GENERATED = ROOT / "generated"
GENERATED.mkdir(exist_ok=True)
ROOM_BLEND = ROOT / "Room.blend"
ROOM_TEMPLATE = GENERATED / "room_module_template.blend"


def blender_exe() -> str | None:
    configured = os.environ.get("BLENDER_EXE")
    if configured and Path(configured).is_file():
        return configured
    found = shutil.which("blender")
    if found:
        return found
    root = Path(os.environ.get("PROGRAMFILES", r"C:\Program Files")) / "Blender Foundation"
    candidates = list(root.glob("Blender */blender.exe"))
    candidates.sort(key=lambda item: tuple(int(n) for n in re.findall(r"\d+", item.parent.name)), reverse=True)
    return str(next((candidate for candidate in candidates if candidate.is_file()), "")) or None


def render_glb(arguments: dict) -> dict:
    raw = str(arguments.get("model_path", ""))
    model = (MODEL_DIR / raw).resolve()
    try:
        model.relative_to(MODEL_DIR)
    except ValueError:
        raise ValueError("Model path must stay inside the local GLB catalogue.")
    if model.suffix.lower() != ".glb" or not model.is_file():
        raise ValueError("Choose a valid .glb file from ikea/Models_3D.")
    exe = blender_exe()
    if not exe:
        raise RuntimeError("Blender was not found. Install Blender or set BLENDER_EXE, then try again.")
    output_name = f"blender_{uuid.uuid4().hex[:10]}.png"
    output_path = GENERATED / output_name
    script = r'''import bpy, math, sys
from mathutils import Vector
argv = sys.argv[sys.argv.index("--") + 1:]
source, target = argv
bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete(use_global=False)
bpy.ops.import_scene.gltf(filepath=source)
objects = [o for o in bpy.context.scene.objects if o.type == "MESH"]
if not objects: raise RuntimeError("This GLB contains no mesh objects")
corners = [o.matrix_world @ Vector(corner) for o in objects for corner in o.bound_box]
mins = Vector((min(v.x for v in corners), min(v.y for v in corners), min(v.z for v in corners)))
maxs = Vector((max(v.x for v in corners), max(v.y for v in corners), max(v.z for v in corners)))
center = (mins + maxs) / 2
span = max(maxs - mins)
scene = bpy.context.scene
scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items.keys() else "BLENDER_EEVEE"
scene.render.resolution_x = 720
scene.render.resolution_y = 720
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.film_transparent = False
scene.world.color = (0.12, 0.14, 0.13)
def aim(obj, point): obj.rotation_euler = (Vector(point) - obj.location).to_track_quat("-Z", "Y").to_euler()
cam_data = bpy.data.cameras.new("Catalog camera")
cam = bpy.data.objects.new("Catalog camera", cam_data)
scene.collection.objects.link(cam)
cam.location = center + Vector((span * 1.8, -span * 2.4, span * 1.8))
aim(cam, center)
cam.data.type = "ORTHO"
cam.data.ortho_scale = span * 2.0
scene.camera = cam
for name, offset, power, size in [("Key",(1,-2,3),1200,span*2.2),("Fill",(-2,-1,1.5),700,span*2.0),("Rim",(1,2,2),900,span*1.7)]:
    data = bpy.data.lights.new(name,"AREA"); data.energy=power; data.shape="DISK"; data.size=size
    lamp=bpy.data.objects.new(name,data); scene.collection.objects.link(lamp); lamp.location=center+Vector(offset)*span; aim(lamp,center)
scene.view_settings.view_transform = "Standard"
scene.view_settings.look = "Medium High Contrast"
scene.render.filepath = target
bpy.ops.render.render(write_still=True)
'''
    with tempfile.TemporaryDirectory(prefix="catalog_blender_") as temp:
        script_path = Path(temp) / "render_catalog_model.py"
        script_path.write_text(script, encoding="utf-8")
        result = subprocess.run([exe, "--background", "--factory-startup", "--python", str(script_path), "--", str(model), str(output_path)], capture_output=True, text=True, timeout=180)
    if result.returncode != 0 or not output_path.is_file():
        error = (result.stderr or result.stdout or "Blender render failed")[-1600:]
        raise RuntimeError(error)
    return {"preview_url": f"/generated/{output_name}", "model": model.name, "software": "Blender via MCP"}


def ensure_room_template(exe: str) -> None:
    """Cache one of the repeated Room.blend modules for faster future builds."""
    if ROOM_TEMPLATE.is_file() and ROOM_TEMPLATE.stat().st_mtime >= ROOM_BLEND.stat().st_mtime:
        return
    if not ROOM_BLEND.is_file():
        raise RuntimeError("Room.blend was not found beside the interface scripts.")
    prep_script = r'''import bpy, sys
target=sys.argv[sys.argv.index("--")+1]
scene=bpy.context.scene
modules=sorted([o for o in scene.objects if o.name.startswith("Shell_Base") and o.type=="MESH"],key=lambda o:(o.location.x,o.location.y))
if not modules: raise RuntimeError("Room.blend contains no Shell_Base room modules.")
base=modules[0]
group=[o for o in list(scene.objects) if o.type not in {"CAMERA","LIGHT"} and min(modules,key=lambda b:(o.location.x-b.location.x)**2+(o.location.y-b.location.y)**2)==base]
if not group: raise RuntimeError("Could not isolate a room module from Room.blend.")
bpy.ops.object.select_all(action="DESELECT")
for obj in list(scene.objects):
    if obj not in group or obj.type in {"CAMERA","LIGHT"}: obj.select_set(True)
if bpy.context.selected_objects:
    bpy.context.view_layer.objects.active=bpy.context.selected_objects[0]
    bpy.ops.object.delete(use_global=False)
try:
    bpy.ops.outliner.orphans_purge(do_recursive=True)
except Exception:
    pass
bpy.ops.wm.save_as_mainfile(filepath=target)
'''
    with tempfile.TemporaryDirectory(prefix="room_template_blender_") as temp:
        script_path = Path(temp) / "extract_room_template.py"
        script_path.write_text(prep_script, encoding="utf-8")
        result = subprocess.run([exe, "--background", str(ROOM_BLEND), "--python", str(script_path), "--", str(ROOM_TEMPLATE)], capture_output=True, text=True, timeout=600)
    if result.returncode != 0 or not ROOM_TEMPLATE.is_file():
        error = (result.stderr or result.stdout or "Room module cache creation failed")[-1800:]
        raise RuntimeError(error)


def render_connected_rooms(arguments: dict) -> dict:
    """Arrange the matched catalogue GLBs in a honeycomb layout. No walls or floors are generated."""
    rooms = arguments.get("rooms") or []
    if not 1 <= len(rooms) <= 10:
        raise ValueError("Choose between 1 and 10 matched rooms.")
    checked = []
    for room in rooms:
        model = (MODEL_DIR / str(room.get("model", ""))).resolve()
        image = (ROOT / "ikea" / "Images_Valid" / str(room.get("image", ""))).resolve()
        for path, base, label in ((model, MODEL_DIR, "model"), (image, ROOT / "ikea" / "Images_Valid", "image")):
            try:
                path.relative_to(base.resolve())
            except ValueError:
                raise ValueError(f"Room {label} must stay inside its approved dataset folder.")
            if not path.is_file():
                raise ValueError(f"Room {label} file was not found: {path.name}")
        if model.suffix.lower() != ".glb":
            raise ValueError("Room models must be GLB files from Models_3D.")
        checked.append({"model": str(model), "image": str(image),
                        "room_module_index": max(0, int(room.get("room_module_index", 0))),
                        "title": str(room.get("title", model.stem))})
    exe = blender_exe()
    if not exe:
        raise RuntimeError("Blender was not found. Install Blender or set BLENDER_EXE, then try again.")
    output_name = f"connected_rooms_{uuid.uuid4().hex[:10]}.png"
    output_path = GENERATED / output_name
    blend_name = output_name.replace(".png", ".blend")
    blend_path = GENERATED / blend_name
    model_name = output_name.replace(".png", ".glb")
    model_path = GENERATED / model_name
    script = r'''import bpy, json, math, sys
from mathutils import Vector, Matrix
argv=sys.argv[sys.argv.index("--")+1:]
config_path,blend_target,model_target=argv
cfg=json.load(open(config_path,encoding="utf-8")); rooms=cfg["rooms"]; decor=False; pastel=cfg.get("pastel",True)  # decor=False on purpose: only the matched GLB models are placed
scene=bpy.context.scene
# Start from an empty scene: only the matched catalogue models are placed. No walls, floors or room shells are generated.
bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete(use_global=False)
count=len(rooms); cols=max(1,math.ceil(math.sqrt(count))); a=1.8; DS=1.6  # a = edge of one model cell (1.8 with 1.6-wide rooms = rooms almost touch), DS = decoration size factor
import random
def srgb(h):
    h=h.lstrip("#"); out=[]
    for k in (0,2,4):
        c=int(h[k:k+2],16)/255
        out.append(c/12.92 if c<=.04045 else ((c+.055)/1.055)**2.4)
    return tuple(out)
PALETTE={"cream":"F6EBD4","pink":"F2B8C6","mint":"A9D8C0","blue":"A9CBE6","peach":"F4C7A1","wood":"E4B98A","copper":"C98B62","red":"D9534F","orange":"E8A86A","white":"FFFDF7","leaf":"8CC79A"}
def mat(name):
    m=bpy.data.materials.get("Decor_"+name)
    if m: return m
    m=bpy.data.materials.new("Decor_"+name)
    if bpy.app.version<(5,0): m.use_nodes=True
    rgb=srgb(PALETTE[name]); m.diffuse_color=(*rgb,1)
    bsdf=m.node_tree.nodes.get("Principled BSDF") if m.node_tree else None
    if bsdf:
        bsdf.inputs["Base Color"].default_value=(*rgb,1); bsdf.inputs["Roughness"].default_value=.75; bsdf.inputs["Metallic"].default_value=0.0
    return m
def prim(kind,loc,color,r=.1,h=.1,scale=None,rot=None):
    if kind=="cyl": bpy.ops.mesh.primitive_cylinder_add(radius=r,depth=h,vertices=24,location=loc)
    elif kind=="sph": bpy.ops.mesh.primitive_uv_sphere_add(radius=r,segments=24,ring_count=16,location=loc)
    elif kind=="cone": bpy.ops.mesh.primitive_cone_add(radius1=r,radius2=0,depth=h,vertices=16,location=loc)
    else: bpy.ops.mesh.primitive_cube_add(size=1,location=loc)
    o=bpy.context.object; o.name="Decor_"+kind
    if scale: o.scale=scale
    if rot: o.rotation_euler=rot
    o.data.materials.append(mat(color))
    if kind!="box":
        for poly in o.data.polygons: poly.use_smooth=True
    return o
def D(base,dx,dy,z): return (base.x+dx,base.y+dy,z)
def d_plant(b,rng):
    return [prim("cyl",D(b,0,0,.07),"peach",r=.09,h=.14),prim("sph",D(b,0,0,.26),"leaf",r=.12,scale=(1,1,1.1)),prim("sph",D(b,.09,.03,.2),"leaf",r=.07),prim("sph",D(b,-.08,-.03,.21),"leaf",r=.07)]
def d_books(b,rng):
    cols=["pink","mint","cream"]; rng.shuffle(cols)
    return [prim("box",D(b,rng.uniform(-.02,.02),rng.uniform(-.02,.02),.02+k*.04),cols[k],scale=(.26,.18,.04),rot=(0,0,rng.uniform(-.3,.3))) for k in range(3)]
def d_jar(b,rng):
    return [prim("cyl",D(b,0,0,.1),"cream",r=.08,h=.2),prim("cyl",D(b,0,0,.215),"copper",r=.09,h=.03),prim("sph",D(b,0,0,.255),"pink",r=.03)]
def d_cat(b,rng):
    return [prim("sph",D(b,0,0,.11),"white",r=.1,scale=(1,1.1,1.15)),prim("sph",D(b,0,.02,.27),"white",r=.075),prim("cone",D(b,-.04,.02,.34),"orange",r=.03,h=.05),prim("cone",D(b,.04,.02,.34),"orange",r=.03,h=.05),prim("sph",D(b,.07,0,.14),"orange",r=.04)]
def d_cakestand(b,rng):
    return [prim("cyl",D(b,0,0,.075),"pink",r=.02,h=.15),prim("cyl",D(b,0,0,.16),"pink",r=.12,h=.02),prim("cyl",D(b,0,0,.21),"cream",r=.09,h=.08),prim("sph",D(b,0,0,.265),"red",r=.03)]
def d_stool(b,rng):
    parts=[prim("cyl",D(b,0,0,.27),"pink",r=.11,h=.04)]
    for k in range(3):
        a=k*2.0944+.5; parts.append(prim("cyl",D(b,.07*math.cos(a),.07*math.sin(a),.125),"wood",r=.015,h=.25))
    return parts
def d_flowers(b,rng):
    parts=[prim("cyl",D(b,0,0,.07),"mint",r=.05,h=.14)]
    for dx,dy,z in ((0,0,.2),(.04,.02,.17),(-.04,-.02,.18)): parts.append(prim("sph",D(b,dx,dy,z),"pink",r=.035))
    return parts
DECOR_ITEMS=[d_plant,d_books,d_jar,d_cat,d_cakestand,d_stool,d_flowers]
def make_decor(index,center):
    rng=random.Random(1000+index); slots=[(1.0,1.0),(-1.0,1.0),(1.0,-1.0),(-1.0,-1.0)]; rng.shuffle(slots)
    made=[]
    for item,(sx,sy) in zip(rng.sample(DECOR_ITEMS,3),slots[:3]):
        base=Vector((center.x+sx,center.y+sy,0.0))
        for o in item(base,rng):
            o.location=(base.x+(o.location[0]-base.x)*DS,base.y+(o.location[1]-base.y)*DS,o.location[2]*DS)
            o.scale=(o.scale[0]*DS,o.scale[1]*DS,o.scale[2]*DS)
            made.append(o)
    return made
import colorsys
def s2l(c): return c/12.92 if c<=.04045 else ((c+.055)/1.055)**2.4
def l2s(c): return c*12.92 if c<=.0031308 else 1.055*(max(c,0.0)**(1/2.4))-.055
ACCENT_HEX=["F7B9C8","B5E3CF","B8D8F0","FBE7A1","F9C9A8","D5C6F0"]
def hexrgb(h): return tuple(int(h[k:k+2],16)/255 for k in (0,2,4))
def hue_dist(a,b):
    d=abs(a-b)%1.0
    return min(d,1.0-d)
def image_palette(path,k=6):
    # Detect the main colours of the matched IKEA scene image (small k-means on a 48x48 thumbnail).
    try:
        img=bpy.data.images.load(path); img.scale(48,48); px=list(img.pixels)
    except Exception:
        return []
    try: bpy.data.images.remove(img)
    except Exception: pass
    pts=[(px[i],px[i+1],px[i+2]) for i in range(0,len(px)-3,4) if px[i+3]>.5]
    if len(pts)<k: return []
    cent=[pts[int(j*(len(pts)-1)/(k-1))] for j in range(k)]; counts=[1]*k
    for _ in range(8):
        groups=[[] for _ in range(k)]
        for pt in pts:
            groups[min(range(k),key=lambda j:(pt[0]-cent[j][0])**2+(pt[1]-cent[j][1])**2+(pt[2]-cent[j][2])**2)].append(pt)
        for j,g in enumerate(groups):
            if g: cent[j]=tuple(sum(c[a] for c in g)/len(g) for a in range(3)); counts[j]=len(g)
    return list(zip(cent,counts))
def build_scheme(palette):
    # Turn the detected colours into a cute pastel scheme: soft tinted walls/floor plus several distinct accent colours.
    if not palette: return None
    hues=[]
    for rgb,cnt in sorted(palette,key=lambda p:-p[1]):
        h,sat,val=colorsys.rgb_to_hsv(*rgb)
        if sat>=.12 and all(hue_dist(h,x)>.06 for x in hues): hues.append(h)
    base=hues[0] if hues else .09
    for hx in ACCENT_HEX:
        if len(hues)>=4: break
        h=colorsys.rgb_to_hsv(*hexrgb(hx))[0]
        if all(hue_dist(h,x)>.08 for x in hues): hues.append(h)
    return {"wall":colorsys.hsv_to_rgb(base,.20,.97),"floor":colorsys.hsv_to_rgb((base+.03)%1.0,.32,.93),"hues":hues,"accents":[colorsys.hsv_to_rgb(h,.40,.94) for h in hues]}
def tex_average(image):
    try:
        t=image.copy(); t.scale(8,8); px=list(t.pixels); bpy.data.images.remove(t)
        n=len(px)//4
        return tuple(sum(px[i*4+a] for i in range(n))/n for a in range(3))
    except Exception:
        return None
def recolor_model(objs,scheme):
    # Biggest surface = soft wall tone, second = floor tone, everything else gets a distinct accent colour,
    # so the room reads as several clear pastel colours instead of one beige blob.
    if not scheme: return
    area={}; mats={}
    for obj in objs:
        if obj.type!="MESH": continue
        for poly in obj.data.polygons:
            if poly.material_index<len(obj.material_slots):
                m=obj.material_slots[poly.material_index].material
                if m is not None and m.node_tree:
                    area[m.name]=area.get(m.name,0.0)+poly.area; mats[m.name]=m
    for rank,name in enumerate(sorted(mats,key=lambda n:-area[n])):
        m=mats[name]; bsdf=m.node_tree.nodes.get("Principled BSDF")
        if bsdf is None: continue
        base=bsdf.inputs["Base Color"]; orig=None
        if base.is_linked:
            src=base.links[0].from_node
            if src.type=="TEX_IMAGE" and src.image: orig=tex_average(src.image)
        if orig is None:
            dv=base.default_value; orig=(l2s(dv[0]),l2s(dv[1]),l2s(dv[2]))
        h,sat,val=colorsys.rgb_to_hsv(*orig); acc=scheme["accents"]
        if rank==0: col=scheme["wall"]
        elif rank==1: col=scheme["floor"]
        else:
            if sat<.15: col=acc[(rank-2)%len(acc)]
            else: col=acc[min(range(len(acc)),key=lambda j:hue_dist(h,scheme["hues"][j]))]
            if val<.3: col=tuple(c*.82 for c in col)
        for nm in ("Base Color","Roughness","Metallic"):
            for link in list(bsdf.inputs[nm].links): m.node_tree.links.remove(link)
        bsdf.inputs["Base Color"].default_value=(s2l(col[0]),s2l(col[1]),s2l(col[2]),1.0)
        bsdf.inputs["Roughness"].default_value=.7; bsdf.inputs["Metallic"].default_value=0.0
selected=[]
for i,room in enumerate(rooms):
    row,col=divmod(i,cols)
    before=set(scene.objects); bpy.ops.import_scene.gltf(filepath=room["model"])
    imported=[obj for obj in scene.objects if obj not in before and obj.type not in {"CAMERA","LIGHT"}]
    meshes=[obj for obj in imported if obj.type=="MESH"]
    if not meshes: raise RuntimeError("A catalogue GLB did not contain a mesh: "+room["model"])
    corners=[obj.matrix_world @ Vector(corner) for obj in meshes for corner in obj.bound_box]
    mins=Vector((min(v.x for v in corners),min(v.y for v in corners),min(v.z for v in corners)))
    maxs=Vector((max(v.x for v in corners),max(v.y for v in corners),max(v.z for v in corners)))
    # size and centre the room by its SHELL (base + walls) only, so props sticking out do not shrink it or push it off-centre
    shell=[obj for obj in meshes if "shell" in obj.name.lower()] or meshes
    sc=[obj.matrix_world @ Vector(corner) for obj in shell for corner in obj.bound_box]
    smins=Vector((min(v.x for v in sc),min(v.y for v in sc),min(v.z for v in sc)))
    smaxs=Vector((max(v.x for v in sc),max(v.y for v in sc),max(v.z for v in sc)))
    span=maxs-mins; sspan=smaxs-smins; scale=min(1.6/max(sspan.x,.01),1.6/max(sspan.y,.01),2.0/max(span.z,.01))
    source=Vector(((smins.x+smaxs.x)/2,(smins.y+smaxs.y)/2,mins.z)); hx=col*2*a+(row%2)*a; hy=row*3*a; target=Vector(((hx+hy)/2,(hx-hy)/2,0.0))  # honeycomb: every other row is shifted half a cell
    transform=Matrix.Translation(target) @ Matrix.Scale(scale,4) @ Matrix.Translation(-source)
    for obj in imported:
        if obj.parent is None or obj.parent not in imported: obj.matrix_world=transform @ obj.matrix_world
    selected.extend(imported)
    if pastel: recolor_model(imported,build_scheme(image_palette(room["image"])))
    if decor: selected.extend(make_decor(i,target))
mesh_objects=[obj for obj in selected if obj.type=="MESH"]
if not mesh_objects: raise RuntimeError("No catalogue meshes were placed.")
all_corners=[obj.matrix_world @ Vector(corner) for obj in mesh_objects for corner in obj.bound_box]
mins=Vector((min(v.x for v in all_corners),min(v.y for v in all_corners),min(v.z for v in all_corners)))
maxs=Vector((max(v.x for v in all_corners),max(v.y for v in all_corners),max(v.z for v in all_corners)))
center=(mins+maxs)/2; span=maxs-mins
cam_data=bpy.data.cameras.new("Isometric catalogue camera"); camera=bpy.data.objects.new("Isometric catalogue camera",cam_data); scene.collection.objects.link(camera)
distance=max(span.x,span.y,span.z,4)*1.8; camera.location=center+Vector((distance,-distance,distance)); camera.rotation_euler=(center-camera.location).to_track_quat("-Z","Y").to_euler(); camera.data.type="ORTHO"; camera.data.ortho_scale=max((span.x+span.y)*.78+1.2,span.z*2.2,4); scene.camera=camera
scene.render.resolution_x=1200; scene.render.resolution_y=1000; scene.render.resolution_percentage=75; scene.render.image_settings.file_format="PNG"; scene.render.image_settings.color_mode="RGBA"; scene.render.film_transparent=True
if scene.world is None: scene.world=bpy.data.worlds.new("World")
if bpy.app.version<(5,0) and not scene.world.use_nodes: scene.world.use_nodes=True
bg=scene.world.node_tree.nodes.get("Background") if scene.world.node_tree else None
if bg: bg.inputs["Color"].default_value=(1.0,.95,.88,1); bg.inputs["Strength"].default_value=1.0
for name,offset,power,size in [("Soft key",(1,-2,3),1900,8),("Soft fill",(-2,-1,1.5),850,7),("Rim",(1,2,2),1000,6)]:
    data=bpy.data.lights.new(name,"AREA"); data.energy=power; data.color=(1,.94,.84); data.shape="DISK"; data.size=size; lamp=bpy.data.objects.new(name,data); scene.collection.objects.link(lamp); lamp.location=center+Vector(offset)*max(span.x,span.y,span.z,2); lamp.rotation_euler=(center-lamp.location).to_track_quat("-Z","Y").to_euler()
scene.view_settings.view_transform="Standard"; scene.view_settings.exposure=.15
try: scene.view_settings.look="Medium High Contrast"
except Exception: pass
# Save the .blend and export the GLB first: they do not need the GPU, so they survive even if the preview render fails.
bpy.ops.wm.save_as_mainfile(filepath=blend_target)
print("STAGE_OK blend saved")
bpy.ops.object.select_all(action="DESELECT")
for obj in selected:
    if obj.name in bpy.context.view_layer.objects: obj.select_set(True)
bpy.context.view_layer.objects.active=selected[0]
bpy.ops.export_scene.gltf(filepath=model_target,export_format="GLB",use_selection=True,export_cameras=False,export_lights=False)
print("STAGE_OK glb exported")
'''
    render_script = r'''import bpy, sys
argv=sys.argv[sys.argv.index("--")+1:]
engine_key,target=argv
scene=bpy.context.scene
enums=list(bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items.keys())
if engine_key=="EEVEE": engine=next((e for e in ("BLENDER_EEVEE","BLENDER_EEVEE_NEXT") if e in enums),None)
elif engine_key=="WORKBENCH": engine="BLENDER_WORKBENCH" if "BLENDER_WORKBENCH" in enums else None
else: engine="CYCLES" if "CYCLES" in enums else None
if engine is None: raise RuntimeError("Render engine not available: "+engine_key)
scene.render.engine=engine
if engine=="CYCLES":
    scene.cycles.device="CPU"; scene.cycles.samples=32; scene.cycles.use_denoising=False
if engine=="BLENDER_WORKBENCH":
    scene.display.shading.light="STUDIO"; scene.display.shading.color_type="TEXTURE"
scene.render.filepath=target
bpy.ops.render.render(write_still=True)
print("STAGE_OK preview rendered with",engine)
'''
    with tempfile.TemporaryDirectory(prefix="connected_rooms_blender_") as temp:
        temp_dir = Path(temp)
        config_path = temp_dir / "rooms.json"
        config_path.write_text(json.dumps({"rooms": checked, "decor": bool(arguments.get("decorations", False)), "pastel": bool(arguments.get("pastel", False))}), encoding="utf-8")
        script_path = temp_dir / "render_connected_rooms.py"
        script_path.write_text(script, encoding="utf-8")
        result = subprocess.run([exe, "--background", "--factory-startup", "--python", str(script_path), "--", str(config_path), str(blend_path), str(model_path)], capture_output=True, text=True, timeout=360)
        if result.returncode != 0 or not blend_path.is_file() or not model_path.is_file():
            stage = "after saving the .blend, while exporting the GLB" if blend_path.is_file() else "while placing the models (before the .blend was saved)"
            detail = (result.stderr or result.stdout or "no output")[-1500:]
            raise RuntimeError(f"Blender crashed {stage}. Output: {detail}")
        render_path = temp_dir / "render_preview.py"
        render_path.write_text(render_script, encoding="utf-8")
        preview_url, preview_engine, render_notes = None, None, []
        for engine_key in ("EEVEE", "WORKBENCH", "CYCLES"):
            try:
                render = subprocess.run([exe, "--background", str(blend_path), "--python", str(render_path), "--", engine_key, str(output_path)], capture_output=True, text=True, timeout=300)
            except subprocess.TimeoutExpired:
                render_notes.append(f"{engine_key}: timed out")
                continue
            if render.returncode == 0 and output_path.is_file():
                preview_url, preview_engine = f"/generated/{output_name}", engine_key
                break
            render_notes.append(f"{engine_key}: failed ({(render.stderr or render.stdout or 'no output')[-200:].strip()})")
    return {"script_version":"no-decor-v2","preview_url":preview_url,"blend_url":f"/generated/{blend_name}","model_url":f"/generated/{model_name}","room_count":len(checked),"software":"Blender via MCP","preview_engine":preview_engine,"preview_warnings":render_notes,"layout":"Matched models only, in a honeycomb layout seen from the isometric camera (no generated walls or floors)"}


TOOLS = [{
    "name": "render_glb_preview",
    "title": "Render a GLB catalogue item in Blender",
    "description": "Open a selected IKEA GLB model in Blender and return a rendered PNG preview.",
    "inputSchema": {"type": "object", "properties": {"model_path": {"type": "string", "description": "File name relative to ikea/Models_3D."}}, "required": ["model_path"]},
}, {
    "name": "render_connected_rooms",
    "title": "Build connected matched rooms for interactive viewing",
    "description": "Arrange existing room modules from Room.blend in a linear connected chain, open aligned doorways through existing walls, and include each matched GLB from Models_3D.",
    "inputSchema": {"type": "object", "properties": {"rooms": {"type": "array", "minItems": 1, "maxItems": 10, "items": {"type": "object", "properties": {"image": {"type": "string"}, "model": {"type": "string"}, "room_module_index":{"type":"integer"}}, "required": ["image", "model"]}}}, "required": ["rooms"]},
}]


def handle(message: dict) -> dict | None:
    method, mid, params = message.get("method"), message.get("id"), message.get("params", {})
    if method == "notifications/initialized" or method == "notifications/cancelled":
        return None
    if method == "initialize":
        return {"jsonrpc":"2.0","id":mid,"result":{"protocolVersion":params.get("protocolVersion","2025-11-25"),"capabilities":{"tools":{"listChanged":False}},"serverInfo":{"name":"catalog-blender-bridge","version":"1.0.0"}}}
    if method == "ping":
        return {"jsonrpc":"2.0","id":mid,"result":{}}
    if method == "tools/list":
        return {"jsonrpc":"2.0","id":mid,"result":{"tools":TOOLS}}
    if method == "tools/call":
        name = params.get("name")
        try:
            arguments = params.get("arguments", {})
            if name == "render_glb_preview": data = render_glb(arguments)
            elif name == "render_connected_rooms": data = render_connected_rooms(arguments)
            else: raise ValueError(f"Unknown tool: {name}")
            return {"jsonrpc":"2.0","id":mid,"result":{"content":[{"type":"text","text":json.dumps(data)}],"structuredContent":data}}
        except Exception as exc:
            return {"jsonrpc":"2.0","id":mid,"result":{"content":[{"type":"text","text":str(exc)}],"isError":True}}
    if mid is not None:
        return {"jsonrpc":"2.0","id":mid,"error":{"code":-32601,"message":f"Method not found: {method}"}}
    return None


def main() -> None:
    for line in sys.stdin:
        try:
            response = handle(json.loads(line))
        except Exception as exc:
            response = {"jsonrpc":"2.0","id":None,"error":{"code":-32700,"message":str(exc)}}
        if response is not None:
            sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()




