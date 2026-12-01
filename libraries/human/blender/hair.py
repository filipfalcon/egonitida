"""Hair as strands, groomed over MakeHuman's hair shells along their pictures' strands: every path, spread across its
width into the hairs it stands for, as the engine's strand renderer and simulation read them.

- `HairStrands`: about 20,000 render strands of 16 points each, a mesh of loose edges (glTF `LINES`), skinned to her
  `head` and, down the ponytail, to `ponytail_01`…`_05`.
- `HairGuides`: 230 guide strands of 8 points (200 over her scalp, 30 down the ponytail), skinned the same way.
- Per point: `_width` (metres) and `_stiffness` (1 stiff, 0 limp); per strand, on each of its points, `_random`
  (0–1). Each strand's points run from its root to its tip in order, 16 to a render strand and 8 to a guide; her
  scalp's strands come first and the ponytail's after them, the mesh's `extras.strands` counting each; which three
  guides move a render strand is worked out from their roots, as `bind` does.
- `HairGroom`: the same render strands as a Blender hair-curves object with a Principled Hair BSDF, for Cycles
  reference renders; glTF does not carry it.
The groom is styled as it hangs under gravity, as the cards are.
"""
import math
import numpy as np

POINTS, GUIDE_POINTS = 16, 8
DENSITY = 1600              # strands a metre across a card: about 20,000 in all
WIDTH_ROOT, WIDTH_TIP = 100e-6, 45e-6   # thick dark hair, about 100 µm, thinning to its tip
SCALP_GUIDES, TAIL_GUIDES = 200, 30
# Chiang's model, as Blender's Principled Hair BSDF parametrises it by melanin: her dark brown
SHADING = {'model': 'chiang', 'melanin': 0.9, 'melaninRedness': 0.42, 'tint': [1.0, 1.0, 1.0], 'roughness': 0.32,
           'radialRoughness': 0.3, 'coat': 0.0, 'ior': 1.55, 'offset': 2.0, 'randomColor': 0.1, 'randomRoughness': 0.1}


def resample(points, n):
    """`points` along their own length, as `n` points evenly apart."""
    points = np.asarray(points, float)
    seg = np.linalg.norm(np.diff(points, axis=0), axis=1)
    arc = np.concatenate([[0], np.cumsum(seg)])
    if arc[-1] <= 0: return np.repeat(points[:1], n, axis=0)
    at = np.linspace(0, arc[-1], n)
    return np.stack([np.interp(at, arc, points[:, k]) for k in range(3)], axis=1)


def cut(points, keep):
    """The first `keep` of `points`' length."""
    points = np.asarray(points, float)
    seg = np.linalg.norm(np.diff(points, axis=0), axis=1)
    arc = np.concatenate([[0], np.cumsum(seg)])
    end = arc[-1] * keep
    k = int(np.searchsorted(arc, end))
    if k <= 1: return points[:2]
    t = (end - arc[k - 1]) / max(arc[k] - arc[k - 1], 1e-12)
    return np.vstack([points[:k], points[k - 1] + (points[k] - points[k - 1]) * t])


def strands(paths, rng):
    """Each card's path spread across its width into strands: positions (N, POINTS, 3), each strand's region, and its
    random number. A strand lies at its own place across the card, a little off it, and ends a little short of it."""
    out, regions = [], []
    for path in paths:
        P, Nrm = np.asarray(path['points'], float), np.asarray(path['normals'], float)
        if len(P) < 2: continue
        ahead = np.gradient(P, axis=0)
        side = np.cross(ahead, Nrm)
        side /= np.maximum(np.linalg.norm(side, axis=1, keepdims=True), 1e-9)
        t = np.linspace(0, 1, len(P))[:, None]
        width = path['width'] * (1 - (1 - path['taper']) * t)
        single = path['region'] in ('loose', 'baby')
        count = 1 if single else max(1, int(round(path['width'] * DENSITY)))
        for _ in range(count):
            u = 0.0 if single else rng.uniform(-0.5, 0.5)
            lift = rng.uniform(*path.get('lift', (0, 0.0006)))
            q = P + side * width * u + Nrm * lift
            q = cut(q, 1.0 if single else rng.uniform(0.85, 1.0))
            out.append(resample(q, POINTS)); regions.append(path['region'])
    # her scalp's strands first, the ponytail's after them, so a reader tells them apart by their counts
    order = sorted(range(len(out)), key=lambda i: regions[i] == 'tail')
    S = np.array([out[i] for i in order])
    return S, np.array([regions[i] for i in order]), rng.random(len(S))


