"""Photographs of the human from the source file, in Cycles, for judging against photographs of real people.

blender --background <sex>.blend --python blender/renders.py -- <out dir> [set ...]

Sets: `hair` (each cut alone, without the body, from the front, the side, the back and above; it runs alone),
`look` (a quick front, side, back and face), `closeups` (face, eyes, hands, skin under raking light), `poses`
(standing, walking, sprinting, astride, punching, lying, seated and on heels, front, side and back), `options` (each
breast size of the settings with and without implants, the extremes of build and fitness, age, pregnancy, nipples,
penis sizes), `bends` (the joints that crease, up close). With none named, all of them. `HUMAN_SAMPLES` and
`HUMAN_SIZE` set the samples and the longer side; `HUMAN_CUT` and `HUMAN_PUBIC` the hair cut and the pubic style
shown, `none` for none.
"""
import bpy, sys, os, math, json
import numpy as np
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import anatomy, settings

args = sys.argv[sys.argv.index('--') + 1:]
OUT = os.path.abspath(args[0]); os.makedirs(OUT, exist_ok=True)
SETS = args[1:] or ['look', 'closeups', 'poses', 'options', 'bends']   # `hair` is asked for by name, and runs alone
SAMPLES, SIZE = int(os.environ.get('HUMAN_SAMPLES', 96)), int(os.environ.get('HUMAN_SIZE', 1400))
SEX = os.path.splitext(os.path.basename(bpy.data.filepath))[0]
S = json.loads(bpy.context.scene['human']) if 'human' in bpy.context.scene else settings.defaults(SEX)

s = bpy.context.scene
rig = bpy.data.objects['Skeleton']
body = bpy.data.objects['Body']
poser = anatomy.Poser(rig)
shown = os.environ.get('HUMAN_SHOW', 'high')      # the subdivided body is photographed; `base` the body as made
if 'BodyHigh' in bpy.data.objects:
    bpy.data.objects['BodyHigh'].hide_render = shown != 'high'
    body.hide_render = shown == 'high'
    if shown == 'high': body = bpy.data.objects['BodyHigh']
for o in bpy.data.objects:
    if o.name.startswith(('BodySculpt', 'BodyLow', 'Strands-', 'Guides-', 'PubicStrands-', 'PubicGuides-')): o.hide_render = True
# The cut and the pubic style shown, by name; `none` shows none of them, so the body is judged without its hair.
CUT, PUBIC = os.environ.get('HUMAN_CUT'), os.environ.get('HUMAN_PUBIC')
for o in bpy.data.objects:
    if CUT and o.name.startswith('Groom-'): o.hide_render = o.name != f'Groom-{CUT}'
    if PUBIC and o.name.startswith('PubicGroom-'): o.hide_render = o.name != f'PubicGroom-{PUBIC}'
penis = bpy.data.objects.get('Penis')
if penis: penis.hide_render = SEX == 'woman'

s.render.engine = 'CYCLES'
s.cycles.samples = SAMPLES; s.cycles.use_denoising = True
prefs = bpy.context.preferences.addons['cycles'].preferences
try:
    prefs.compute_device_type = 'METAL'; prefs.get_devices()
    for d in prefs.devices: d.use = True
    s.cycles.device = 'GPU'
except Exception as e: print('RENDERS no GPU:', e)
s.view_settings.view_transform = 'AgX'; s.view_settings.look = 'None'
s.render.image_settings.file_format = 'JPEG'; s.render.image_settings.quality = 92
s.world = bpy.data.worlds.new('Studio'); s.world.use_nodes = True
s.world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.5, 0.5, 0.52, 1)
s.world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.22


def light(name, at, size, power, color=(1, 1, 1)):
    d = bpy.data.lights.new(name, 'AREA'); d.size = size; d.energy = power; d.color = color
    o = bpy.data.objects.new(name, d); s.collection.objects.link(o); o.location = at
    return o


def aim(o, target):
    o.rotation_euler = (Vector(target) - o.location).to_track_quat('-Z', 'Y').to_euler()


KEY, FILL, RIM = light('Key', (1.6, -2.4, 2.4), 1.6, 330, (1.0, 0.96, 0.9)), light('Fill', (-2.2, -1.8, 1.4), 2.5, 70, (0.9, 0.95, 1.0)), light('Rim', (-1.2, 2.4, 2.3), 1.2, 60)
floor = bpy.data.objects.new('Floor', bpy.data.meshes.new('Floor')); s.collection.objects.link(floor)
floor.data.from_pydata([(-6, -6, 0), (6, -6, 0), (6, 6, 0), (-6, 6, 0)], [], [(0, 1, 2, 3)])
fm = bpy.data.materials.new('Floor'); fm.use_nodes = True
fm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.42, 0.42, 0.43, 1)
fm.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 0.7
floor.data.materials.append(fm)
cam = bpy.data.objects.new('Camera', bpy.data.cameras.new('Camera')); s.collection.objects.link(cam); s.camera = cam


