"""The human, a woman or a man, built from MPFB and MakeHuman's CC0 assets for the EgoNitida engine.

blender --background --factory-startup --python blender/human.py -- <woman|man> <out dir> [settings.json]

Writes `<sex>.blend` (the source, with its Cycles materials, the groom as hair curves and a copy to sculpt on),
`<sex>.joints.json` and `<sex>.keys.json`, and then the exports as `export.py` makes them: the figure without hair at
three levels of detail, and each hair cut and pubic style as a file of its own on the same skeleton.
Everything is made from `settings.py`, and what a settings file replaces in it; nothing is done by hand. With
`HUMAN_FAST=1` the hair and the levels of detail are left out, for trying a change to the body.
"""
import bpy, bmesh, sys, os, json, math
import numpy as np
from mathutils import Vector, Matrix

SEX, OUT, *GIVEN = sys.argv[sys.argv.index('--') + 1:]
OUT = os.path.abspath(OUT); os.makedirs(OUT, exist_ok=True)
WOMAN = SEX == 'woman'
FAST = bool(os.environ.get('HUMAN_FAST'))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import settings
S = settings.load(SEX, GIVEN[0] if GIVEN else None)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.preferences.addon_enable(module='bl_ext.blender_org.mpfb')
from bl_ext.blender_org.mpfb.services.humanservice import HumanService
from bl_ext.blender_org.mpfb.services.targetservice import TargetService
from bl_ext.blender_org.mpfb.services.clothesservice import ClothesService
from bl_ext.blender_org.mpfb.services.locationservice import LocationService
from bl_ext.blender_org.mpfb.entities.objectproperties import HumanObjectProperties
import anatomy

MASS, FACE_UNITS, VISEMES, EXPRESSIONS = S['mass'], S['face_units'], S['visemes'], S['expressions']


def log(*a): print('HUMAN', *a, flush=True)


# ---------------------------------------------------------------- the body as MPFB makes it
info = HumanService._create_default_human_info_dict()
info['phenotype'].update(S['phenotype'])
info.update(rig='game_engine_with_breast', skin_material_type='ENHANCED_SSS', eyes_material_type='MAKESKIN',
            alternative_materials={S['eyes']['uuid']: S['eyes']['color']}, **S['assets'])
settings = HumanService.get_default_deserialization_settings()
settings.update(subdiv_levels=0, material_instances='NEVER')
body = HumanService.deserialize_from_dict(info, settings)
rig = body.parent
N = len(body.data.vertices)
USER = LocationService.get_user_data()
# The body for far off: MakeHuman's low proxy, fitted and weighed as MPFB does it, carrying the same keys.
low = HumanService.add_mhclo_asset(os.path.join(USER, 'proxymeshes', *S['proxy']),
                                   body, asset_type='Proxymeshes', subdiv_levels=0, material_type='NONE')
assets = [o for o in rig.children if o.type == 'MESH' and o is not body]

# Hair: each cut groomed over one of MakeHuman's hair shells, fitted to the head, along its picture's strands; only
# the paths are kept, the shell goes.
import hair
CUTS = {} if FAST else S['cuts']
DEFAULT_CUT = S['cut']
PATHS = {}
for cut, (shell_name, count, boost) in CUTS.items():
    shell = HumanService.add_mhclo_asset(os.path.join(USER, 'hair', shell_name, shell_name + '.mhclo'), body, asset_type='Hair',
                                         subdiv_levels=0, material_type='MAKESKIN')
    PATHS[cut] = hair.paths_from_shell(shell, count=count, top_boost=boost)
    bpy.data.objects.remove(shell)
    log('groomed', cut, len(PATHS[cut]), 'paths')


def mixed(o=None):
    """The mesh's points with every shape key at its value."""
    o = o or body
    if o.data.shape_keys is None:
        co = np.empty(len(o.data.vertices) * 3); o.data.vertices.foreach_get('co', co); return co.reshape(-1, 3)
    k = o.shape_key_add(name='mixed', from_mix=True)
    co = np.empty(len(o.data.vertices) * 3); k.data.foreach_get('co', co); o.shape_key_remove(k)
    return co.reshape(-1, 3)


