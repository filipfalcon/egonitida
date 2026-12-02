"""What `inside.py` wrote, photographed from the front and the side through the skin, to be looked over.

blender -b -P anatomy/inside_render.py -- <obj> <out prefix> [<before obj>]

Paths are absolute. The skin as it was, given, shows blue beside the shaped one. Writes `<out prefix>-front.png` and
`<out prefix>-side.png`.
"""
import math, sys
import bpy
from mathutils import Vector

obj, out, *others = sys.argv[sys.argv.index('--') + 1:]
bpy.ops.wm.read_factory_settings(use_empty=True)
for other in others:
    bpy.ops.wm.obj_import(filepath=other, forward_axis='NEGATIVE_Z', up_axis='Y')
    for o in bpy.context.selected_objects: o.name = 'before'
bpy.ops.wm.obj_import(filepath=obj, forward_axis='NEGATIVE_Z', up_axis='Y')
COLORS = [
    (('before',), (0.2, 0.45, 0.95)),
    (('skin',), (0.95, 0.8, 0.7)),
    (('lung',), (0.95, 0.65, 0.68)),
    (('gluteus', 'iliopsoas', 'autochthon'), (0.62, 0.22, 0.2)),
    (('vertebra', 'rib', 'sternum', 'clavicula', 'scapula', 'hip', 'sacrum', 'femur', 'humerus', 'skull'), (0.88, 0.86, 0.8)),
    (('artery', 'aorta', 'trunk', 'heart', 'atrial'), (0.8, 0.08, 0.08)),
    (('vein', 'vena'), (0.2, 0.3, 0.75)),
    (('liver', 'spleen', 'kidney', 'pancreas', 'adrenal', 'thyroid', 'prostate'), (0.5, 0.2, 0.15)),
    (('colon', 'small_bowel', 'duodenum', 'stomach', 'esophagus', 'gallbladder', 'urinary', 'trachea'), (0.85, 0.6, 0.35)),
    (('brain', 'spinal'), (0.95, 0.85, 0.55)),
]
scene = bpy.context.scene
for o in scene.objects:
    o.color = next((c + (1,) for keys, c in COLORS if any(k in o.name for k in keys)), (0.6, 0.6, 0.6, 1))
scene.render.engine = 'BLENDER_WORKBENCH'
scene.display.shading.light = 'STUDIO'
scene.display.shading.color_type = 'OBJECT'
scene.display.shading.show_xray = True
scene.display.shading.xray_alpha = 0.55
world = bpy.data.worlds.new('w'); world.color = (1, 1, 1); scene.world = world
cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
scene.collection.objects.link(cam)
cam.data.type, cam.data.clip_end = 'ORTHO', 100
scene.camera = cam
shown = [o for o in scene.objects if o is not cam]
corners = [o.matrix_world @ Vector(c) for o in shown for c in o.bound_box]
low = Vector([min(c[i] for c in corners) for i in range(3)])
high = Vector([max(c[i] for c in corners) for i in range(3)])
middle = (low + high) / 2
middle.z = 0.62 * high.z
scene.render.resolution_x, scene.render.resolution_y = 900, 1000
cam.data.ortho_scale = 0.62 * high.z
for side, at, turn in (('front', Vector((0, -5, 0)), (math.pi / 2, 0, 0)), ('side', Vector((5, 0, 0)), (math.pi / 2, 0, math.pi / 2))):
    cam.location = middle + at
    cam.rotation_euler = turn
    scene.render.filepath = f'{out}-{side}.png'
    bpy.ops.render.render(write_still=True)
