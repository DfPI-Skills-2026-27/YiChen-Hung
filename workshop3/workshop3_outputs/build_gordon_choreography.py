import bpy, csv, math, os, random
from mathutils import Vector

ROOT = r"C:\Users\yiche\Desktop\coding\workshop3"
OUT = os.path.join(ROOT, "workshop3_outputs")
DATA = os.path.join(ROOT, "workshop3_outputs", "pose_motion_outputs", "A1_anatomical_dots_squares_lines.csv")
IMAGES = os.path.join(ROOT, "workshop3_data", "ikea_kitchen_498", "images")
SCENE_NAME = "Gordon_Kitchen_Choreography"

# The workshop output available locally contains sampled anatomical marker centers,
# not the raw 17-keypoint YOLO tensor. Preserve that distinction in scene metadata.
rows = list(csv.DictReader(open(DATA, newline="", encoding="utf-8-sig")))
by_frame = {}
for row in rows:
    f = int(row["frame"])
    by_frame.setdefault(f, {})[row["anatomy"]] = {k: float(row[k]) for k in ("x", "y", "size_or_length")}
frames = sorted(by_frame)
if not frames:
    raise RuntimeError("No sampled frames in workshop CSV")

# Replace any previous generated scene collection while preserving other collections.
old = bpy.data.collections.get(SCENE_NAME)
if old:
    for obj in list(old.all_objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    bpy.data.collections.remove(old)
root = bpy.data.collections.new(SCENE_NAME)
bpy.context.scene.collection.children.link(root)
def coll(name):
    c = bpy.data.collections.new(name); root.children.link(c); return c
motion = coll("01 | Pose trajectory · workshop sample")
stations = coll("02 | Kitchen territories")
collage = coll("03 | IKEA image arc")
stage = coll("04 | Architecture and lighting")
timeline = coll("05 | Scrub guide")

def link(obj, collection):
    for c in list(obj.users_collection): c.objects.unlink(obj)
    collection.objects.link(obj); return obj
def mat(name, color, metallic=0, rough=.4, emission=0, alpha=1):
    m=bpy.data.materials.new(name); m.diffuse_color=(*color,alpha); m.use_nodes=True
    bs=m.node_tree.nodes.get("Principled BSDF"); bs.inputs["Base Color"].default_value=(*color,alpha)
    bs.inputs["Metallic"].default_value=metallic; bs.inputs["Roughness"].default_value=rough
    if "Alpha" in bs.inputs: bs.inputs["Alpha"].default_value=alpha
    if emission:
        bs.inputs["Emission Color"].default_value=(*color,1); bs.inputs["Emission Strength"].default_value=emission
    if alpha<1:
        m.surface_render_method='DITHERED'
    return m
cyan=mat("Glacial glass · head anchors",(.18,.82,1),.22,.18,1.3,.78)
coral=mat("Kinetic coral · right arm",(1,.22,.12),.12,.26,.55)
gold=mat("Warm brass · left arm",(1,.62,.16),.32,.25,.55)
bodymat=mat("Porcelain graphite · torso volumes",(.11,.19,.24),.65,.27)
white=mat("Warm limestone",(.68,.71,.67),.15,.42)
wireblue=mat("Territory · cutting board",(.15,.86,.92),.1,.3,.5,.23)
wirered=mat("Territory · searing pan",(1,.28,.13),.1,.3,.5,.23)
wireyellow=mat("Territory · seasoning rack",(1,.68,.15),.1,.3,.5,.23)

def cube_obj(name, loc, scale, material, collection, bevel=0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc); o=bpy.context.object; o.name=name
    o.dimensions=scale; bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    link(o,collection); o.data.materials.append(material)
    if bevel:
        mod=o.modifiers.new("Soft architectural edges",'BEVEL'); mod.width=bevel; mod.segments=3
        o.modifiers.new("Weighted corner normals",'WEIGHTED_NORMAL')
    return o
def text_obj(body, name, loc, size, material, collection, rot=(math.pi/2,0,0)):
    cu=bpy.data.curves.new(name,'FONT'); cu.body=body; cu.size=size; cu.extrude=.002
    ob=bpy.data.objects.new(name,cu); collection.objects.link(ob); ob.location=loc; ob.rotation_euler=rot; cu.materials.append(material); return ob

def map_x(x): return max(-5,min(5,x/20))
def map_z(y): return max(.15,min(4.5,(y+150)*4.35/280))
def point(d, frame):
    return Vector((map_x(d["x"]), frame*.35, map_z(d["y"])))

# Architecture ground plane and datum lines.
cube_obj("Floating terrazzo stage",(0,frames[-1]*.175,-.18),(14,frames[-1]*.35+8,.28),white,stage,.12)
for i in range(0,frames[-1]+1,5):
    y=i*.35
    cube_obj("Time datum %02d"%i,(0,y,-.025),(11,.018,.012),mat("datum_%s"%i,(.17,.25,.27),0,.5,.08),stage)
    text_obj("%02d"%i,"Timeline label %02d"%i,(-5.5,y,.03),.22,bodymat,stage,rot=(0,0,0))

# Per-sample heads and oriented torso blocks, each keyed for display emphasis.
heads=[]; torso_objs=[]
for fi,f in enumerate(frames):
    d=by_frame[f]
    fallback=next(iter(d.values()))
    head=d.get("head",d.get("torso",fallback)); hp=point(head,f); hp.z=min(4.45,hp.z+.32)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=12, radius=.23, location=hp)
    h=bpy.context.object; h.name="Head anchor · sample %02d"%f; link(h,motion); h.data.materials.append(cyan)
    for p in h.data.polygons: p.use_smooth=True
    h["sample_frame"]=f; h["source_series"]=os.path.basename(DATA); heads.append(h)
    torso=d.get("torso",head); tp=point(torso,f)
    spine=Vector((hp.x-tp.x,0,hp.z-tp.z)); angle=math.atan2(spine.x, max(.001,spine.z))
    side=d.get("limb_5_7",torso); other=d.get("limb_6_8",torso)
    width=max(.55,min(1.25,abs(side["x"]-other["x"])/60))
    length=max(.75,min(1.45,float(torso.get("size_or_length",50))/75))
    o=cube_obj("Torso volume · sample %02d"%f,tp,(width,.48,length),bodymat,motion,.09)
    o.rotation_euler[1]=angle; o["sample_frame"]=f; torso_objs.append(o)
    # Concealed keyframes preserve an interactive pose-by-sample timeline while the
    # spatial sequence remains visible as an architectural score.
    o.scale=(width,.48,length); o.keyframe_insert(data_path="scale",frame=f)

