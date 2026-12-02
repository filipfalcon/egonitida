# The second half of human.py, run in its namespace: hair, the close-up body, the source file; then export.py.
from contextlib import contextmanager

# ---------------------------------------------------------------- only what the engine reads goes out as extras
for o in bpy.data.objects:
    for k in [k for k in o.keys() if k.lower().startswith(('mpfb', 'mh', 'hum_', 'gen_'))]: del o[k]


def on_rig(o):
    o.parent = rig
    for m in list(o.modifiers):
        if m.type == 'ARMATURE': o.modifiers.remove(m)
    o.modifiers.new('Armature', 'ARMATURE').object = rig


def rename(o, name):
    o.name = name; o.data.name = name


# ---------------------------------------------------------------- hair as strands: each cut, and pubic hair in each style
HAIR, PUBIC = {}, {}
for cut, paths in PATHS.items():
    strands_, guides_, groom = hair.build(paths, seed=23, guide_counts=(200, 0))
    for o in (strands_, guides_): on_rig(o)
    rename(strands_, f'Strands-{cut}'); rename(guides_, f'Guides-{cut}'); rename(groom, f'Groom-{cut}')
    groom.parent = rig; groom.parent_type = 'BONE'; groom.parent_bone = 'head'
    groom.matrix_world = Matrix.Identity(4)
    groom.hide_render = groom.hide_viewport = cut != DEFAULT_CUT
    HAIR[cut] = (strands_, guides_)

PUBIC_STYLES = S['pubic']
PUBIC_POINTS, PUBIC_GUIDE_POINTS = 8, 4
PUBIC_SHADING = {**hair.SHADING, 'roughness': 0.45, 'radialRoughness': 0.5}