def shaped(**changed):
    """The body's points with its macros changed so, and then put back."""
    kept = {name: HumanObjectProperties.get_value(name, entity_reference=body) for name in changed}
    for name, value in changed.items(): HumanObjectProperties.set_value(name, value, entity_reference=body)
    TargetService.reapply_macro_details(body, remove_zero_weight_targets=False)
    co = mixed()
    for name, value in kept.items(): HumanObjectProperties.set_value(name, value, entity_reference=body)
    TargetService.reapply_macro_details(body, remove_zero_weight_targets=False)
    return co


TARGETS = LocationService.get_mpfb_data('targets')


def detail(*names, weight=1.0):
    """What MakeHuman's detail targets `names` move the body by, together."""
    made = [TargetService.load_target(body, os.path.join(TARGETS, n + '.target.gz'), weight=weight, name=f'tmp-{k}') for k, n in enumerate(names)]
    co = mixed()
    for k in range(len(names)): body.shape_key_remove(body.data.shape_keys.key_blocks[f'tmp-{k}'])
    return co - BASE


BASE = mixed()
GROUP = {g.name: g.index for g in body.vertex_groups}


def group_weights(name):
    w = np.zeros(N); i = GROUP[name]
    for v in body.data.vertices:
        for g in v.groups:
            if g.group == i: w[v.index] = g.weight
    return w


NORMALS = np.array([tuple(v.normal) for v in body.data.vertices])

# ---------------------------------------------------------------- the shapes a project turns: name -> what it moves the body by
# Girth and volume only: lengths, and so height, are the bones' (the engine's shaping notes, contract 3).
D, SOURCE = {}, {}


def key(name, delta, source):
    D[name], SOURCE[name] = delta, source


key('build-decr', shaped(weight=0.0) - BASE, 'macro weight 0')
if WOMAN:
    key('build-incr', shaped(weight=1.0) - BASE, 'macro weight 1')
else:   # a man's macro weight 1 is barely heavier than his weight 0.5; his fat goes to the belly and the waist
    key('build-incr', shaped(weight=1.0) - BASE + detail('stomach/stomach-pregnant-incr', weight=0.35)
        + detail('torso/measure-waist-circ-incr', weight=0.8), 'macro weight 1, stomach-pregnant-incr at 0.35, measure-waist-circ-incr at 0.8')
key('fit-decr', shaped(muscle=0.0) - BASE, 'macro muscle 0')
key('fit-incr', shaped(muscle=1.0) - BASE, 'macro muscle 1')
# what build and fitness do together beyond what each does alone, weighed by the product of the two
for b, wv in (('decr', 0.0), ('incr', 1.0)):
    for f, mv in (('decr', 0.0), ('incr', 1.0)):
        key(f'build-{b}-fit-{f}', shaped(weight=wv, muscle=mv) - BASE - D[f'build-{b}'] - D[f'fit-{f}'], f'macro weight {wv:g} and muscle {mv:g}, less each alone')
key('age-incr', shaped(age=1.0) - BASE, 'macro age 1, from 0.5: adult to old')
key('pregnant', detail('stomach/stomach-pregnant-incr'), 'stomach-pregnant-incr')
if WOMAN:
    key('breasts-decr', shaped(cupsize=0.0, firmness=0.8) - BASE, 'macro cup 0, firm')
    key('breasts-incr', shaped(cupsize=1.0) - BASE, 'macro cup 1')
else:   # a man's chest is flat as made; breasts are a woman's, laid on it
    key('breasts-incr', shaped(gender=0.0, cupsize=1.0) - shaped(gender=0.0, cupsize=0.0, firmness=0.8), 'a woman\'s macro cup 1 less cup 0')