# Continuous elbow/wrist gesture ribbons reconstructed from the sampled limb paths.
# Bevel width follows frame-to-frame marker speed and remains restrained at slow beats.
def curve_ribbon(name, points, material):
    cu=bpy.data.curves.new(name,'CURVE'); cu.dimensions='3D'; cu.resolution_u=16; cu.bevel_resolution=4
    sp=cu.splines.new('BEZIER'); sp.bezier_points.add(len(points)-1)
    for i,(co,r) in enumerate(points):
        bp=sp.bezier_points[i]; bp.co=co; bp.handle_left_type='AUTO'; bp.handle_right_type='AUTO'; bp.radius=r
    sp.resolution_u=12; cu.bevel_depth=.075; cu.bevel_mode='ROUND'
    ob=bpy.data.objects.new(name,cu); motion.objects.link(ob); cu.materials.append(material); return ob
for side, seg1, seg2, material in [("left","limb_5_7","limb_7_9",coral),("right","limb_6_8","limb_8_10",gold)]:
    pts=[]; prev=None
    for f in frames:
        d=by_frame[f]; e=d.get(seg1); w=d.get(seg2)
        if not e or not w: continue
        ep=point(e,f); wp=point(w,f)
        # combine observed segment centroids into a readable arc through elbow and wrist
        wrist=Vector((wp.x*1.15-ep.x*.15, f*.35+.04, wp.z))
        elbow=Vector((ep.x,f*.35,ep.z))
        p=(elbow+wrist)*.5
        speed=(p-prev).length if prev is not None else .15
        radius=max(.45,min(1.8,.65+speed*1.5)); pts.append((tuple(p),radius)); prev=p
    if len(pts)>1: curve_ribbon("%s arm · velocity-weighted ribbon"%side,pts,material)

# Station wire envelopes, built as transparent wire cages.
def cage(name, center, size, material, label):
    o=cube_obj(name,center,size,material,stations)
    o.display_type='WIRE'; o.show_in_front=True; o.hide_render=True
    # rendered translucent cage via a second wireframe modifier object
    w=cube_obj(name+" · render cage",center,size,material,stations)
    w.data.materials.clear(); w.data.materials.append(material); w.hide_viewport=False
    mod=w.modifiers.new("Fine wire envelope",'WIREFRAME'); mod.thickness=.018; mod.use_replace=True
    w["station"]=label
    text_obj(label,name+" · label",(center[0]-size[0]/2,center[1],center[2]+size[2]/2+.12),.28,material,stations,rot=(0,0,0))
cage("Cutting Board · center-low",(0,frames[-1]*.48,.45),(3.0,5.3,.85),wireblue,"CUTTING BOARD")
cage("Searing Pan · right",(3.6,frames[-1]*.5,.58),(2.7,4.4,1.05),wirered,"SEARING PAN")
cage("Seasoning Rack · left",(-3.7,frames[-1]*.5,1.05),(2.25,4.6,2.0),wireyellow,"SEASONING RACK")

# Choose twelve representative cooking/kitchen images from the supplied catalogue.
files=sorted([f for f in os.listdir(IMAGES) if f.lower().endswith(('.jpg','.jpeg','.png','.webp'))])
keywords=('knife','board','pan','hob','spice','jar','bowl','utensil','rack','kitchen','sink','cabinet')
ranked=sorted(files,key=lambda f:(-sum(k in f.lower() for k in keywords),f.lower()))
chosen=[]
for f in ranked:
    if f not in chosen: chosen.append(f)
    if len(chosen)==12: break
