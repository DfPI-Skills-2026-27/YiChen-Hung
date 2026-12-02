import bpy, csv, os
from mathutils import Vector

ROOT=r"C:\Users\yiche\Desktop\coding\workshop3"
OUT=os.path.join(ROOT,"workshop3_outputs")
BLEND=os.path.join(OUT,"Gordon_Kitchen_Choreography.blend")
POSE=os.path.join(OUT,"pose_motion_outputs","A1_anatomical_dots_squares_lines.csv")
ACTION=os.path.join(OUT,"pose_motion_outputs","A3_clip_against_video.csv")

bpy.ops.wm.open_mainfile(filepath=BLEND)
scene=bpy.context.scene
root=bpy.data.collections.get("Gordon_Kitchen_Choreography")
motion=bpy.data.collections.get("01 | Pose trajectory · workshop sample")

data={}
for r in csv.DictReader(open(POSE,newline="",encoding="utf-8-sig")):
    f=int(r["frame"]); data.setdefault(f,{})[r["anatomy"]]={k:float(r[k]) for k in ("x","y","size_or_length")}

# A3 directly labels high-velocity knife-cut passages.
cut_frames=set()
for r in csv.DictReader(open(ACTION,newline="",encoding="utf-8-sig")):
    if r["action_token"]=="rapid_kinetic_cut": cut_frames.add(int(r["clip_frame_idx"]))

# The A3 labels do not include a pan-searing class. Infer a small second group
# where fast wrist trajectories occupy the right-side searing-pan territory.
sear_frames=set(); previous=None
for f in sorted(data):
    d=data[f]
    if previous is not None:
        vals=[]
        for k in ("limb_7_9","limb_8_10"):
            if k in d and k in previous[1]:
                a,b=d[k],previous[1][k]
                dx=(a["x"]-b["x"])/20.0; dz=(a["y"]-b["y"])/62.22
                vals.append((dx*dx+dz*dz)**.5)
        wrists=[d[k] for k in ("limb_7_9","limb_8_10") if k in d]
        if vals and wrists:
            speed=sum(vals)/len(vals)
            # Map to the right/pan side; require a stronger-than-median burst.
            x=sum(w["x"] for w in wrists)/len(wrists)/20.0
            if speed>=1.0 and x>=0.0 and f not in cut_frames:
                sear_frames.add(f)
    previous=(f,d)

active=cut_frames|sear_frames
if not active: raise RuntimeError("No tagged cutting or inferred searing samples found")

def keys_for_visibility(obj, frames):
    start,end=scene.frame_start,scene.frame_end
    marks={start:True,end+1:True}
    for f in frames:
        if start<=f<=end:
            marks[f]=False
            if f+1<=end+1: marks[f+1]=True
    for f,hidden in sorted(marks.items()):
        obj.hide_viewport=hidden; obj.hide_render=hidden
        obj.keyframe_insert(data_path="hide_viewport",frame=f)
        obj.keyframe_insert(data_path="hide_render",frame=f)
    # Boolean visibility must switch at exact sample boundaries.
    ad=obj.animation_data
    if ad and ad.action:
        for fc in getattr(ad.action,"fcurves",[]):
            if fc.data_path in ("hide_viewport","hide_render"):
                for kp in fc.keyframe_points: kp.interpolation='CONSTANT'

# Hide all scene dressing, head anchors, collage cards, station cages, and guides
# in viewport and renders. Keep camera and lights available for optional renders.
targets=[]
for obj in list(root.all_objects):
    if obj.type=="CURVE" and obj.get("action_window"):
        bpy.data.objects.remove(obj,do_unlink=True)
        continue
    if obj.name.startswith("Torso volume · sample "):
        f=int(obj.name.rsplit(" ",1)[-1])
        keys_for_visibility(obj,{f} if f in active else set())
        if f in active: targets.append(obj)
        continue
    if obj.name in ("left arm · velocity-weighted ribbon","right arm · velocity-weighted ribbon"):
        bpy.data.objects.remove(obj,do_unlink=True)
        continue
    if obj.type in ("CAMERA","LIGHT"):
        obj.hide_set(True)
    else:
        obj.hide_set(True); obj.hide_render=True

def active_spans(frame_set):
    spans=[]
    for f in sorted(frame_set):
        if not spans or f>spans[-1][-1]+1: spans.append([f])
        else: spans[-1].append(f)
    return spans

def point(d,f):
    return (max(-5,min(5,d["x"]/20.0)),f*.35,max(.15,min(4.5,(d["y"]+150)*4.35/280)))

for side,seg1,seg2,material_name in (("left","limb_5_7","limb_7_9","Kinetic coral · right arm"),("right","limb_6_8","limb_8_10","Warm brass · left arm")):
    material=bpy.data.materials.get(material_name)
    for label,frames in (("knife-cut",cut_frames),("pan-sear-inferred",sear_frames)):
        for index,span in enumerate(active_spans(frames)):
            pts=[]
            shape_frames=span if len(span)>1 else [f for f in (span[0]-1,span[0]+1) if f in data]
            for f in shape_frames:
                d=data.get(f,{})
                if seg1 not in d or seg2 not in d: continue
                elbow=Vector(point(d[seg1],f)); wrist=Vector(point(d[seg2],f))
                wrist.x=wrist.x*1.15-elbow.x*.15; wrist.y+=.04
                co=(elbow+wrist)*.5
                pts.append((co,max(.48,min(1.8,.65+(pts[-1][0]-co).length*1.5 if pts else .75))))
            if len(pts)<2: continue
            cu=bpy.data.curves.new("%s %s ribbon"%(label,side),"CURVE")
            cu.dimensions="3D"; cu.resolution_u=16; cu.bevel_resolution=4; cu.bevel_depth=.075
            sp=cu.splines.new("BEZIER"); sp.bezier_points.add(len(pts)-1)
            for i,(co,radius) in enumerate(pts):
                bp=sp.bezier_points[i]; bp.co=co; bp.handle_left_type="AUTO"; bp.handle_right_type="AUTO"; bp.radius=radius
            ob=bpy.data.objects.new("%s · %s · segment %02d"%(side,label,index+1),cu); motion.objects.link(ob)
            if material: cu.materials.append(material)
            ob["action_window"]=label; ob["sample_frames"]=str(span)
            keys_for_visibility(ob,set(span))
            targets.append(ob)

scene["Visibility filter"]="Only high-velocity knife-cut samples and inferred right-side pan-sear wrist bursts are visible. Visibility is keyed to the timeline; scrub to inspect active passages."
scene["Cut action frames"]=", ".join(map(str,sorted(cut_frames)))
scene["Inferred sear frames"]=", ".join(map(str,sorted(sear_frames)))
scene.frame_set(min(cut_frames) if cut_frames else min(active))
bpy.ops.object.select_all(action="DESELECT")
for obj in targets: obj.select_set(True)
if targets: bpy.context.view_layer.objects.active=targets[0]
bpy.ops.wm.save_as_mainfile(filepath=BLEND)
print("FILTERED",BLEND,"cut",sorted(cut_frames),"sear-inferred",sorted(sear_frames),"targets",len(targets))