def implants():
    """Breasts as after surgery: each drawn onto a ball standing out from the chest, round and high, the two alike."""
    delta = np.zeros((N, 3))
    # the ball laid out on a medium breast, as the settings' `breasts` turn it; the key reshapes the breast of the size
    # chosen and adds none of its own, so small implants stay smaller than large natural breasts
    full = BASE + sum((D[k] * v for k, v in S['breasts']['medium'].items()), np.zeros((N, 3)))
    w = group_weights('breast_l')
    region = w > 0.02
    core = w > 0.5
    apex = full[core][np.argmin(full[core][:, 1])]
    wall = full[region & (w < 0.15)]
    wall_y = np.median(wall[:, 1])
    depth = max(wall_y - apex[1], 0.035) * 1.12
    cx, cz = full[core][:, 0].mean(), full[core][:, 2].mean() + 0.006
    radius = max(depth, 0.062)
    centre = np.array([cx, wall_y - depth + radius, cz])
    for i in np.flatnonzero(region):
        p = full[i]; out = p - centre; out /= max(np.linalg.norm(out), 1e-9)
        on = centre + out * radius
        if on[1] > p[1]: on = p * 0.5 + on * 0.5      # behind the skin there: only eased toward the ball
        delta[i] = (on - p) * anatomy.smooth((w[i] - 0.02) / 0.5)
    mirror = np.loadtxt(os.path.join(LocationService.get_mpfb_data('mesh_metadata'), 'hm08.mirror'), dtype=int, usecols=(0, 1))
    for a, b_ in mirror[:, :2]:
        if region[a] and a != b_ and a < N and b_ < N: delta[b_] = delta[a] * np.array([-1, 1, 1])
    return delta


key('implants', implants(), 'made: each breast drawn onto a ball')
nip = np.maximum(group_weights('nipple'), group_weights('nippleTip'))[:, None]
key('nipples-decr', -0.004 * nip * NORMALS, 'made: the nipples drawn in along their normals')
key('nipples-incr', 0.004 * nip * NORMALS, 'made: the nipples drawn out along their normals')
key('penis-decr', detail('genitals/penis-length-decr', 'genitals/penis-circ-decr', 'genitals/penis-testicles-decr', weight=0.6), 'penis-length, -circ and -testicles decr at 0.6')
key('penis-incr', detail('genitals/penis-length-incr', 'genitals/penis-circ-incr', 'genitals/penis-testicles-incr', weight=0.6), 'penis-length, -circ and -testicles incr at 0.6')
for unit in FACE_UNITS:
    key(f'face-{unit}', detail(f'expression/units/caucasian/{unit}'), f'expression unit {unit}')


def figures():
    """The figures `anatomy/inside.py` shaped round the anatomy, each as it moves this body's points, by the nearest
    point of the skin it shaped; MakeHuman's joint cubes stay. None without them."""
    if not S['figures']: return None
    from mathutils import kdtree
    kept = np.load(os.path.join(S['figures'], f'{SEX}.figures.npz'))
    made = kept['made']
    tree = kdtree.KDTree(len(made))
    for i, p in enumerate(made): tree.insert(p, i)
    tree.balance()
    nearest = [tree.find(p) for p in BASE]
    index = np.array([i for _, i, _ in nearest])
    far = np.array([d for _, _, d in nearest])
    skin = ~helper_or_cube
    if far[skin].max() > 1e-3: raise ValueError(f'the figures were shaped from another body: {far[skin].max() * 1000:.1f} mm off')
    cube = group_weights('JointCubes') > 0.5
    moved = {name: np.where(cube[:, None], 0.0, kept[name][index] - made[index])
             for name in kept.files if kept[name].shape == made.shape and name != 'made'}
    order = np.argsort(kept['column_z'])
    return moved, (kept['column_z'][order], kept['column_depth'][order]), float(kept['inward'])


helper_or_cube = np.maximum(group_weights('HelperGeometry'), group_weights('JointCubes')) > 0.5
FIGURES = figures()
if FIGURES:
    for name, moved in FIGURES[0].items():
        if name != 'fit': key(f'figure-{name}', moved - FIGURES[0]['fit'], f'made: the {name} figure, shaped round the anatomy')
log('keys', len(D))

# ---------------------------------------------------------------- the keys on the body, and on what it wears by MakeHuman's own fitting
TargetService.bake_targets(body)
if FIGURES:
    BASE = BASE + FIGURES[0]['fit']
    body.data.vertices.foreach_set('co', BASE.ravel()); body.data.update()