def bone(name):
    return np.array(rig.matrix_world @ rig.pose.bones[name].head)


def shoot(name, target, distance, yaw, lens=85, pitch=0.0, wide=False, raking=False):
    """A photograph of `target` from `distance` away, from `yaw` degrees round the figure (0 in front), `pitch` up."""
    target = Vector(target)
    y, p = math.radians(yaw), math.radians(pitch)
    cam.location = target + Vector((math.sin(y) * math.cos(p), -math.cos(y) * math.cos(p), math.sin(p))) * distance
    aim(cam, target); cam.data.lens = lens
    s.render.resolution_x, s.render.resolution_y = (SIZE, int(SIZE * 0.7)) if wide else (int(SIZE * 0.6), SIZE)
    for l, at in ((KEY, (1.6, -2.4, 2.4)), (FILL, (-2.2, -1.8, 1.4)), (RIM, (-1.2, 2.4, 2.3))):
        l.location = Vector(at); l.location.rotate(__import__('mathutils').Euler((0, 0, y)))
        if raking and l is KEY: l.location = target + Vector((math.cos(y) * 1.2, math.sin(y) * 1.2, 0.15))
        l.hide_render = raking and l is not KEY
        aim(l, target)
    s.render.filepath = os.path.join(OUT, f'{SEX}-{name}.jpg')
    bpy.ops.render.render(write_still=True)
    print('RENDERS', s.render.filepath, flush=True)


def keys(values):
    for o in bpy.data.objects:
        if o.type == 'MESH' and o.data.shape_keys:
            for k in o.data.shape_keys.key_blocks[1:]:
                if not k.name.startswith('fix-'): k.value = values.get(k.name, 0.0)


def whole(name, lying=False, views=(('front', 0), ('side', 90), ('back', 180))):
    low = min((rig.matrix_world @ b.head).z for b in rig.pose.bones)
    top = max((rig.matrix_world @ b.tail).z for b in rig.pose.bones)
    mid = np.mean([np.array(rig.matrix_world @ b.head) for b in rig.pose.bones], axis=0)
    span = max(top - low, 1.0) if not lying else 1.9
    for view, yaw in views:
        shoot(f'{name}-{view}', (mid[0], mid[1], (top + low) / 2), span * 2.5, yaw, lens=70, pitch=25 if lying else 4, wide=lying)


def both(values):
    """`values` for the left side, and the same for the right."""
    out = dict(values)
    for k, v in values.items():
        if '_l.' in k: out.setdefault(k.replace('_l.', '_r.'), v)
    return out


ARMS_DOWN = both({'upperarm_l.abduct': 8, 'lowerarm_l.flex': 12})
# Each pose photographed, as anatomical angles in degrees, and how the whole figure is turned and moved.
POSES = {
    'standing': (ARMS_DOWN, None),
    'walking': ({**ARMS_DOWN, 'thigh_l.flex': 28, 'calf_l.flex': 12, 'thigh_r.flex': -14, 'calf_r.flex': 32, 'foot_r.dorsiflex': -18,
                 'upperarm_l.flex': -18, 'upperarm_r.flex': 22, 'lowerarm_r.flex': 25, 'spine_02.turn': 4}, None),
    'sprinting': ({'upperarm_l.abduct': 10, 'upperarm_r.abduct': 10, 'thigh_l.flex': 75, 'calf_l.flex': 95, 'thigh_r.flex': -18, 'calf_r.flex': 45,
                   'foot_r.dorsiflex': -35, 'ball_r.extend': 30, 'upperarm_l.flex': -45, 'lowerarm_l.flex': 95, 'upperarm_r.flex': 50, 'lowerarm_r.flex': 100,
                   'spine_01.flex': 8, 'spine_02.flex': 6, 'spine_02.turn': 8}, (10, 0, 0)),
    'astride': (both({'thigh_l.flex': 72, 'thigh_l.abduct': 24, 'calf_l.flex': 78, 'upperarm_l.flex': 58, 'upperarm_l.abduct': 12, 'lowerarm_l.flex': 22,
                      'spine_01.flex': 10, 'spine_02.flex': 10, 'spine_03.flex': 6, 'head.flex': -12, 'neck_01.flex': -10}), (8, 0, 0)),
    'punching': ({**ARMS_DOWN, 'upperarm_r.flex': 85, 'upperarm_r.abduct': 28, 'lowerarm_r.flex': 5, 'upperarm_l.flex': 30, 'upperarm_l.abduct': 25, 'lowerarm_l.flex': 120,
                  'spine_03.turn': 12, 'spine_02.turn': 10, 'thigh_l.flex': 18, 'calf_l.flex': 15, 'thigh_r.flex': -12, 'calf_r.flex': 14,
                  **{f'{f}_0{k}_r.flex': 80 for f in ('index', 'middle', 'ring', 'pinky') for k in (1, 2)}}, None),
    'lying': ({**ARMS_DOWN, 'upperarm_l.abduct': 40, 'upperarm_r.abduct': 25, 'thigh_l.abduct': 12, 'calf_r.flex': 25, 'thigh_r.flex': 15, 'head.turn': 25}, (-90, 0, 0)),
    'seated': (both({'thigh_l.flex': 88, 'calf_l.flex': 90, 'upperarm_l.flex': 20, 'upperarm_l.abduct': 6, 'lowerarm_l.flex': 55}), None),
    'heels': (both({**ARMS_DOWN, 'foot_l.dorsiflex': -17, 'ball_l.extend': 17}), None),
}


