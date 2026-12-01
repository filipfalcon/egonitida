"""The human's exports, made from its source.

blender --background <out dir>/<sex>.blend --python blender/export.py -- <out dir>

`human.py` runs it at the end of a build; run alone, it exports a source again without building it, in seconds.
Writes, beside `<sex>.sizes.json`:

- `<sex>.glb`, `<sex>-lod1.glb`, `<sex>-lod2.glb`: the figure close up (the body subdivided once), as made, and far
  off (MakeHuman's low proxy and the eyes), with every part and node, and no hair;
- `<sex>-hair-<cut>.glb` for each cut, with `-lod1` and `-lod2` keeping a quarter and a sixteenth of its strands;
- `<sex>-pubic-<style>.glb` for each style.

Hair is a file of its own, on the same skeleton, so a cut is swapped, and grown or groomed again, without the body.
"""
import bpy, os, sys, json
import numpy as np
from contextlib import contextmanager

SEX = os.path.splitext(os.path.basename(bpy.data.filepath))[0]
if 'OUT' not in globals():
    OUT = os.path.abspath(sys.argv[sys.argv.index('--') + 1])
os.makedirs(OUT, exist_ok=True)


def say(*a): print('EXPORT', *a, flush=True)


def obj(name): return bpy.data.objects.get(name)


def choose(o):
    bpy.ops.object.select_all(action='DESELECT'); o.hide_set(False); o.select_set(True)
    bpy.context.view_layer.objects.active = o


def call(o, name):
    o.name = name; o.data.name = name


rig, body, high, low, eyes = obj('Skeleton'), obj('Body'), obj('BodyHigh'), obj('BodyLow'), obj('Eyes')
PARTS = [obj(n) for n in ('Penis', 'Eyes', 'Cornea', 'Brows', 'Lashes', 'Teeth', 'Tongue') if obj(n)]
HAIR = {o.name[len('Strands-'):]: (o, obj('Guides-' + o.name[len('Strands-'):])) for o in bpy.data.objects if o.name.startswith('Strands-')}
PUBIC = {o.name[len('PubicStrands-'):]: (o, obj('PubicGuides-' + o.name[len('PubicStrands-'):])) for o in bpy.data.objects if o.name.startswith('PubicStrands-')}


# ---------------------------------------------------------------- materials a glTF carries: the color picture on a plain surface
def plain(material):
    """`material` as glTF can carry it: its color picture, if it has one, on a Principled surface."""
    if material.get('hair') is not None or material.name == 'Cornea': return material

    def pictures(tree):
        for n in tree.nodes:
            if n.type == 'TEX_IMAGE' and n.image: yield n.image
            if n.type == 'GROUP' and n.node_tree: yield from pictures(n.node_tree)
    images = list(pictures(material.node_tree)) if material.node_tree else []
    color = next((i for i in images if 'diffuse' in i.name.lower()), None) or next((i for i in images if not i.name.startswith('mpfb_')), None) or (images[0] if images else None)
    m = bpy.data.materials.new(material.name + '.gltf')
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']; b.inputs['Roughness'].default_value = 0.5
    if color is not None:
        t = m.node_tree.nodes.new('ShaderNodeTexImage'); t.image = color
        m.node_tree.links.new(t.outputs['Color'], b.inputs['Base Color'])
        if any(k in material.name.lower() for k in ('brow', 'lash')):
            m.node_tree.links.new(t.outputs['Alpha'], b.inputs['Alpha']); m.surface_render_method = 'BLENDED'
    return m


swapped = {}
for o in [o for o in (body, high, low) if o] + PARTS:
    for slot in o.material_slots:
        if slot.material is None: continue
        if slot.material.name not in swapped: swapped[slot.material.name] = plain(slot.material)
        slot.material = swapped[slot.material.name]
for old, m in swapped.items():
    if m.name.endswith('.gltf'):
        bpy.data.materials[old].name = old + '.cycles'; m.name = old