def pubic(style, up, top, foot, length, seed=5):
    """Short curled hairs rooted over the pubis, from the top of the genitals up, as wide as the style is there."""
    rng = np.random.default_rng(seed)
    me = body.data; me.calc_loop_triangles()
    P = np.array([tuple(v.co) for v in me.vertices]); Nv = np.array([tuple(v.normal) for v in me.vertices])
    pelvis_z = F['pelvis']['head'][2]
    crotch = P[(np.abs(P[:, 0]) < 0.01) & (P[:, 2] > 0.5 * pelvis_z) & (P[:, 2] < pelvis_z)][:, 2].min()
    z0 = crotch + (0.035 if WOMAN else 0.06)
    tris = np.array([t.vertices[:] for t in me.loop_triangles])
    mid = P[tris].mean(1)
    share = np.clip((mid[:, 2] - z0) / up, 0, 1)
    half = foot + (top - foot) * share
    on = (mid[:, 1] < F['pelvis']['head'][1]) & (mid[:, 2] > z0 - 0.004) & (mid[:, 2] < z0 + up) & (np.abs(mid[:, 0]) < half)
    tris = tris[on]
    area = np.linalg.norm(np.cross(P[tris[:, 1]] - P[tris[:, 0]], P[tris[:, 2]] - P[tris[:, 0]]), axis=1) / 2
    count = int(area.sum() * 1e4 * 110)                      # about 110 hairs a square centimetre
    pick = rng.choice(len(tris), size=count, p=area / area.sum())
    a, b = rng.random(count), rng.random(count); flip = a + b > 1; a[flip], b[flip] = 1 - a[flip], 1 - b[flip]
    T = tris[pick]
    root = P[T[:, 0]] + a[:, None] * (P[T[:, 1]] - P[T[:, 0]]) + b[:, None] * (P[T[:, 2]] - P[T[:, 0]])
    nrm = Nv[T[:, 0]] + a[:, None] * (Nv[T[:, 1]] - Nv[T[:, 0]]) + b[:, None] * (Nv[T[:, 2]] - Nv[T[:, 0]])
    nrm /= np.linalg.norm(nrm, axis=1, keepdims=True)
    lean = nrm * 0.55 + np.array([0, 0, -1.0]) * 0.45 + rng.normal(0, 0.25, (count, 3))
    lean /= np.linalg.norm(lean, axis=1, keepdims=True)
    side = np.cross(lean, nrm); side /= np.maximum(np.linalg.norm(side, axis=1, keepdims=True), 1e-9)
    other = np.cross(lean, side)
    long = length * rng.uniform(0.7, 1.0, count)
    turns, radius, phase = rng.uniform(0.8, 1.8, count), long * 0.12, rng.uniform(0, 2 * math.pi, count)
    paths = np.zeros((count, PUBIC_POINTS, 3))
    for k, t in enumerate(np.linspace(0, 1, PUBIC_POINTS)):
        angle = phase + t * turns * 2 * math.pi
        curl = (np.cos(angle) - np.cos(phase))[:, None] * side + (np.sin(angle) - np.sin(phase))[:, None] * other
        paths[:, k] = root + lean * (long * t)[:, None] + curl * (radius * t)[:, None] + nrm * 0.0003
    chosen = hair.farthest(root, max(40, count // 60), rng)
    G = np.array([hair.resample(paths[k], PUBIC_GUIDE_POINTS) for k in chosen])
    strands_, guides_, groom = hair.make(paths, np.array(['scalp'] * count), rng.random(count), G, np.array(['scalp'] * len(G)), rng,
                                         shading=PUBIC_SHADING, skin_from=body, widths=(90e-6, 50e-6))
    for o in (strands_, guides_): on_rig(o)
    rename(strands_, f'PubicStrands-{style}'); rename(guides_, f'PubicGuides-{style}'); rename(groom, f'PubicGroom-{style}')
    groom.parent = rig; groom.parent_type = 'BONE'; groom.parent_bone = 'pelvis'; groom.matrix_world = Matrix.Identity(4)
    groom.hide_render = groom.hide_viewport = style != S['pubic_style']
    return strands_, guides_


if not FAST:
    for style, values in PUBIC_STYLES.items(): PUBIC[style] = pubic(style, *values)


# ---------------------------------------------------------------- the body for close up: subdivided once, every key and weight with it
def subdivided(o, name):
    """`o` subdivided once, as a mesh of its own, with its shape keys, weights, fields and corrective shapes."""
    sub = o.modifiers.new('Subdivide', 'SUBSURF'); sub.levels = 1; sub.subdivision_type = 'CATMULL_CLARK'
    select(o); bpy.ops.object.modifier_move_to_index(modifier='Subdivide', index=0)
    blocks = o.data.shape_keys.key_blocks
    for k in blocks: k.value = 0.0

    def now():
        dg = bpy.context.evaluated_depsgraph_get(); dg.update()
        return o.evaluated_get(dg), dg

    ev, dg = now()
    me = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=True, depsgraph=dg)
    high = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(high); me.name = name
    for g in o.vertex_groups: high.vertex_groups.new(name=g.name)
    n = len(me.vertices)
    base = np.empty(n * 3); me.vertices.foreach_get('co', base)
    high.shape_key_add(name='Basis', from_mix=False)
    for k in blocks[1:]:
        k.value = 1.0
        ev, dg = now()
        co = np.empty(n * 3); ev.data.vertices.foreach_get('co', co)
        k.value = 0.0
        moved = (co - base).reshape(-1, 3); moved[np.linalg.norm(moved, axis=1) < 5e-5] = 0.0
        new = high.shape_key_add(name=k.name, from_mix=False); new.data.foreach_set('co', (base.reshape(-1, 3) + moved).ravel()); new.value = 0.0
    o.modifiers.remove(sub)
    if 'correctives' in o.data: me['correctives'] = [dict(c) for c in o.data['correctives']]
    for p in me.polygons: p.use_smooth = True
    on_rig(high)
    select(high)
    bpy.ops.object.vertex_group_limit_total(group_select_mode='BONE_DEFORM', limit=4)
    bpy.ops.object.vertex_group_normalize_all(group_select_mode='BONE_DEFORM', lock_active=False)
    return high


high = None
if not FAST:
    high = subdivided(body, 'BodyHigh')
    log('high', len(high.data.vertices), 'verts', len(high.data.polygons), 'faces')
    # A copy to sculpt on: the body as made, no keys, under a Multiresolution modifier; detail sculpted there is
    # baked to normal maps, and the keys stay on the body.
    select(body); bpy.ops.object.duplicate()
    sculpt = bpy.context.view_layer.objects.active
    sculpt.shape_key_clear(); rename(sculpt, 'BodySculpt')
    for m in list(sculpt.modifiers): sculpt.modifiers.remove(m)
    sculpt.modifiers.new('Multires', 'MULTIRES')
    sculpt.parent = None; sculpt.hide_render = True; sculpt.hide_set(True)
    low.hide_render = True; body.hide_render = True

keys_doc = {
    'shapeKeys': [{'name': n, 'from': SOURCE[n]} for n in D],
    'correctives': FIXES,
    'visemes': {name: {f'face-{k}': v for k, v in recipe.items()} for name, recipe in VISEMES.items()},
    'expressions': {name: {f'face-{k}': v for k, v in recipe.items()} for name, recipe in EXPRESSIONS.items()},
    'carried': {o.name: [k.name for k in o.data.shape_keys.key_blocks[1:]] for o in meshes if o.data.shape_keys},
    'regions': sorted(REGIONS), 'fields': sorted(FIELDS),
    'attachments': sorted(o.name for o in bpy.data.objects if o.name.startswith('attach-')),
    'touches': sorted(o.name for o in bpy.data.objects if o.name.startswith('touch-')),
    'hair': sorted(HAIR), 'pubic': sorted(PUBIC),
}
json.dump(keys_doc, open(os.path.join(OUT, f'{SEX}.keys.json'), 'w'), indent=1)

bpy.context.scene['human'] = json.dumps(S)   # what it was built from, for the renders and for building it again
bpy.ops.file.pack_all()   # the pictures go with the source, so it opens anywhere
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, f'{SEX}.blend'))
log('saved', f'{SEX}.blend', os.path.getsize(os.path.join(OUT, f'{SEX}.blend')) // 1024, 'KB')


exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'export.py')).read())