def pose(name):
    values, turned = POSES[name]
    poser.pose(values)
    root = rig.pose.bones['Root'] if 'Root' in rig.pose.bones else rig.pose.bones['pelvis']
    rig.rotation_euler = [math.radians(a) for a in (turned or (0, 0, 0))]
    rig.location = (0, 0, 0)
    bpy.context.view_layer.update()
    low = min(min((rig.matrix_world @ b.head).z, (rig.matrix_world @ b.tail).z) for b in rig.pose.bones)
    rig.location = (0, 0, -low + (0.09 if name == 'lying' else 0.03 if name != 'heels' else 0.0))
    bpy.context.view_layer.update()


if 'hair' in SETS:
    # each cut alone, nothing of the body drawn, so the groom is judged by itself and the body needs no new picture
    pose('standing'); keys({})
    for o in bpy.data.objects:
        if o.type == 'MESH' and o is not floor: o.hide_render = True
        if o.name.startswith('PubicGroom-'): o.hide_render = True
    grooms = [o for o in bpy.data.objects if o.name.startswith('Groom-')]
    head = bone('head')
    for groom in grooms:
        for o in grooms: o.hide_render = o is not groom; o.hide_viewport = o is not groom
        cut = groom.name[len('Groom-'):]
        long = cut in ('long', 'ponytail')
        target, away = (head + np.array([0, 0.02, -0.12]), 2.6) if long else (head + np.array([0, 0.0, 0.07]), 1.3)
        for view, yaw, pitch in (('front', 0, 0), ('side', 90, 0), ('back', 180, 0), ('top', 150, 55)):
            shoot(f'hair-{cut}-{view}', target, away, yaw, lens=105, pitch=pitch)
    sys.exit(0)
if 'look' in SETS:
    pose('standing'); keys({})
    whole('look')
    shoot('look-face', bone('head') + np.array([0, -0.05, 0.07]), 1.1, 12, lens=105)
if 'closeups' in SETS:
    pose('standing'); keys({})
    head = bone('head')
    shoot('close-face', head + np.array([0, -0.06, 0.075]), 0.75, 10, lens=105)
    shoot('close-face-side', head + np.array([0, -0.04, 0.075]), 0.8, 80, lens=105)
    shoot('close-eyes', (bone('eye_l') + bone('eye_r')) / 2, 0.42, 6, lens=135, wide=True)
    shoot('close-mouth', head + np.array([0, -0.1, 0.01]), 0.4, 8, lens=135, wide=True)
    keys({'face-mouth-open': 0.9}); shoot('close-mouth-open', head + np.array([0, -0.1, 0.0]), 0.4, 8, lens=135, wide=True); keys({})
    keys({'face-eye-left-closure': 1, 'face-eye-right-closure': 1}); shoot('close-eyes-closed', (bone('eye_l') + bone('eye_r')) / 2, 0.42, 6, lens=135, wide=True); keys({})
    poser.pose(both({'upperarm_l.flex': 55, 'upperarm_l.abduct': 30, 'lowerarm_l.flex': 35})); bpy.context.view_layer.update()
    shoot('close-hands', (bone('hand_l') + bone('hand_r')) / 2 + np.array([0, 0, -0.05]), 1.0, 0, lens=105, wide=True)
    pose('standing')
    shoot('close-skin-raking', bone('spine_03') + np.array([0, -0.1, 0.0]), 0.6, 0, lens=105, raking=True)
    shoot('close-feet', (bone('foot_l') + bone('foot_r')) / 2 + np.array([0, -0.05, -0.03]), 1.2, 25, lens=85, pitch=25, wide=True)