body.shape_key_add(name='Basis', from_mix=False)
for name, delta in D.items():
    k = body.shape_key_add(name=name, from_mix=False); k.data.foreach_set('co', (BASE + delta).ravel()); k.value = 0.0
for o in assets: ClothesService.fit_clothes_to_human(o, body, set_parent=False)
asset_base = {o.name: mixed(o) for o in assets}
asset_keys = {o.name: {} for o in assets}
for name in D:
    reach = float(np.linalg.norm(D[name], axis=1).max())
    if reach < 1e-4: continue
    body.data.shape_keys.key_blocks[name].value = 1.0
    for o in assets:
        ClothesService.fit_clothes_to_human(o, body, set_parent=False)
        moved = mixed(o) - asset_base[o.name]
        if np.linalg.norm(moved, axis=1).max() > 1e-4: asset_keys[o.name][name] = moved
    body.data.shape_keys.key_blocks[name].value = 0.0
for o in assets:
    ClothesService.fit_clothes_to_human(o, body, set_parent=False)
    o.shape_key_add(name='Basis', from_mix=False)
    for name, moved in asset_keys[o.name].items():
        moved[np.linalg.norm(moved, axis=1) < 1e-4] = 0.0
        k = o.shape_key_add(name=name, from_mix=False); k.data.foreach_set('co', (asset_base[o.name] + moved).ravel()); k.value = 0.0
    log('asset', o.name, len(o.data.vertices), 'verts,', len(asset_keys[o.name]), 'keys')

# Where the joints are in the body, read from the mesh as made, before its helpers go.
PLAN = anatomy.plan(anatomy.body_from_blender(body), mass=MASS, sex='female' if WOMAN else 'male',
                    **(dict(column=FIGURES[1], inward=FIGURES[2]) if FIGURES else {}))


def select(o):
    bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active = o


def keep_only(o, keep):
    """`o` with only the vertices `keep` says to keep, its shape keys and weights with them."""
    bm = bmesh.new(); bm.from_mesh(o.data); bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not keep[v.index]], context='VERTS')
    bm.to_mesh(o.data); bm.free(); o.data.update()


def drop_modifiers(o):
    for m in list(o.modifiers):
        if m.type != 'ARMATURE': o.modifiers.remove(m)


# The penis is MakeHuman's own, the base mesh's `helper-genital`, as a mesh of its own, so it is shown or hidden.
helper = np.maximum(group_weights('HelperGeometry'), group_weights('JointCubes')) > 0.5
genital = group_weights('helper-genital') > 0.5
select(body); bpy.ops.object.duplicate()
penis = bpy.context.view_layer.objects.active
drop_modifiers(penis); keep_only(penis, genital)
for k in [k for k in penis.data.shape_keys.key_blocks if k.name not in ('Basis', 'penis-decr', 'penis-incr', 'build-decr', 'build-incr', 'age-incr')]:
    penis.shape_key_remove(k)
drop_modifiers(body); keep_only(body, ~helper)
for name in ('penis-decr', 'penis-incr'): body.shape_key_remove(body.data.shape_keys.key_blocks[name])
log('body', len(body.data.vertices), 'verts', len(body.data.polygons), 'faces; penis', len(penis.data.vertices), 'verts')

# ---------------------------------------------------------------- names
rig.name = rig.data.name = 'Skeleton'
body.name = body.data.name = 'Body'
penis.name = penis.data.name = 'Penis'
for o in assets:
    drop_modifiers(o)
    short = o.name.split('.')[-1].lower()
    o.name = o.data.name = next(new for old, new in (('high-poly', 'Eyes'), ('female1605', 'BodyLow'), ('male1591', 'BodyLow'), ('eyebrow', 'Brows'), ('eyelash', 'Lashes'), ('teeth', 'Teeth'), ('tongue', 'Tongue'), ('', short)) if short.startswith(old))
eyes = bpy.data.objects['Eyes']
meshes = [body, penis] + assets
low.data.materials.clear(); low.data.materials.append(body.data.materials[0])