radius=10.0; mid=frames[-1]*.50
for i,fn in enumerate(chosen):
    ang=math.radians(28+(124*i/max(1,len(chosen)-1)))
    x=radius*math.cos(ang); y=mid+radius*.72*math.sin(ang); z=2.45+.55*math.sin(ang*1.7)
    bpy.ops.mesh.primitive_plane_add(size=1,location=(x,y,z)); ob=bpy.context.object
    ob.name="IKEA catalogue · "+os.path.splitext(fn)[0]; ob.dimensions=(2.25,1.62,1); bpy.ops.object.transform_apply(location=False,rotation=False,scale=True); link(ob,collage)
    ob.rotation_euler=(math.radians(90),0,ang-math.pi/2)
    m=bpy.data.materials.new("Image card · "+fn); m.diffuse_color=(1,1,1,1); m.use_nodes=True
    tex=m.node_tree.nodes.new('ShaderNodeTexImage'); tex.image=bpy.data.images.load(os.path.join(IMAGES,fn),check_existing=True)
    bs=m.node_tree.nodes.get('Principled BSDF'); m.node_tree.links.new(tex.outputs['Color'],bs.inputs['Base Color']); bs.inputs['Roughness'].default_value=.5
    ob.data.materials.append(m); ob["catalogue_image"]=fn
    text_obj(os.path.splitext(fn)[0][:32],"Caption · "+str(i+1),(x-1.1,y,z-.98),.14,white,collage,rot=(math.pi/2,0,ang-math.pi/2))

# Scrub marker translates along the depth/time axis from sample to sample.
marker_mat=mat("Timeline cursor · electric lime",(.55,1,.12),.05,.2,2)
bpy.ops.mesh.primitive_torus_add(major_radius=5.4,minor_radius=.035,major_segments=64,minor_segments=8,location=(0,frames[0]*.35,.04),rotation=(math.pi/2,0,0))
cursor=bpy.context.object; cursor.name="SCRUB · current workshop sample"; link(cursor,timeline); cursor.data.materials.append(marker_mat)
for f in frames:
    cursor.location.y=f*.35; cursor.keyframe_insert(data_path="location",frame=f)
text_obj("SCRUB THE TIMELINE · 1–%d"%frames[-1],"Scrub instruction",(-4.8,-2.6,.12),.3,marker_mat,timeline,rot=(0,0,0))

# Studio light rig and architectural camera.
def area(name, loc, power, color, size, target):
    d=bpy.data.lights.new(name,'AREA'); d.energy=power; d.color=color; d.shape='DISK'; d.size=size
    o=bpy.data.objects.new(name,d); stage.objects.link(o); o.location=loc; o.rotation_euler=(Vector(target)-o.location).to_track_quat('-Z','Y').to_euler()
area("Key · softbox",(4,-7,12),1800,(.74,.88,1),9,(0,mid,1.5))
area("Fill · warm bounce",(-8,mid,8),1200,(1,.58,.31),8,(0,mid,1.4))
area("Rim · overhead",(0,mid+11,10),2100,(.28,.72,1),7,(0,mid,1.3))
cd=bpy.data.cameras.new("Choreography overview"); cam=bpy.data.objects.new("Choreography overview",cd); stage.objects.link(cam)
cam.location=(15,-11,15); target=Vector((0,mid,1.6)); cam.rotation_euler=(target-Vector(cam.location)).to_track_quat('-Z','Y').to_euler(); cd.type='ORTHO'; cd.ortho_scale=max(20,frames[-1]*.35+11)
scene=bpy.context.scene; scene.camera=cam; scene.frame_start=frames[0]; scene.frame_end=frames[-1]; scene.frame_set(frames[0])
scene.render.engine='CYCLES'; scene.cycles.samples=24; scene.render.resolution_x=1440; scene.render.resolution_y=1000; scene.render.resolution_percentage=100
scene.world.color=(.055,.065,.08)
scene.render.image_settings.file_format='PNG'
scene.view_settings.view_transform='AgX'
# Keep catalogue textures inside the .blend so the project opens independently.
bpy.ops.file.pack_all()
scene["Data provenance"]="Pose markers are sourced from existing A1_anatomical_dots_squares_lines.csv. Raw video was not rerun through YOLOv8-pose in this environment; original series contains marker centroids/segment lengths, not 17 raw keypoints."
scene["Timeline guide"]="Scrub frames %d–%d. The lime ring marks depth/time. Sampled scene objects are organized in Gordon_Kitchen_Choreography."%(frames[0],frames[-1])
# Select root-level collection and set viewport to camera view when opened.
bpy.ops.object.select_all(action='DESELECT')
for screen in bpy.data.screens:
    for area0 in screen.areas:
        if area0.type=='VIEW_3D':
            area0.spaces.active.region_3d.view_perspective='CAMERA'
os.makedirs(OUT,exist_ok=True)
blend=os.path.join(OUT,"Gordon_Kitchen_Choreography.blend")
bpy.ops.wm.save_as_mainfile(filepath=blend)
print("CREATED",blend,"samples",len(frames),"images",len(chosen))