if 'poses' in SETS:
    keys({})
    for name in POSES:
        pose(name); whole(f'pose-{name}', lying=name == 'lying')
if 'bends' in SETS:
    keys({})
    poser.pose(both({'upperarm_l.flex': 110, 'upperarm_l.abduct': 20})); bpy.context.view_layer.update()
    shoot('bend-shoulders-raised-forward', bone('spine_04'), 1.3, 35, lens=85, wide=True)
    shoot('bend-shoulders-raised-forward-back', bone('spine_04'), 1.3, 180, lens=85, wide=True)
    poser.pose(both({'thigh_l.flex': 60, 'calf_l.flex': 125})); bpy.context.view_layer.update()
    shoot('bend-knees', (bone('calf_l') + bone('calf_r')) / 2, 1.2, 70, lens=85, wide=True)
    poser.pose(both({'thigh_l.flex': 100, 'thigh_l.abduct': 25, 'calf_l.flex': 80})); bpy.context.view_layer.update()
    shoot('bend-hips-astride', bone('pelvis'), 1.5, 55, lens=85, wide=True)
    shoot('bend-hips-astride-back', bone('pelvis'), 1.5, 150, lens=85, wide=True)
    poser.pose(both({'upperarm_l.flex': 45, 'lowerarm_l.flex': 135, 'hand_l.flex': 60})); bpy.context.view_layer.update()
    shoot('bend-elbows-wrists', bone('spine_03'), 1.3, 60, lens=85, wide=True)
    poser.pose({'spine_01.flex': 28, 'spine_02.flex': 25, 'spine_03.flex': 14, 'neck_01.flex': 25, **ARMS_DOWN}); bpy.context.view_layer.update()
    shoot('bend-spine-neck', bone('spine_03'), 2.0, 90, lens=85)
    poser.pose(both({'foot_l.dorsiflex': -40, 'ball_l.extend': 35})); bpy.context.view_layer.update()
    shoot('bend-ankles', (bone('foot_l') + bone('foot_r')) / 2, 0.9, 70, lens=105, wide=True)
if 'options' in SETS:
    pose('standing')
    chest = bone('spine_03') + np.array([0, -0.05, 0.02])
    woman = SEX == 'woman'
    for size, values in S['breasts'].items():
        for shape, more in (('natural', {}), ('implants', {'implants': 1.0})):
            if size == 'flat' and shape == 'implants': continue     # implants are breasts, never a flat chest
            keys({**values, **more})
            shoot(f'option-breasts-{size}-{shape}-front', chest, 1.3, 0, lens=85, wide=True)
            shoot(f'option-breasts-{size}-{shape}-side', chest, 1.3, 75, lens=85, wide=True)
    for name, values in (('nipples-small', {'nipples-decr': 0.5}), ('nipples-large', {'nipples-incr': 1.0})):
        keys(values); shoot(f'option-{name}', chest, 0.9, 30, lens=105, wide=True)
    for name, values in (('build-slight', {'build-decr': 1}), ('build-obese', {'build-incr': 1}), ('fit-none', {'fit-decr': 1}), ('fit-athletic', {'fit-incr': 1}),
                         ('obese-athletic', {'build-incr': 1, 'fit-incr': 1, 'build-incr-fit-incr': 1}), ('slight-athletic', {'build-decr': 1, 'fit-incr': 1, 'build-decr-fit-incr': 1}),
                         ('senior', {'age-incr': 0.6})) + ((('pregnant', {'pregnant': 1.0}),) if woman else ()):
        keys(values); whole(f'option-{name}', views=(('front', 0), ('side', 90)))
    if penis:
        penis.hide_render = False
        for name, values in (('small', {'penis-decr': 1.0}), ('default', {}), ('large', {'penis-incr': 1.0})):
            keys(values); shoot(f'option-penis-{name}', bone('pelvis') + np.array([0, -0.08, -0.08]), 0.9, 30, lens=105, wide=True)
    keys({})