# ---------------------------------------------------------------- skin in three materials: the face, the body, the limbs
skin = body.data.materials[0]
skin.name = 'SkinBody'
face_mat = skin.copy(); face_mat.name = 'SkinFace'
limb_mat = skin.copy(); limb_mat.name = 'SkinLimbs'
body.data.materials.append(face_mat); body.data.materials.append(limb_mat)
names = {g.index: g.name for g in body.vertex_groups}
HEAD_BONES, LIMB_BONES = ('head', 'neck_01'), ('upperarm', 'lowerarm', 'hand', 'thigh', 'calf', 'foot', 'ball', 'index', 'middle', 'ring', 'pinky', 'thumb')
part = np.zeros(len(body.data.vertices), int)
for v in body.data.vertices:
    best = max(((g.weight, names[g.group]) for g in v.groups if names[g.group] in rig.data.bones), default=(0, 'pelvis'))[1]
    part[v.index] = 1 if best in HEAD_BONES else 2 if best.startswith(LIMB_BONES) else 0
for p in body.data.polygons:
    p.material_index = int(np.bincount(part[list(p.vertices)], minlength=3).argmax())

# ---------------------------------------------------------------- the cornea: MakeHuman's clear shell over each eyeball, as a mesh of its own
def cornea():
    """The eye's outer shell, which MakeHuman lays over the iris and the sclera, split off and made clear, so light
    is bent and thrown back by it as by a wet eye; the eyeball under it keeps the picture of the iris and the sclera."""
    uv = eyes.data.uv_layers.active.data
    shell = np.zeros(len(eyes.data.vertices), bool)
    for p in eyes.data.polygons:
        if all(uv[l].uv.x > 0.8 and uv[l].uv.y < 0.2 for l in p.loop_indices): shell[list(p.vertices)] = True
    select(eyes); bpy.ops.object.duplicate()
    o = bpy.context.view_layer.objects.active
    keep_only(o, shell); keep_only(eyes, ~shell)
    o.name = o.data.name = 'Cornea'
    m = bpy.data.materials.new('Cornea'); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (1, 1, 1, 1); b.inputs['Roughness'].default_value = 0.02
    b.inputs['Transmission Weight'].default_value = 1.0; b.inputs['IOR'].default_value = 1.376
    m.surface_render_method = 'BLENDED'
    o.data.materials.clear(); o.data.materials.append(m)
    return o


cornea_obj = cornea()
meshes.append(cornea_obj)

# ---------------------------------------------------------------- the skeleton made anatomical, and everything weighed to it
anatomy.build_skeleton(rig, PLAN, eyes=eyes)
anatomy.weigh(meshes, rig, PLAN)
low.hide_set(True)   # what touches and what is worn are placed on the body itself
bpy.context.view_layer.update()
anatomy.touches(rig, PLAN, bpy.context.scene)
F = anatomy.frames_of(rig)


def surface(origin, direction, reach=0.3):
    """Where the ray from `origin` first meets the figure."""
    dg = bpy.context.evaluated_depsgraph_get()
    hit, where, *_ = bpy.context.scene.ray_cast(dg, Vector(origin), Vector(direction), distance=reach * 2)
    return np.array(where) if hit else np.array(origin) + np.array(direction) * reach


def attach(name, bone, at):
    """A node `attach-<name>` hung from `bone` at `at`, for what is worn there."""
    e = bpy.data.objects.new(f'attach-{name}', None); bpy.context.scene.collection.objects.link(e)
    e.empty_display_size = 0.02; e.parent = rig; e.parent_type = 'BONE'; e.parent_bone = bone
    e.matrix_world = Matrix.Translation(Vector(at))


L = PLAN['landmarks']
eye_l, eye_r = F['eye_l']['head'], F['eye_r']['head']
between = (eye_l + eye_r) / 2
attach('glasses', 'head', surface(between + np.array([0, -0.2, 0.004]), (0, 1, 0)))
for side, s in anatomy.SIDES:
    ear = L[f'ear_{side}']
    attach(f'earring_{side}', 'head', surface(ear + np.array([s * 0.2, 0.004, -0.028]), (-s, 0, 0)))
    attach(f'bag-shoulder_{side}', f'clavicle_{side}', surface(L[f'ac_{side}'] * np.array([0.8, 1, 1]) + np.array([0, 0, 0.2]), (0, 0, -1)))
    attach(f'bag-hand_{side}', f'hand_{side}', F[f'hand_{side}']['tail'])