def farthest(points, count, rng):
    """`count` of `points` spread as evenly as they can be: each next one the farthest from those already chosen."""
    chosen = [int(rng.integers(len(points)))]
    d = np.linalg.norm(points - points[chosen[0]], axis=1)
    for _ in range(min(count, len(points)) - 1):
        k = int(np.argmax(d)); chosen.append(k)
        d = np.minimum(d, np.linalg.norm(points - points[k], axis=1))
    return chosen


def guides(paths, rng, counts=(SCALP_GUIDES, TAIL_GUIDES)):
    """Guide strands: card paths spread over her scalp and down her ponytail, by their roots."""
    scalp = [p for p in paths if p['region'] == 'scalp' and len(p['points']) >= 2]
    tail = [p for p in paths if p['region'] == 'tail' and len(p['points']) >= 2]
    G, regions = [], []
    for group, count, region in ((scalp, counts[0], 'scalp'), (tail, counts[1], 'tail')):
        if not group: continue
        roots = np.array([np.asarray(p['points'], float)[0] for p in group])
        for k in farthest(roots, count, rng):
            G.append(resample(group[k]['points'], GUIDE_POINTS)); regions.append(region)
    return np.array(G), np.array(regions)


def bind(S, regions, G, guide_regions):
    """Each render strand's three nearest guides of its own kind (scalp or ponytail), by root, and their weights."""
    idx = np.zeros((len(S), 3), int); wts = np.zeros((len(S), 3))
    for kind in ('scalp', 'tail'):
        mine = np.flatnonzero((regions == 'tail') == (kind == 'tail'))
        theirs = np.flatnonzero(guide_regions == kind)
        if not len(mine) or not len(theirs): continue
        d = np.linalg.norm(S[mine, 0][:, None, :] - G[theirs, 0][None, :, :], axis=2)
        near = np.argsort(d, axis=1)[:, :3]
        dist = np.take_along_axis(d, near, axis=1)
        w = 1.0 / np.maximum(dist, 1e-4)
        idx[mine] = theirs[near]; wts[mine] = w / w.sum(1, keepdims=True)
    return idx, wts


def stiffness(n, region):
    """Stiff at the root, limp at the tip; the ponytail limper all along."""
    t = np.linspace(0, 1, n)
    root, tip = (0.6, 0.1) if region == 'tail' else (1.0, 0.2)
    return root + (tip - root) * t


def skin_like(obj, source):
    """`obj`'s vertices weighted as the nearest vertex of `source` is."""
    from mathutils import kdtree
    sv = source.data.vertices
    tree = kdtree.KDTree(len(sv))
    for v in sv: tree.insert(source.matrix_world @ v.co, v.index)
    tree.balance()
    names = {g.index: g.name for g in source.vertex_groups}
    groups = {}
    for v in obj.data.vertices:
        _, i, _ = tree.find(obj.matrix_world @ v.co)
        for g in sv[i].groups:
            if g.weight <= 0: continue
            vg = groups.get(names[g.group]) or groups.setdefault(names[g.group], obj.vertex_groups.new(name=names[g.group]))
            vg.add([v.index], g.weight, 'REPLACE')