@contextmanager
def named(pairs):
    """Each object of `pairs` named so, with its mesh, while something is exported, and then as it was."""
    kept = [(o, o.name) for o, _ in pairs]
    for o, _ in pairs: call(o, o.name + '.kept')
    for o, name in pairs: call(o, name)
    try: yield
    finally:
        for o, name in kept: call(o, name + '.back')
        for o, name in kept: call(o, name)


def thinned(o, every):
    """The strands `o` with one strand in `every` kept, as an object of its own."""
    count = o.data['strands'].to_dict(); points = count['points']
    total = count['scalp'] + count['ponytail']
    kept = range(0, total, every)
    keep = np.zeros(len(o.data.vertices), bool)
    for strand in kept: keep[strand * points:(strand + 1) * points] = True
    choose(o); bpy.ops.object.duplicate(); thin = bpy.context.view_layer.objects.active
    import bmesh
    bm = bmesh.new(); bm.from_mesh(thin.data); bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not keep[v.index]], context='VERTS')
    bm.to_mesh(thin.data); bm.free()
    thin.data['strands'] = {'points': points, 'scalp': sum(1 for k in kept if k < count['scalp']), 'ponytail': sum(1 for k in kept if k >= count['scalp'])}
    return thin


def export(name, objects, empties=True):
    bpy.ops.object.select_all(action='DESELECT')
    for o in [rig] + list(objects) + ([o for o in bpy.data.objects if o.type == 'EMPTY'] if empties else []):
        o.hide_set(False); o.select_set(True)
    path = os.path.join(OUT, name)
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=True, export_skins=True, use_selection=True,
                              export_animations=False, export_morph=True, export_morph_normal=True, export_morph_tangent=False,
                              export_try_sparse_sk=True, export_try_omit_sparse_sk=True, export_all_influences=False,
                              export_apply=False, export_image_format='AUTO', export_extras=True, use_mesh_edges=True,
                              export_attributes=True)
    tris = sum(len(p.vertices) - 2 for o in objects if o.type == 'MESH' for p in o.data.polygons)
    strands = sum(o.data['strands']['scalp'] + o.data['strands']['ponytail'] for o in objects if o.name == 'HairStrands')
    say(name, os.path.getsize(path) // 1024, 'KB,', tris, 'triangles,', strands, 'strands')
    return {'file': name, 'bytes': os.path.getsize(path), 'triangles': tris, 'strands': strands}


SIZES = []
if high:
    with named([(body, 'BodyBase'), (high, 'Body')]):
        SIZES.append(export(f'{SEX}.glb', [high] + PARTS))
    SIZES.append(export(f'{SEX}-lod1.glb', [body] + PARTS))
else:   # a build without its close-up body: the body as made, close up
    SIZES.append(export(f'{SEX}.glb', [body] + PARTS))
if low:
    with named([(body, 'BodyBase'), (low, 'Body')]):
        SIZES.append(export(f'{SEX}-lod2.glb', [low, eyes]))
for cut, (strands, guides) in HAIR.items():
    with named([(strands, 'HairStrands'), (guides, 'HairGuides')]):
        SIZES.append(export(f'{SEX}-hair-{cut}.glb', [strands, guides], empties=False))
    for level, every in (('lod1', 4), ('lod2', 16)):
        thin = thinned(strands, every)
        with named([(thin, 'HairStrands'), (guides, 'HairGuides')]):
            SIZES.append(export(f'{SEX}-hair-{cut}-{level}.glb', [thin, guides], empties=False))
        bpy.data.objects.remove(thin)
for style, (strands, guides) in PUBIC.items():
    with named([(strands, 'HairStrands'), (guides, 'HairGuides')]):
        SIZES.append(export(f'{SEX}-pubic-{style}.glb', [strands, guides], empties=False))
json.dump({'files': SIZES}, open(os.path.join(OUT, f'{SEX}.sizes.json'), 'w'), indent=1)
say('done')