attach('watch', 'lowerarm_twist_02_l', F['hand_l']['head'] - F['lowerarm_l']['y'] * 0.035)
attach('necklace', 'spine_04', L['notch'])
attach('headwear', 'head', surface(F['head']['head'] + np.array([0, 0, 0.4]), (0, 0, -1), reach=0.4))
attach('bag-back', 'spine_04', surface(F['spine_04']['head'] + np.array([0, 0.3, 0]), (0, -1, 0)))

low.hide_set(False)

# ---------------------------------------------------------------- where garments' edges fall: fields over the skin, and groups at common lengths
def fields():
    """Per vertex of the body: how far down an arm it is (0 at the shoulder joint, 0.5 at the elbow, 1 at the wrist),
    how far down a leg (0 at the hip joint, 0.5 at the knee, 1 at the ankle), how far below the waist and below the
    base of the neck, in metres, and how far from the pit of the throat; -1 where it is on no arm or leg."""
    me = body.data
    P = np.array([tuple(v.co) for v in me.vertices]); n = len(P)
    W = anatomy.read_weights(body, [b.name for b in rig.data.bones]); col = {b.name: k for k, b in enumerate(rig.data.bones)}
    arm, leg = np.full(n, -1.0), np.full(n, -1.0)
    for side, s in anatomy.SIDES:
        on = sum(W[:, col[b]] for b in col if b.endswith(f'_{side}') and b.startswith(('upperarm', 'lowerarm', 'hand', 'index', 'middle', 'ring', 'pinky', 'thumb'))) > 0.5
        sh, el, wr = F[f'upperarm_{side}']['head'], F[f'lowerarm_{side}']['head'], F[f'hand_{side}']['head']
        t1, t2 = anatomy.segment_t(P, sh, el), anatomy.segment_t(P, el, wr)
        arm[on] = np.where(t1 < 1, np.clip(t1, 0, 1) * 0.5, 0.5 + np.maximum(t2, 0) * 0.5)[on]
        on = sum(W[:, col[b]] for b in col if b.endswith(f'_{side}') and b.startswith(('thigh', 'calf', 'foot', 'subtalar', 'ball'))) > 0.5
        hp, kn, an = F[f'thigh_{side}']['head'], F[f'calf_{side}']['head'], F[f'foot_{side}']['head']
        t1, t2 = anatomy.segment_t(P, hp, kn), anatomy.segment_t(P, kn, an)
        leg[on] = np.where(t1 < 1, np.clip(t1, 0, 1) * 0.5, 0.5 + np.maximum(t2, 0) * 0.5)[on]
    waist_z = F['spine_01']['head'][2] + 0.05          # the natural waist, over the iliac crests
    neck_z = L['notch'][2] + 0.03
    return {'_arm': arm, '_leg': leg, '_waist_down': waist_z - P[:, 2], '_neck_down': neck_z - P[:, 2],
            '_throat': np.linalg.norm(P - L['notch'], axis=1)}, P, W, col


FIELDS, BP, BW, BCOL = fields()
for name, values in FIELDS.items():
    a = body.data.attributes.new(name, 'FLOAT', 'POINT'); a.data.foreach_set('value', values.astype(np.float32))