def paths_from_shell(shell, count=1250, width=0.01, lift=(-0.003, 0.003), step=0.006, seed=7, top_boost=1.0, cover=6, fill_rounds=3):
    """Strand paths over a MakeHuman hair shell, following its texture's strands: they run along the texture's V,
    from the root at its top down to the tip. From each point scattered over the shell a strand is traced back up to
    its root and down to its tip, along the shell's surface, until it leaves it or its strands turn away."""
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree
    rng = np.random.default_rng(seed)
    me = shell.data; me.calc_loop_triangles()
    M = shell.matrix_world
    uv = me.uv_layers.active.data
    P = np.array([tuple(M @ v.co) for v in me.vertices])
    tris = [t for t in me.loop_triangles]
    flow = np.zeros((len(me.polygons), 3))
    tri_pts = np.array([[P[i] for i in t.vertices] for t in tris])
    tri_v = np.array([[uv[l].uv.y for l in t.loops] for t in tris])
    for k, t in enumerate(tris):   # V's gradient across each triangle; down it is down the strands
        a, b, c = tri_pts[k]; e1, e2 = b - a, c - a
        n = np.cross(e1, e2); nn = n @ n
        if nn < 1e-14: continue
        dv1, dv2 = tri_v[k, 1] - tri_v[k, 0], tri_v[k, 2] - tri_v[k, 0]
        grad = (dv1 * np.cross(n, e2) - dv2 * np.cross(n, e1)) / nn
        if grad @ grad > 0: flow[t.polygon_index] = -grad / np.linalg.norm(grad)
    tree = BVHTree.FromPolygons([tuple(p) for p in P], [tuple(p.vertices) for p in me.polygons])
    area = np.linalg.norm(np.cross(tri_pts[:, 1] - tri_pts[:, 0], tri_pts[:, 2] - tri_pts[:, 0]), axis=1)

    def walk(p, sign, limit=260):
        points, normals, prev, bridged = [], [], None, 0
        for _ in range(limit):
            near, nrm, face, d = tree.find_nearest(Vector(p))
            if near is None or (points and d > 0.004): break
            f = flow[face] * sign
            if prev is not None and f.any() and f @ prev < -0.3: break     # the strands here run the other way: a parting
            if not f.any() or (prev is not None and f @ prev < 0.3):
                # a seam between two pieces of the shell, or a layer lying across: carried on as it ran, down a strand
                # only, and for a few centimetres at most, so a strand does not end in the middle of the hair
                if prev is None or sign < 0 or bridged >= 8: break
                bridged += 1
                f = prev - np.array(nrm) * (prev @ np.array(nrm)); n_ = np.linalg.norm(f)
                if n_ < 1e-6: break
                f = f / n_
            else:
                bridged = 0
            points.append(np.array(near)); normals.append(np.array(nrm)); prev = f
            p = np.array(near) + f * step
        return points, normals

    def traced(start):
        # the strand through this very point: back up to its root, then down from here to its tip
        up, up_n = walk(start, -1.0)
        down, down_n = walk(start, 1.0)
        points, normals = up[::-1] + down[1:], up_n[::-1] + down_n[1:]
        if len(points) < 4: return None
        return {'points': points, 'normals': normals, 'width': width, 'taper': 0.5, 'region': 'scalp', 'lift': lift}

    def within(k):
        a, b = rng.random(2); a, b = (a, b) if a + b <= 1 else (1 - a, 1 - b)
        return tri_pts[k, 0] + a * (tri_pts[k, 1] - tri_pts[k, 0]) + b * (tri_pts[k, 2] - tri_pts[k, 0])

    paths = []
    # long hair spreads its strands thin over its crown: `top_boost` times as many start in its top 12 cm
    weight = area * np.where(tri_pts[:, :, 2].mean(1) > P[:, 2].max() - 0.12, top_boost, 1.0)
    for k in rng.choice(len(tris), size=count, p=weight / weight.sum()):
        path = traced(within(k))
        if path: paths.append(path)
    # Where the shell is still bare, more strands start, until every part of it has strands passing over it: a part
    # is thin if fewer strand points lie within a centimetre of its middle than seven tenths of what most parts have.
    from mathutils import kdtree
    mids = tri_pts.mean(1)
    for round_ in range(fill_rounds):
        pts = np.concatenate([np.asarray(p['points']) for p in paths])
        kd = kdtree.KDTree(len(pts))
        for i, q in enumerate(pts): kd.insert(q, i)
        kd.balance()
        over = np.array([len(kd.find_range(mids[k], 0.01)) for k in range(len(tris))])
        least = max(cover, 0.7 * np.median(over))          # as thin as seven tenths of what most of the hair has, or thinner
        bare = [k for k in range(len(tris)) if area[k] > 1e-7 and over[k] < least]
        if not bare: break
        # as many more as a fifth of what was asked for, at most, shared out among the thin parts by how large and how
        # thin each is, so the filling ends
        need = np.array([area[k] * (least - over[k]) for k in bare])
        added = 0
        for k in rng.choice(bare, size=max(1, count // 5), p=need / need.sum()):
            path = traced(within(k))
            if path: paths.append(path); added += 1
        print('GROOM round', round_, 'median', float(np.median(over)), 'least', int(over.min()), ':', len(bare), 'thin parts,', added, 'strand paths added', flush=True)
    return paths


def lines_mesh(name, S, per_point, skin_from=None):
    """A mesh of loose edges, one polyline a strand, with float attributes per point."""
    import bpy
    n, k = S.shape[:2]
    verts = S.reshape(-1, 3)
    edges = [(i * k + j, i * k + j + 1) for i in range(n) for j in range(k - 1)]
    me = bpy.data.meshes.new(name); me.from_pydata([tuple(v) for v in verts], edges, [])
    for attr, values in per_point.items():
        values = np.asarray(values, np.float32)
        if values.ndim == 1:
            a = me.attributes.new(attr, 'FLOAT', 'POINT'); a.data.foreach_set('value', values)
        else:
            a = me.attributes.new(attr, 'FLOAT_VECTOR', 'POINT'); a.data.foreach_set('vector', values.ravel())
    o = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(o)
    if skin_from is not None: skin_like(o, skin_from)
    else: o.vertex_groups.new(name='head').add(list(range(len(verts))), 1.0, 'REPLACE')
    return o


def build(paths, seed=23, shading=None, skin_from=None, guide_counts=(SCALP_GUIDES, TAIL_GUIDES), colour=(0.09, 0.055, 0.035)):
    """The strands, the guides, and the groom for Cycles, from card paths; returns the two meshes to put on the rig."""
    rng = np.random.default_rng(seed)
    S, regions, rand = strands(paths, rng)
    G, guide_regions = guides(paths, rng, guide_counts)
    return make(S, regions, rand, G, guide_regions, rng, shading, skin_from, colour)


def make(S, regions, rand, G, guide_regions, rng, shading=None, skin_from=None, colour=(0.09, 0.055, 0.035),
         widths=(WIDTH_ROOT, WIDTH_TIP), groom=True):
    """Strands `S` (N, points, 3) and guides `G` as the engine reads them, and, with `groom`, as hair curves for Cycles."""
    import bpy
    shading = shading or SHADING
    n, k = S.shape[:2]
    along = np.tile(np.linspace(0, 1, k), n)
    width = widths[0] + (widths[1] - widths[0]) * along
    stiff = np.concatenate([stiffness(k, r) for r in regions])
    strands_ = lines_mesh('HairStrands', S, {'_width': width, '_stiffness': stiff, '_random': np.repeat(rand, k)}, skin_from)
    m_g = len(G); kg = G.shape[1]
    along_g = np.tile(np.linspace(0, 1, kg), m_g)
    guides_ = lines_mesh('HairGuides', G, {
        '_width': widths[0] + (widths[1] - widths[0]) * along_g,
        '_stiffness': np.concatenate([stiffness(kg, r) for r in guide_regions]),
        '_random': np.repeat(rng.random(m_g), kg)}, skin_from)
    # one material for both, its look as data: the engine shades strands by Chiang's model with these values
    mat = bpy.data.materials.new('HairStrands')
    mat.diffuse_color = (*colour, 1.0)
    mat['hair'] = shading
    for o in (strands_, guides_): o.data.materials.append(mat)
    strands_.data['strands'] = {'points': k, 'scalp': int((regions != 'tail').sum()), 'ponytail': int((regions == 'tail').sum())}
    guides_.data['strands'] = {'points': kg, 'scalp': int((guide_regions != 'tail').sum()), 'ponytail': int((guide_regions == 'tail').sum())}
    print('STRANDS', n, 'render strands of', k, 'points;', m_g, 'guides of', kg)
    if not groom: return strands_, guides_, None
    # the groom for Cycles: the same strands as hair curves, shaded by the Principled Hair BSDF
    curves = bpy.data.hair_curves.new('HairGroom')
    curves.add_curves([k] * n)
    curves.position_data.foreach_set('vector', S.reshape(-1).astype(np.float32))
    radius = curves.attributes.get('radius') or curves.attributes.new('radius', 'FLOAT', 'POINT')
    radius.data.foreach_set('value', (width / 2).astype(np.float32))
    groom_ = bpy.data.objects.new('HairGroom', curves); bpy.context.scene.collection.objects.link(groom_)
    gm = bpy.data.materials.new('HairGroom'); gm.use_nodes = True
    nt = gm.node_tree; nt.nodes.clear()
    bsdf = nt.nodes.new('ShaderNodeBsdfHairPrincipled'); bsdf.parametrization = 'MELANIN'
    for key, socket in (('melanin', 'Melanin'), ('melaninRedness', 'Melanin Redness'), ('roughness', 'Roughness'),
                        ('radialRoughness', 'Radial Roughness'), ('coat', 'Coat'), ('ior', 'IOR'),
                        ('randomColor', 'Random Color'), ('randomRoughness', 'Random Roughness')):
        if socket in bsdf.inputs: bsdf.inputs[socket].default_value = shading[key]
    if 'Offset' in bsdf.inputs: bsdf.inputs['Offset'].default_value = math.radians(shading['offset'])
    if 'Tint' in bsdf.inputs: bsdf.inputs['Tint'].default_value = (*shading['tint'], 1.0)
    out = nt.nodes.new('ShaderNodeOutputMaterial'); nt.links.new(bsdf.outputs[0], out.inputs['Surface'])
    curves.materials.append(gm)
    return strands_, guides_, groom_
