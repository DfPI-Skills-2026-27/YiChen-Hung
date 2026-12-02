import bpy, math
from mathutils import Vector

scene = bpy.context.scene
root = bpy.data.collections.get("Gordon_Kitchen_Choreography")
if root is None:
    raise RuntimeError("Gordon_Kitchen_Choreography collection is missing")

pose = next((c for c in root.children if c.name.startswith("01 | Pose trajectory")), None)
timeline = next((c for c in root.children if c.name.startswith("05 | Scrub guide")), None)
if pose is None or timeline is None:
    raise RuntimeError("Expected pose and scrub collections are missing")

samples = [o for o in pose.objects if o.name.startswith(("Head anchor", "Torso volume"))]
if not samples:
    raise RuntimeError("No sampled pose objects were found")
ys = [o.location.y for o in samples]
y_min, y_max = min(ys), max(ys)
y_span = max(0.1, y_max-y_min)
y_gate_start, y_gate_end = y_min-0.7, y_max+0.7
scene.frame_start, scene.frame_end = 1, 150

# Animated translucent drawing gate, normal to the Y depth axis.
old = bpy.data.objects.get("Y-AXIS REVEAL GATE")
if old:
    bpy.data.objects.remove(old, do_unlink=True)
bpy.ops.mesh.primitive_plane_add(size=2, location=(0,y_gate_start,2.25), rotation=(math.pi/2,0,0))
gate = bpy.context.object
gate.name = "Y-AXIS REVEAL GATE"
for c in list(gate.users_collection): c.objects.unlink(gate)
timeline.objects.link(gate)
gate.dimensions = (12.0, 5.2, 1.0)
bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
gmat = bpy.data.materials.get("Reveal gate · translucent cyan") or bpy.data.materials.new("Reveal gate · translucent cyan")
gmat.diffuse_color = (0.10,0.78,0.95,0.18)
gmat.use_nodes = True
bs = gmat.node_tree.nodes.get("Principled BSDF")
bs.inputs["Base Color"].default_value = (0.10,0.78,0.95,0.18)
bs.inputs["Alpha"].default_value = 0.18
bs.inputs["Metallic"].default_value = 0.15
bs.inputs["Roughness"].default_value = 0.28
bs.inputs["Emission Color"].default_value = (0.02,0.35,0.55,1)
bs.inputs["Emission Strength"].default_value = 0.7
gmat.surface_render_method = 'DITHERED'
gate.data.materials.append(gmat)
gate.show_transparent = True
gate["purpose"] = "Animated Y-depth reveal plane; pose markers are keyed visible as the plane passes."
gate.location.y = y_gate_start
gate.keyframe_insert(data_path="location", frame=1)
gate.location.y = y_gate_end
gate.keyframe_insert(data_path="location", frame=150)

# Linear sweep and draw-on animation.
for ob in pose.objects:
    if "velocity-weighted ribbon" in ob.name and ob.type == 'CURVE':
        cu = ob.data
        cu.bevel_factor_start = 0.0
        cu.bevel_factor_end = 0.0
        cu.keyframe_insert(data_path="bevel_factor_end", frame=1)
        cu.bevel_factor_end = 1.0
        cu.keyframe_insert(data_path="bevel_factor_end", frame=150)

# Pose samples appear cumulatively at the gate's corresponding timeline position.
max_sample = max(int(o.get("sample_frame", 1)) for o in samples)
for ob in samples:
    s = int(ob.get("sample_frame",1))
    reveal_f = 1 + round((s-1) * 149 / max(1,max_sample-1))
    if reveal_f > 1:
        ob.hide_viewport = True
        ob.keyframe_insert(data_path="hide_viewport", frame=1)
        ob.hide_render = True
        ob.keyframe_insert(data_path="hide_render", frame=1)
    ob.hide_viewport = False
    ob.keyframe_insert(data_path="hide_viewport", frame=reveal_f)
    ob.hide_render = False
    ob.keyframe_insert(data_path="hide_render", frame=reveal_f)

# Retimed lime scrub ring follows the same Y-axis sweep.
cursor = bpy.data.objects.get("SCRUB · current workshop sample")
if cursor:
    cursor.animation_data_clear()
    cursor.location.y = y_gate_start
    cursor.keyframe_insert(data_path="location", frame=1)
    cursor.location.y = y_gate_end
    cursor.keyframe_insert(data_path="location", frame=150)

# Camera tracks the moving reveal frontier with three eased architectural views.
cam = scene.camera
if cam is None:
    raise RuntimeError("Scene camera is missing")
cam.animation_data_clear()
try:
    cam.data.type = 'ORTHO'
    cam.data.ortho_scale = max(25.0, y_span+15.0)
except Exception:
    pass
for f, progress in ((1,0.0),(75,0.5),(150,1.0)):
    focus_y = y_min + progress*y_span
    cam.location = (15.0, focus_y-13.0, 12.5)
    target = Vector((0.0, focus_y, 1.7))
    cam.rotation_euler = (target-Vector(cam.location)).to_track_quat('-Z','Y').to_euler()
    cam.keyframe_insert(data_path="location", frame=f)
    cam.keyframe_insert(data_path="rotation_euler", frame=f)

scene.frame_set(1)
scene.render.filepath = "//Gordon_Kitchen_Choreography_"
bpy.ops.wm.save_as_mainfile(filepath=r"C:\Users\yiche\Desktop\coding\workshop3\workshop3_outputs\Gordon_Kitchen_Choreography.blend")
print("ANIMATION_READY", "frames=1-150", "gate_y=%.2f..%.2f"%(y_gate_start,y_gate_end), "sample_objects=%d"%len(samples), "camera_keys=1,75,150")