trunk = (FIELDS['_arm'] < 0) & (BW[:, [BCOL[b] for b in ('head', 'neck_01', 'neck_02')]].sum(1) < 0.5)
legs_or_hips = trunk | (FIELDS['_leg'] >= 0)
hip_down = FIELDS['_waist_down']
knee_down = float(F['spine_01']['head'][2] + 0.05 - F['calf_l']['head'][2])
REGIONS = {
    'sleeve-short': (FIELDS['_arm'] >= 0) & (FIELDS['_arm'] <= 0.22), 'sleeve-elbow': (FIELDS['_arm'] >= 0) & (FIELDS['_arm'] <= 0.52),
    'sleeve-long': (FIELDS['_arm'] >= 0) & (FIELDS['_arm'] <= 1.0),
    'top-cropped': trunk & (FIELDS['_neck_down'] > 0) & (hip_down < -0.09), 'top-waist': trunk & (FIELDS['_neck_down'] > 0) & (hip_down < 0.0),
    'top-tunic': trunk & (FIELDS['_neck_down'] > 0) & (hip_down < 0.2) & (FIELDS['_leg'] < 0.2),
    **{f'skirt-{k}': legs_or_hips & (hip_down > 0) & (hip_down < v) & (FIELDS['_arm'] < 0) for k, v in S['skirts'].items()},
    'legs-short': legs_or_hips & (hip_down > 0) & (FIELDS['_leg'] < 0.18), 'legs-bermuda': legs_or_hips & (hip_down > 0) & (FIELDS['_leg'] < 0.45),
    'legs-capri': legs_or_hips & (hip_down > 0) & (FIELDS['_leg'] < 0.72), 'legs-cropped': legs_or_hips & (hip_down > 0) & (FIELDS['_leg'] < 0.9),
    'legs-full': legs_or_hips & (hip_down > 0) & (FIELDS['_leg'] <= 1.0),
    'shaft-ankle': FIELDS['_leg'] > 0.93, 'shaft-calf': FIELDS['_leg'] > 0.72, 'shaft-knee': FIELDS['_leg'] > 0.53,
    'shaft-over-knee': FIELDS['_leg'] > 0.42, 'shaft-thigh': FIELDS['_leg'] > 0.25,
    'neckline-crew': trunk & (FIELDS['_throat'] < 0.075) & (BP[:, 1] < F['spine_04']['head'][1]),
    'neckline-v': trunk & (np.abs(BP[:, 0]) < np.clip(0.075 - (L['notch'][2] - BP[:, 2]) * 0.55, 0, 1)) & (BP[:, 1] < F['spine_04']['head'][1]) & (BP[:, 2] < L['notch'][2] + 0.03),
    'neckline-scoop': trunk & (((BP[:, 0] / 0.095) ** 2 + ((BP[:, 2] - L['notch'][2]) / 0.11) ** 2) < 1) & (BP[:, 1] < F['spine_04']['head'][1]),
}
for name, on in REGIONS.items():
    body.vertex_groups.new(name=name).add([int(i) for i in np.flatnonzero(on)], 1.0, 'REPLACE')
log('regions', {k: int(v.sum()) for k, v in REGIONS.items()})

# ---------------------------------------------------------------- weights an engine takes, joints, flesh, and corrective shapes
JOINTS, FLESH = anatomy.annotate(rig, PLAN, body, os.path.join(OUT, f'{SEX}.joints.json'))
bones = {b.name for b in rig.data.bones}
for o in meshes:
    select(o)
    bpy.ops.object.vertex_group_limit_total(group_select_mode='BONE_DEFORM', limit=4)
    bpy.ops.object.vertex_group_normalize_all(group_select_mode='BONE_DEFORM', lock_active=False)
    idx = {g.index: g.name for g in o.vertex_groups}
    bare = [v.index for v in o.data.vertices if not any(idx[g.group] in bones and g.weight > 0 for g in v.groups)]
    if bare:   # nothing may hang from no bone: what MakeHuman left unweighed goes with the head, or the pelvis
        to = 'pelvis' if o is penis else 'head'
        (o.vertex_groups.get(to) or o.vertex_groups.new(name=to)).add(bare, 1.0, 'REPLACE')
    log('mesh', o.name, len(o.data.vertices), 'verts,', len(bare), 'were unweighed')
FIXES = anatomy.make_correctives(rig, [body, penis, low])
joints_file = os.path.join(OUT, f'{SEX}.joints.json')
data = json.load(open(joints_file)); data['correctives'] = FIXES
json.dump(data, open(joints_file, 'w'), indent=1)
log('skeleton', len(rig.data.bones), 'bones,', len(JOINTS), 'joints,', len(FLESH), 'with flesh,', len(FIXES), 'correctives')

exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'finish.py')).read())
