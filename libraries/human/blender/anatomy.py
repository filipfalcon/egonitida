"""The human's skeleton made anatomical: every joint where it is in a body, turning about its anatomical axes, with the
ranges a healthy adult's joints have, written as data the engine reads (`extras.joint` on each bone, and `joints.json`).

MakeHuman's `game_engine_with_breast` rig is kept, every bone name and chain, and refined:

- joints moved to where the body's own landmarks put them: the knee back onto the femoral condyles' axis, the spine
  forward from under the skin of her back onto her vertebral bodies, each segment's joint at the middle of the
  vertebral levels it stands for, the clavicle out to the sternoclavicular joint at her sternum;
- bones added: a fourth trunk segment and a second neck segment, the shoulder blades, twist bones in upper arms,
  forearms, thighs and shins, the subtalar joint, the jaw, and the eyes; the breasts' bones hung from the chest;
- each joint bone rolled so its main axis is the bone's X axis, and its motions, ranges, the limits other joints
  change (two-joint muscles), and the motions that follow other joints (rhythms, twist bones) given in its frame.

`plan(...)` is plain arithmetic on the mesh as made, before masks and clothes, so it can be checked outside Blender.
The `build_*`, `weigh`, and `annotate` functions apply a plan to the rig and the meshes in Blender.
"""
import math
import numpy as np

SIDES = (('l', 1.0), ('r', -1.0))
UP, BACK, FORWARD = np.array([0.0, 0, 1]), np.array([0.0, 1, 0]), np.array([0.0, -1, 0])


def unit(v):
    v = np.asarray(v, float)
    return v / np.linalg.norm(v)


def smooth(t):
    t = np.clip(t, 0.0, 1.0)
    return t * t * (3 - 2 * t)


def mirror(p):
    """A point or a direction on her right, from one on her left."""
    return np.array([-p[0], p[1], p[2]])


def rotate(v, axis, degrees):
    """`v` turned about `axis` by `degrees`, right-handed."""
    a = unit(axis); t = math.radians(degrees)
    return v * math.cos(t) + np.cross(a, v) * math.sin(t) + a * (a @ v) * (1 - math.cos(t))


# ---------------------------------------------------------------- the body as made
class Body:
    """Her mesh as made: positions `P`, faces `F` (vertex indices into `P`), and MakeHuman's joint centres `J`."""

    def __init__(self, P, F, J):
        self.P, self.F, self.J = np.asarray(P, float), F, {k: np.asarray(v, float) for k, v in J.items()}

    def section(self, normal, at):
        """Her outline in the plane normal·p = at, as segments: where each face the plane crosses is entered and left."""
        d = self.P @ np.asarray(normal, float) - at
        segs = []
        for f in self.F:
            pts = []
            for a, b in zip(f, f[1:] + f[:1]):
                if d[a] * d[b] < 0:
                    t = d[a] / (d[a] - d[b])
                    pts.append(self.P[a] + (self.P[b] - self.P[a]) * t)
            if len(pts) == 2: segs.append(pts)
        return np.array(segs) if segs else np.zeros((0, 2, 3))

    def j(self, name):
        return self.J[name].copy()


def crossing(segs, axis, value):
    """Where the outline `segs` crosses the line (or plane) where coordinate `axis` is `value`."""
    a, b = segs[:, 0], segs[:, 1]
    da, db = a[:, axis] - value, b[:, axis] - value
    hit = (da * db <= 0) & (da != db)
    t = (da[hit] / (da[hit] - db[hit]))[:, None]
    return a[hit] + (b[hit] - a[hit]) * t


# ---------------------------------------------------------------- the spine
# White and Panjabi's representative ranges per motion segment, in degrees: flexion and extension together, lateral
# bending to one side, axial rotation to one side. Each region is scaled to a healthy adult's active ranges.
LEVELS = [   # from the skull down
    ('C0/C1', 25, 5, 5), ('C1/C2', 20, 5, 40), ('C2/C3', 10, 10, 3), ('C3/C4', 15, 11, 7), ('C4/C5', 20, 11, 7),
    ('C5/C6', 20, 8, 7), ('C6/C7', 17, 7, 6), ('C7/T1', 9, 4, 2),
    ('T1/T2', 4, 6, 9), ('T2/T3', 4, 6, 8), ('T3/T4', 4, 6, 8), ('T4/T5', 4, 6, 8), ('T5/T6', 4, 6, 8), ('T6/T7', 5, 6, 8),
    ('T7/T8', 6, 6, 8), ('T8/T9', 6, 6, 7), ('T9/T10', 6, 6, 4), ('T10/T11', 9, 7, 2), ('T11/T12', 12, 9, 2),
    ('T12/L1', 12, 8, 2),
    ('L1/L2', 12, 6, 2), ('L2/L3', 14, 6, 2), ('L3/L4', 15, 8, 2), ('L4/L5', 16, 6, 2), ('L5/S1', 17, 3, 1),
]
REGIONS = {   # active ranges of each region: flexion, extension, lateral bending, axial rotation
    'C': (50, 70, 45, 75), 'T': (35, 25, 25, 35), 'L': (50, 20, 20, 5),
}
# Where each disc lies along her column from the lumbosacral disc (0) to the atlanto-occipital joint (100): the
# vertebrae's heights with their discs, in proportion (lumbar 30, thoracic 48, cervical 22).
HEIGHTS = {'L5': 6, 'L4': 6, 'L3': 6, 'L2': 6, 'L1': 6, 'T12': 4.6, 'T11': 4.5, 'T10': 4.4, 'T9': 4.3, 'T8': 4.1,
           'T7': 4.0, 'T6': 3.9, 'T5': 3.8, 'T4': 3.7, 'T3': 3.6, 'T2': 3.5, 'T1': 3.4,
           'C7': 3.4, 'C6': 3.2, 'C5': 3.2, 'C4': 3.2, 'C3': 3.2, 'C2': 4.0, 'C1': 2.0}
SEGMENTS = {   # each trunk bone's joint stands for these levels, and stands at their middle
    'spine_01': ['L3/L4', 'L4/L5', 'L5/S1'],
    'spine_02': ['T11/T12', 'T12/L1', 'L1/L2', 'L2/L3'],
    'spine_03': ['T5/T6', 'T6/T7', 'T7/T8', 'T8/T9', 'T9/T10', 'T10/T11'],
    'spine_04': ['T1/T2', 'T2/T3', 'T3/T4', 'T4/T5'],
    'neck_01': ['C3/C4', 'C4/C5', 'C5/C6', 'C6/C7', 'C7/T1'],
    'neck_02': ['C1/C2', 'C2/C3'],
    'head': ['C0/C1'],
}
TRUNK = ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'spine_04', 'neck_01', 'neck_02', 'head']


def disc_positions():
    """Each level's place along the column, 0 at the lumbosacral disc, 100 at the atlanto-occipital joint."""
    order = ['L5', 'L4', 'L3', 'L2', 'L1', 'T12', 'T11', 'T10', 'T9', 'T8', 'T7', 'T6', 'T5', 'T4', 'T3', 'T2', 'T1',
             'C7', 'C6', 'C5', 'C4', 'C3', 'C2', 'C1']
    total = sum(HEIGHTS.values())
    at, s = {'L5/S1': 0.0}, 0.0
    below = 'S1'
    for v in order:
        s += HEIGHTS[v] / total * 100
        upper = order[order.index(v) + 1] if v != 'C1' else 'C0'
        at[f'{upper}/{v}'] = s
    return at


def spine_ranges():
    """Each trunk bone's ranges: the sums of its levels', each region scaled to its active totals."""
    raw = {region: [0.0, 0.0, 0.0] for region in REGIONS}
    region_of = lambda name: name[0]   # a level belongs to the region of the vertebra above it
    for name, fe, lat, rot in LEVELS:
        r = raw[region_of(name)]
        r[0] += fe; r[1] += lat; r[2] += rot
    out = {}
    for bone, levels in SEGMENTS.items():
        flex = ext = lat = rot = 0.0
        for name, fe, la, ro in LEVELS:
            if name not in levels: continue
            reg = region_of(name)
            f, e, l, t = REGIONS[reg]
            share = fe / raw[reg][0]
            flex += f * share; ext += e * share
            lat += l * la / raw[reg][1]; rot += t * ro / raw[reg][2]
        out[bone] = {'flex': [-round(ext, 1), round(flex, 1)], 'bend': [-round(lat, 1), round(lat, 1)],
                     'turn': [-round(rot, 1), round(rot, 1)]}
    return out


def profile(body, x=0.0007):
    """Her midline: for each height, the front and the back of her outline in the plane just beside the midline."""
    S = body.section((1, 0, 0), x)
    def at(z, band=None):
        near = crossing(S, 2, z)
        if len(near) == 0: return None
        return near[:, 1].min(), near[:, 1].max()
    return at


def spine_curve(body, hip_z, H, column=None):
    """Her column as a curve from the lumbosacral disc to the atlanto-occipital joint, through the middle of her
    vertebral bodies: lumbar ones 40 % of her depth in from her back, thoracic ones 30 %, the neck by its lordosis.
    Given `column`, heights and how deep under her back's skin the anatomy puts her vertebral bodies there, the
    lumbar and thoracic ones lie that deep instead."""
    at = profile(body)
    ao = atlanto_occipital(body)
    l5s1_z = hip_z + 0.095    # the sacral promontory, about 9.5 cm above the hip joints' line
    c7t1_z = 0.8455 * H       # the cervicothoracic disc, a centimetre under the vertebra prominens (0.853 H)
    pts = []
    for z in np.arange(l5s1_z, c7t1_z + 1e-6, 0.01):
        front, back = at(z)
        t = smooth((z - (l5s1_z + 0.12)) / 0.1)   # lumbar to thoracic between L2 and T11
        f = 0.40 * (1 - t) + 0.30 * t
        deep = f * (back - front) if column is None else np.interp(z, *column)
        pts.append(np.array([0.0, back - deep, z]))
    front, back = at(c7t1_z)
    c7t1 = np.array([0.0, back - (0.38 * (back - front) if column is None else np.interp(c7t1_z, *column)), c7t1_z])
    pts[-1] = c7t1
    # the neck: the lordosis from C7/T1 to the atlas, its vertebral bodies about 4.8 cm in from the back of her neck
    mid_z = c7t1_z + 0.45 * (ao[2] - c7t1_z)
    _, back_mid = at(mid_z)
    mid = np.array([0.0, back_mid - 0.048, mid_z])
    for t in np.linspace(0, 1, 12)[1:]:   # a quadratic Bézier through the middle point
        c = 2 * mid - 0.5 * (c7t1 + ao)
        pts.append((1 - t) ** 2 * c7t1 + 2 * (1 - t) * t * c + t ** 2 * ao)
    pts = np.array(pts)
    seg = np.linalg.norm(np.diff(pts, axis=0), axis=1)
    arc = np.concatenate([[0], np.cumsum(seg)])
    i_c7 = int(np.argmin(np.abs(pts[:, 2] - c7t1_z) + 10 * (np.arange(len(pts)) > len(pts) - 12)))
    return pts, arc, i_c7


def along(pts, arc, s):
    """The point at arc length `s` along the polyline."""
    k = int(np.clip(np.searchsorted(arc, s) - 1, 0, len(arc) - 2))
    t = (s - arc[k]) / max(arc[k + 1] - arc[k], 1e-9)
    return pts[k] + (pts[k + 1] - pts[k]) * np.clip(t, 0, 1)


def spine_joints(body, hip_z, H, column=None):
    """Where each trunk bone's joint stands: at the middle of the levels it stands for, by the column's proportions,
    the lumbar and thoracic ones from the lumbosacral disc to C7/T1, the neck's from C7/T1 to the atlas."""
    pts, arc, i_c7 = spine_curve(body, hip_z, H, column)
    discs = disc_positions()
    c7 = discs['C7/T1']
    out = {}
    for bone, levels in SEGMENTS.items():
        s = np.mean([discs[l] for l in levels])
        if s <= c7:
            out[bone] = along(pts, arc, arc[i_c7] * s / c7)
        else:
            out[bone] = along(pts, arc, arc[i_c7] + (arc[-1] - arc[i_c7]) * (s - c7) / (100 - c7))
    return out, pts


def atlanto_occipital(body):
    """The skull on the atlas: 2.2 cm under the middle of her ears, in line with them."""
    ear = ears(body)
    return np.array([0.0, (ear[0][1] + ear[1][1]) / 2, (ear[0][2] + ear[1][2]) / 2 - 0.022])


def ears(body):
    """The middle of each ear: the head's outermost points about the height of MakeHuman's head joint."""
    h = body.j('joint-head')
    P = body.P
    out = []
    for s in (1.0, -1.0):
        near = P[(np.abs(P[:, 2] - (h[2] + 0.02)) < 0.05) & (np.abs(P[:, 1] - h[1]) < 0.05) & (s * P[:, 0] > 0.03)]
        far = s * near[:, 0]
        out.append(near[far > far.max() - 0.012].mean(0))
    return out


# ---------------------------------------------------------------- the limbs
def knee(body, s):
    """The knee's flexion axis: through the femoral condyles' centres, 63 % of her knee's depth back from its front
    (patella 2.5 cm, condyles 5.7 cm, the posterior condyles' centre 2.1 cm in front of their back), half a
    centimetre above MakeHuman's centre, midway across her knee."""
    k = body.j(f'joint-{"l" if s > 0 else "r"}-knee')
    sag = crossing(body.section((1, 0, 0), k[0]), 2, k[2])
    sag = sag[np.abs(sag[:, 1] - k[1]) < 0.09]
    fro = crossing(body.section((0, 1, 0), k[1]), 2, k[2])
    fro = fro[np.abs(fro[:, 0] - k[0]) < 0.08]
    front, back = sag[:, 1].min(), sag[:, 1].max()
    return np.array([(fro[:, 0].min() + fro[:, 0].max()) / 2, front + 0.63 * (back - front), k[2] + 0.005])


def ankle(body, s):
    """The talocrural joint: MakeHuman's height and depth, midway between her malleoli."""
    a = body.j(f'joint-{"l" if s > 0 else "r"}-ankle')
    fro = crossing(body.section((0, 1, 0), a[1]), 2, a[2])
    fro = fro[np.abs(fro[:, 0] - a[0]) < 0.06]
    return np.array([(fro[:, 0].min() + fro[:, 0].max()) / 2, a[1], a[2]])


def sternal_notch(body):
    """The jugular notch: the deepest point of the front of her midline between her neck and her chest."""
    at = profile(body)
    best = None
    low = body.P[:, 2].min(); H = body.P[:, 2].max() - low
    for z in np.arange(low + 0.77 * H, low + 0.87 * H, 0.002):
        r = at(z)
        if r is None: continue
        if best is None or r[0] > best[1]: best = (z, r[0])
    return np.array([0.0, best[1], best[0]])


def shoulder_top(body, x, y):
    """The top of her shoulder over (x, y)."""
    near = crossing(body.section((0, 1, 0), y), 0, x)
    return near[:, 2].max()


# ---------------------------------------------------------------- the plan
def plan(body, mass=58.0, sex='female', column=None, inward=0.0):
    """Every joint's place and frame, and its data, from her mesh as made. Left side first; the right mirrors it.
    `column` is how deep the anatomy puts her vertebral bodies (`spine_curve`), and `inward` how far, in metres, it
    puts her hip joints nearer the midline than MakeHuman's."""
    J = body.J
    H = body.P[:, 2].max() - body.P[:, 2].min()
    j = lambda n: body.j(n)
    hip = j('joint-l-upper-leg')
    spine, curve = spine_joints(body, hip[2], H, column)
    notch = sternal_notch(body)
    ear_l, ear_r = ears(body)
    ear = (ear_l + mirror(ear_r)) / 2
    ao = spine['head']
    heads, tails, parents = {}, {}, {}

    def put(name, head, tail, parent):
        heads[name], tails[name], parents[name] = np.asarray(head, float), np.asarray(tail, float), parent

    # trunk
    put('pelvis', j('joint-pelvis'), spine['spine_01'], 'Root')
    chain = ['spine_01', 'spine_02', 'spine_03', 'spine_04', 'neck_01', 'neck_02', 'head']
    for a, b in zip(chain, chain[1:]):
        put(a, spine[a], spine[b], 'pelvis' if a == 'spine_01' else chain[chain.index(a) - 1])
    put('head', ao, ao + np.array([0, 0.008, 0.13]), 'neck_02')
    # face
    tmj = np.array([0.0, ear[1] - 0.012, ear[2] - 0.004])
    put('jaw', tmj, j('joint-jaw'), 'head')
    landmarks = {'notch': notch, 'ear_l': ear_l, 'ear_r': ear_r, 'curve': curve, 'H': H,
                 'stomion': stomion(body, ear)[0]}

    for side, s in SIDES:
        S = (lambda p: np.asarray(p, float)) if s > 0 else mirror
        L = lambda n: j(f'joint-l-{n}')
        # leg
        hp = L('upper-leg') - np.array([np.sign(L('upper-leg')[0]) * inward, 0, 0])
        kn = knee(body, 1.0)
        an = ankle(body, 1.0)
        ball_ = L('foot-1').copy(); ball_[2] = max(ball_[2], 0.015)    # the metatarsal heads' centres, 1.5 cm up
        toe = L('foot-2')
        fwd = unit([toe[0] - an[0], toe[1] - an[1], 0])
        sub = an + np.array([0, -0.005, -0.02])                       # under the talus, on Henke's axis
        put(f'thigh_{side}', S(hp), S(kn), 'pelvis')
        put(f'thigh_twist_01_{side}', S(hp), S(hp + (kn - hp) * 0.45), f'thigh_{side}')
        put(f'calf_{side}', S(kn), S(an), f'thigh_{side}')
        put(f'calf_twist_01_{side}', S(kn), S(kn + (an - kn) * 0.4), f'calf_{side}')
        put(f'foot_{side}', S(an), S(sub), f'calf_{side}')
        put(f'subtalar_{side}', S(sub), S(ball_), f'foot_{side}')
        put(f'ball_{side}', S(ball_), S(toe), f'subtalar_{side}')
        # shoulder and arm
        gh = L('shoulder'); el = L('elbow'); wr0 = L('hand')
        fore = unit(wr0 - el)
        wr = wr0 + fore * 0.008                                        # the wrist's centre, in the capitate's head
        sc = np.array([0.021, notch[1] + 0.015, notch[2] - 0.008])     # sternoclavicular joint, under the skin
        ac_y = gh[1] + 0.012
        ac = np.array([gh[0] - 0.012, ac_y, shoulder_top(body, gh[0] - 0.012, ac_y) - 0.012])   # acromioclavicular
        put(f'clavicle_{side}', S(sc), S(ac), 'spine_04')
        put(f'scapula_{side}', S(ac), S(gh), f'clavicle_{side}')
        put(f'upperarm_{side}', S(gh), S(el), f'scapula_{side}')
        put(f'upperarm_twist_01_{side}', S(gh), S(gh + (el - gh) * 0.45), f'upperarm_{side}')
        put(f'lowerarm_{side}', S(el), S(wr), f'upperarm_{side}')
        put(f'lowerarm_twist_01_{side}', S(el + (wr - el) / 3), S(el + (wr - el) * 0.55), f'lowerarm_{side}')
        put(f'lowerarm_twist_02_{side}', S(el + (wr - el) * 2 / 3), S(el + (wr - el) * 0.88), f'lowerarm_{side}')
        mid1 = L('finger-3-1')
        put(f'hand_{side}', S(wr), S(mid1), f'lowerarm_{side}')
        landmarks[f'sc_{side}'], landmarks[f'ac_{side}'] = S(sc), S(ac)
        landmarks[f'fwd_{side}'] = S(fwd)
    return {'heads': heads, 'tails': tails, 'parents': parents, 'landmarks': landmarks, 'H': H, 'mass': mass, 'sex': sex,
            'spine_ranges': spine_ranges()}


def stomion(body, ear):
    """Where her lips meet, on her midline: the deepest point of her front between her upper and lower lip."""
    at = profile(body)
    zs = np.arange(ear[2] - 0.075, ear[2] - 0.005, 0.001)
    front = np.array([at(z)[0] if at(z) is not None else np.nan for z in zs])
    nose = np.nanargmin(front)                      # the tip of her nose stands furthest forward
    below = front[:nose]
    # walking down from her nose: the upper lip stands forward, then the slit, then the lower lip
    k = len(below) - 1
    while k > 1 and below[k - 1] >= below[k]: k -= 1          # down to below her nose
    while k > 1 and below[k - 1] <= below[k]: k -= 1          # down her upper lip, forward
    upper = k
    while k > 1 and below[k - 1] >= below[k]: k -= 1          # into the slit, back
    return np.array([0.0, below[k], zs[k]]), zs[upper]


# ---------------------------------------------------------------- joint data
FEMALE_MASS = {   # de Leva (1996), female segment masses as fractions of her body's
    'head': 0.050, 'neck_02': 0.006, 'neck_01': 0.0108, 'spine_04': 0.070, 'spine_03': 0.0845, 'spine_02': 0.073,
    'spine_01': 0.0735, 'pelvis': 0.1247, 'upperarm': 0.0255, 'lowerarm': 0.0138, 'hand': 0.0056, 'thigh': 0.1478,
    'calf': 0.0481, 'foot': 0.0025, 'subtalar': 0.0084, 'ball': 0.0020,
    'clavicle': 0.0,   # its mass is the upper trunk's; its flesh is there for what collides with her shoulders
}
MALE_MASS = {   # de Leva (1996), male segment masses, shared out within the trunk, neck and foot as a woman's are
    'head': 0.052, 'neck_02': 0.0062, 'neck_01': 0.0112, 'spine_04': 0.0723, 'spine_03': 0.0873, 'spine_02': 0.0815,
    'spine_01': 0.0818, 'pelvis': 0.1117, 'upperarm': 0.0271, 'lowerarm': 0.0162, 'hand': 0.0061, 'thigh': 0.1416,
    'calf': 0.0433, 'foot': 0.0027, 'subtalar': 0.0089, 'ball': 0.0021, 'clavicle': 0.0,
}
MASS = {'female': FEMALE_MASS, 'male': MALE_MASS}


def angle_about(a, b, axis):
    """The signed angle in degrees from `a` to `b` about `axis`, both seen square to it."""
    axis = unit(axis)
    a = a - axis * (a @ axis); b = b - axis * (b @ axis)
    return math.degrees(math.atan2(np.cross(a, b) @ axis, a @ b))


def signed(axis, v, toward):
    """`axis` or its opposite: the one about which a positive turn moves `v` towards `toward`."""
    axis = unit(axis)
    return axis if np.cross(axis, v) @ toward >= 0 else -axis


def square(axis, to):
    """`axis` made square to `to`."""
    to = unit(to)
    return unit(axis - to * (axis @ to))


def table(points):
    return [[round(float(a), 1), round(float(b), 1)] for a, b in points]


def lerp_table(points, x):
    xs, ys = zip(*points)
    return float(np.interp(x, xs, ys))


def joint_specs(frames, plan):
    """Each joint's motions in world terms: per bone, its kind, each motion's axis (a positive turn about it is the
    motion), its anatomical range, and its anatomical value in her rest pose; the limits other joints change, the
    motions that follow other joints, and the angles others follow. `frames` gives each bone's head, Y (along it) and
    X (its main axis) in world space, as built."""
    H = lambda b: frames[b]['head']
    Y = lambda b: frames[b]['y']
    X = lambda b: frames[b]['x']
    specs = {}

    def spec(bone, kind, motions, depends=(), follows=(), measures=None, order=None):
        specs[bone] = {'kind': kind, 'motions': motions, 'depends': list(depends), 'follows': list(follows),
                       **({'measures': measures} if measures else {}), 'order': order or list(motions)}

    def m(axis, rng, rest=0.0):
        return {'axis': unit(axis), 'range': [round(float(rng[0]), 1), round(float(rng[1]), 1)], 'rest': round(float(rest), 1)}

    # the column and the head: flexion forward, bending to her left, turning to her left
    sr = plan['spine_ranges']
    for bone in ['spine_01', 'spine_02', 'spine_03', 'spine_04', 'neck_01', 'neck_02', 'head']:
        y = Y(bone)
        flex = signed(square(X(bone), y), y, FORWARD)
        bend = signed(np.cross(y, flex), y, np.array([1.0, 0, 0]))
        turn = signed(y, FORWARD, np.array([1.0, 0, 0]))
        spec(bone, 'ball', {'flex': m(flex, sr[bone]['flex']), 'bend': m(bend, sr[bone]['bend']),
                            'turn': m(turn, sr[bone]['turn'])}, order=['flex', 'bend', 'turn'])
    y = Y('jaw')
    spec('jaw', 'hinge', {'open': m(signed(square(X('jaw'), y), y, -UP), [0, 30])})
    # her pelvis is the root of her body: where it stands and how it turns is where she stands and turns
    spec('pelvis', 'free', {})
    # the hair tie holds still on her head; her ponytail swings from it, each link up to 60° from its rest
    if 'hair_tie' in frames: spec('hair_tie', 'fixed', {})
    for k in range(1, 6):
        bone = f'ponytail_0{k}'
        if bone not in frames: continue
        y = Y(bone)
        side_ = square(np.array([1.0, 0, 0]), y)
        spec(bone, 'chain', {'swing': m(signed(side_, y, BACK), [-60, 60]), 'sway': m(signed(np.cross(y, side_), y, np.array([1.0, 0, 0])), [-60, 60]),
                             'twist': m(y, [-10, 10])}, order=['swing', 'sway', 'twist'])

    for side, s in SIDES:
        lat = np.array([s, 0, 0])
        b = lambda n: f'{n}_{side}'
        # a breast swings a little from the chest, up and down and side to side
        if b('breast') in frames:
            y = Y(b('breast'))
            across = square(lat, y)
            spec(b('breast'), 'chain', {'swing': m(signed(across, y, UP), [-12, 12]),
                                        'sway': m(signed(np.cross(y, across), y, lat), [-10, 10])}, order=['swing', 'sway'])
        # hip: flexion forward, abduction outwards, external rotation turning her knee out
        y = Y(b('thigh'))
        flex = signed(square(lat, y), y, FORWARD)
        abd = signed(np.cross(y, flex), y, lat)
        rot = signed(y, FORWARD, lat)
        flex_rest = math.degrees(math.atan2(-y[1], -y[2])); abd_rest = math.degrees(math.atan2(s * y[0], -y[2]))
        spec(b('thigh'), 'ball', {'flex': m(flex, [-20, 120], flex_rest), 'abduct': m(abd, [-30, 45], abd_rest),
                                  'rotate': m(rot, [-40, 45])},
             depends=[{'limit': 'flex.max', 'on': f"{b('calf')}.flex",
                       'table': table([[0, 80], [30, 90], [60, 105], [90, 120], [140, 120]])}])   # the hamstrings
        # knee: flexion, and the tibia's turn, none straight and more as it bends; the screw-home turns it out
        yt, ys = Y(b('thigh')), Y(b('calf'))
        flex = signed(square(X(b('calf')), ys), ys, BACK)
        rot = signed(ys, FORWARD, lat)
        knee_rest = angle_about(yt, ys, flex)
        spec(b('calf'), 'hinge', {'flex': m(flex, [-5, 140], knee_rest), 'rotate': m(rot, [0, 0], lerp_table([[0, 8], [20, 0]], knee_rest))},
             depends=[{'limit': 'flex.max', 'on': f"{b('thigh')}.flex", 'table': table([[-20, 120], [0, 135], [30, 140], [120, 140]])},   # rectus femoris
                      {'limit': 'rotate.max', 'on': f"{b('calf')}.flex", 'table': table([[0, 0], [30, 20], [90, 40], [140, 40]])},
                      {'limit': 'rotate.min', 'on': f"{b('calf')}.flex", 'table': table([[0, 0], [30, -15], [90, -30], [140, -30]])}],
             follows=[{'motion': 'rotate', 'on': f"{b('calf')}.flex", 'table': table([[0, 8], [20, 0], [140, 0]])}])
        # ankle: about the line through her malleoli, the outer one lower and further back
        ya = Y(b('foot'))
        fwd = plan['landmarks'][f'fwd_{side}']
        axis = rotate(rotate(lat, UP, s * 20), fwd, s * -8)   # its outer end 20° back (tibial torsion) and 8° down
        dors = signed(axis, fwd, UP)
        shank_lean = math.degrees(math.atan2(ys[1], -ys[2]))   # her shank leaning forward over her foot is dorsiflexion
        spec(b('foot'), 'hinge', {'dorsiflex': m(dors, [-50, 20], shank_lean)},
             depends=[{'limit': 'dorsiflex.max', 'on': f"{b('calf')}.flex", 'table': table([[0, 10], [30, 15], [60, 20], [140, 20]])}])   # gastrocnemius
        # subtalar joint: about Henke's axis, 42° up from her sole and 16° in from her foot's long axis
        medial = -lat - fwd * (-lat @ fwd); medial = unit(medial)
        henke = unit(math.cos(math.radians(42)) * (math.cos(math.radians(16)) * fwd + math.sin(math.radians(16)) * medial) + math.sin(math.radians(42)) * UP)
        inv = signed(henke, -UP, medial)
        spec(b('subtalar'), 'hinge', {'invert': m(inv, [-15, 30])})
        # the toes' roots: an oblique line across the metatarsal heads, its outer end 25° further back
        mtp = unit(math.cos(math.radians(25)) * square(lat, fwd) - math.sin(math.radians(25)) * fwd)
        spec(b('ball'), 'hinge', {'extend': m(signed(mtp, fwd, UP), [-20, 40])})
        # the shoulder girdle follows the arm's elevation (scapulohumeral rhythm)
        elevation = f"{b('upperarm')}.elevation"
        yc = Y(b('clavicle'))
        up_c = signed(square(BACK, yc), yc, UP)
        pro_c = signed(square(UP, yc), yc, FORWARD)
        spin_c = signed(yc, UP, BACK)
        yu = Y(b('upperarm'))
        down = -Y('spine_04')
        elev_rest = math.degrees(math.acos(np.clip(yu @ down, -1, 1)))
        clav_up = [[0, 0], [30, 2], [90, 10], [150, 15], [180, 16]]
        clav_back = [[0, 0], [90, 8], [150, 30], [180, 35]]
        clav_retract = [[0, 0], [90, -8], [180, -16]]
        spec(b('clavicle'), 'follower', {'elevate': m(up_c, [0, 0], lerp_table(clav_up, elev_rest)),
                                          'protract': m(pro_c, [0, 0], lerp_table(clav_retract, elev_rest)),
                                          'spin': m(spin_c, [0, 0], lerp_table(clav_back, elev_rest))},
             follows=[{'motion': 'elevate', 'on': elevation, 'table': table(clav_up)},
                      {'motion': 'protract', 'on': elevation, 'table': table(clav_retract)},
                      {'motion': 'spin', 'on': elevation, 'table': table(clav_back)}])
        ysc = Y(b('scapula'))
        blade = unit(math.cos(math.radians(30)) * lat + math.sin(math.radians(30)) * FORWARD)   # the scapular plane, 30° forward
        normal = unit(np.cross(UP, blade)) * s
        upward = signed(normal, blade, UP)
        tilt = signed(square(blade, UP), UP, BACK)
        ext = signed(UP, blade, BACK)
        sc_up = [[0, 0], [30, 0], [90, 22], [150, 40], [180, 50]]
        sc_tilt = [[0, 0], [90, 8], [180, 20]]
        sc_ext = [[0, 0], [90, 3], [180, 6]]
        spec(b('scapula'), 'follower', {'upward': m(upward, [0, 0], lerp_table(sc_up, elev_rest)),
                                         'tilt': m(tilt, [0, 0], lerp_table(sc_tilt, elev_rest)),
                                         'rotate': m(ext, [0, 0], lerp_table(sc_ext, elev_rest))},
             follows=[{'motion': 'upward', 'on': elevation, 'table': table(sc_up)},
                      {'motion': 'tilt', 'on': elevation, 'table': table(sc_tilt)},
                      {'motion': 'rotate', 'on': elevation, 'table': table(sc_ext)}])
        # glenohumeral joint: its own share of the arm's 180°, the shoulder blade and clavicle giving the rest
        flex = signed(square(lat, yu), yu, FORWARD)
        abd = signed(np.cross(yu, flex), yu, lat)
        rot = signed(yu, FORWARD, lat)
        gh_flex_rest = math.degrees(math.atan2(-yu[1], -yu[2]))
        gh_abd_rest = math.degrees(math.atan2(s * yu[0], -yu[2])) - lerp_table(sc_up, elev_rest) - lerp_table(clav_up, elev_rest)
        spec(b('upperarm'), 'ball', {'flex': m(flex, [-50, 120], gh_flex_rest), 'abduct': m(abd, [-30, 120], gh_abd_rest),
                                     'rotate': m(rot, [-70, 90])},
             measures={'elevation': {'from': 'spine_04', 'direction': [0.0, -1.0, 0.0], 'rest': round(elev_rest, 1)}})
        # elbow and forearm: the elbow bends; the forearm's turn is the hand's, shared along the forearm
        yl = Y(b('lowerarm'))
        hinge = s * unit(np.cross(yu, yl))   # towards her medial epicondyle
        flex = signed(hinge, yl, -yu)
        spec(b('lowerarm'), 'hinge', {'flex': m(flex, [-5, 145], angle_about(yu, yl, flex))})
        yh = Y(b('hand'))
        radial = unit(H(b('index_01')) - H(b('pinky_01')))
        palm = unit(np.cross(yh, radial)); palm = palm if (H(b('thumb_01')) - H(b('hand'))) @ palm > 0 else -palm
        wflex = signed(square(radial, yh), yh, palm)
        dev = signed(np.cross(yh, wflex), yh, -radial)
        pron = signed(yl, palm, -radial)
        mid_palm = square(hinge, yl)   # thumb up: her palm faces her medial side
        spec(b('hand'), 'ball', {'flex': m(wflex, [-70, 80], angle_about(yl, yh, wflex)),
                                 'deviate': m(dev, [-20, 30], angle_about(yl, yh, dev)),
                                 'pronate': m(pron, [-85, 80], angle_about(mid_palm, palm, pron))},
             depends=[{'limit': 'deviate.max', 'on': f"{b('hand')}.flex", 'table': table([[-70, 15], [0, 30], [80, 15]])},
                      {'limit': 'deviate.min', 'on': f"{b('hand')}.flex", 'table': table([[-70, -10], [0, -20], [80, -10]])}],
             order=['flex', 'deviate', 'pronate'])
        spec(b('lowerarm_twist_01'), 'follower', {'pronate': m(pron, [0, 0])},
             follows=[{'motion': 'pronate', 'on': f"{b('hand')}.pronate", 'table': table([[-90, -30], [90, 30]])}])
        spec(b('lowerarm_twist_02'), 'follower', {'pronate': m(pron, [0, 0])},
             follows=[{'motion': 'pronate', 'on': f"{b('hand')}.pronate", 'table': table([[-90, -60], [90, 60]])}])
        for tw, parent, motion in (('upperarm_twist_01', 'upperarm', 'rotate'), ('thigh_twist_01', 'thigh', 'rotate'),
                                   ('calf_twist_01', 'calf', 'rotate')):
            spec(b(tw), 'follower', {motion: m(specs[b(parent)]['motions'][motion]['axis'], [0, 0])},
                 follows=[{'motion': motion, 'on': f"{b(parent)}.{motion}", 'table': table([[-90, 45], [90, -45]])}])
        # fingers: the roots bend and spread, the middles bend, the tips follow the middles
        for finger in ('index', 'middle', 'ring', 'pinky'):
            spread_to = {'index': radial, 'middle': radial, 'ring': -radial, 'pinky': -radial}[finger]
            prev = yh
            for k in (1, 2, 3):
                bone = b(f'{finger}_0{k}'); yf = Y(bone)
                fl = signed(square(radial, yf), yf, palm)
                rest = angle_about(prev, yf, fl)
                if k == 1:
                    sp = signed(np.cross(yf, fl), yf, spread_to)
                    spec(bone, 'saddle', {'flex': m(fl, [-30, 90], rest), 'spread': m(sp, [-20, 20], angle_about(prev, yf, sp))},
                         depends=[{'limit': 'spread.max', 'on': f'{bone}.flex', 'table': table([[0, 20], [90, 5]])},
                                  {'limit': 'spread.min', 'on': f'{bone}.flex', 'table': table([[0, -20], [90, -5]])}])
                elif k == 2:
                    spec(bone, 'hinge', {'flex': m(fl, [0, 110], rest)})
                else:
                    spec(bone, 'hinge', {'flex': m(fl, [-5, 10], rest)},
                         follows=[{'motion': 'flex', 'on': f"{b(f'{finger}_02')}.flex", 'table': table([[0, 0], [110, 73]])}])
                prev = yf
        # thumb: its base swings across and away from her palm, its middle and tip bend
        y1 = Y(b('thumb_01'))
        across = signed(square(palm, y1), y1, -radial)
        away = signed(np.cross(y1, across), y1, palm)
        spec(b('thumb_01'), 'saddle', {'flex': m(across, [-20, 15]), 'abduct': m(away, [0, 70], 35)})
        prev = y1
        for k, rng in ((2, [-10, 55]), (3, [-20, 80])):
            bone = b(f'thumb_0{k}'); yf = Y(bone)
            fl = signed(square(palm, yf), yf, unit(-radial + 0.5 * palm))
            spec(bone, 'hinge', {'flex': m(fl, rng, angle_about(prev, yf, fl))})
            prev = yf
        # eyes: turning out and in, up and down
        ye = Y(b('eye'))
        spec(b('eye'), 'ball', {'out': m(signed(UP, ye, lat), [-35, 35]), 'up': m(signed(square(lat, ye), ye, UP), [-45, 30])},
             order=['out', 'up'])
    return specs


# ---------------------------------------------------------------- in Blender
def body_from_blender(obj):
    """Her mesh as made, read before any mask cuts it: its vertices but MakeHuman's helpers, its faces among them,
    and MakeHuman's joint centres, the middles of its joint cubes."""
    Mw = obj.matrix_world
    groups = {g.index: g.name for g in obj.vertex_groups}
    helper = {i for i, n in groups.items() if n in ('HelperGeometry', 'JointCubes')}
    keep, joints, P = {}, {}, []
    for v in obj.data.vertices:
        if any(g.group in helper and g.weight > 0.5 for g in v.groups):
            for g in v.groups:
                if g.weight > 0.5 and groups[g.group].startswith('joint-'):
                    joints.setdefault(groups[g.group], []).append(tuple(Mw @ v.co))
        else:
            keep[v.index] = len(P); P.append(tuple(Mw @ v.co))
    F = [[keep[i] for i in p.vertices] for p in obj.data.polygons if all(i in keep for i in p.vertices)]
    return Body(np.array(P), F, {k: np.mean(v, axis=0) for k, v in joints.items()})


def hair_chain(hair, count=5):
    """Bones down her ponytail: `count` heads spread along it by length from the tie."""
    line = np.asarray(hair['line'], float)
    seg = np.linalg.norm(np.diff(line, axis=0), axis=1); arc = np.concatenate([[0], np.cumsum(seg)])
    stops = [along(line, arc, arc[-1] * k / count) for k in range(count + 1)]
    return stops


def build_skeleton(rig, plan, eyes=None, hair=None):
    """Her rig made anatomical by `plan`: joints moved, bones added and parented, each rolled so its main axis is X."""
    import bpy
    from mathutils import Vector
    heads, tails, parents = dict(plan['heads']), dict(plan['tails']), dict(plan['parents'])
    if eyes is not None:
        ev = np.array([tuple(eyes.matrix_world @ v.co) for v in eyes.data.vertices])
        for side, s in SIDES:
            c = ev[ev[:, 0] * s > 0].mean(0)
            heads[f'eye_{side}'], tails[f'eye_{side}'], parents[f'eye_{side}'] = c, c + FORWARD * 0.025, 'head'
    if hair is not None:
        stops = hair_chain(hair)
        # the hair tie: where the strands from her scalp end and the ponytail's begin
        heads['hair_tie'], tails['hair_tie'], parents['hair_tie'] = stops[0], stops[0] + BACK * 0.02, 'head'
        for k in range(len(stops) - 1):
            name = f'ponytail_0{k + 1}'
            heads[name], tails[name] = stops[k], stops[k + 1]
            parents[name] = 'hair_tie' if k == 0 else f'ponytail_0{k}'
    Minv = np.array(rig.matrix_world.inverted())
    to_rig = lambda p: Vector((Minv @ np.append(p, 1.0))[:3])
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    eb = rig.data.edit_bones
    for name in heads:
        bone = eb.get(name) or eb.new(name)
        bone.use_connect = False
        bone.head, bone.tail = to_rig(heads[name]), to_rig(tails[name])
    for name, parent in parents.items():
        eb[name].parent = eb[parent]
    for side, _ in SIDES:   # the breasts hang from the chest, not from the loins
        if eb.get(f'breast_{side}'): eb[f'breast_{side}'].parent = eb['spine_03']
    # each bone's main axis, as X: across her body for the trunk, head, legs, and eyes, and as each joint turns
    # elsewhere; worked out on her left and mirrored to her right as Blender mirrors rolls, so the sides match
    lat = np.array([1.0, 0, 0])
    at = lambda name: np.array(eb[name].head)
    along_ = lambda name: unit(np.array(eb[name].tail) - np.array(eb[name].head))
    def x_left(base):
        if base == 'clavicle': return BACK
        if base == 'scapula':
            blade = unit(math.cos(math.radians(30)) * lat + math.sin(math.radians(30)) * FORWARD)
            return unit(np.cross(UP, blade))
        if base.startswith('lowerarm'):
            return unit(np.cross(along_('upperarm_l'), along_('lowerarm_l')))   # the elbow's axis, to her medial side
        if base == 'hand' or base.split('_')[0] in ('index', 'middle', 'ring', 'pinky', 'thumb'):
            return unit(at('index_01_l') - at('pinky_01_l'))                    # across her knuckles
        return lat
    def x_of(name):
        if name[-2:] not in ('_l', '_r'): return lat
        x = x_left(name[:-2])
        return x if name.endswith('_l') else np.array([x[0], -x[1], -x[2]])
    for name in [b.name for b in eb]:
        bone = eb[name]
        y = unit(np.array(bone.tail) - np.array(bone.head))
        x = x_of(name)
        if abs(x @ y) > 0.98: continue
        xp = unit(x - y * (x @ y))
        bone.align_roll(Vector(np.cross(xp, y)))
    bpy.ops.object.mode_set(mode='OBJECT')


def frames_of(rig):
    """Every bone's head, and its X and Y axes, in world space, as it rests."""
    M = np.array(rig.matrix_world)
    out = {}
    for bone in rig.data.bones:
        R = M[:3, :3] @ np.array(bone.matrix_local)[:3, :3]
        out[bone.name] = {'head': (M @ np.append(np.array(bone.head_local), 1.0))[:3],
                          'tail': (M @ np.append(np.array(bone.tail_local), 1.0))[:3],
                          'x': unit(R[:, 0]), 'y': unit(R[:, 1]), 'z': unit(R[:, 2]), 'R': R}
    return out


# ---------------------------------------------------------------- weights
def read_weights(obj, names):
    """Each of `names`' weights for every vertex of `obj`, as columns."""
    idx = {g.name: g.index for g in obj.vertex_groups}
    W = np.zeros((len(obj.data.vertices), len(names)))
    col = {idx[n]: k for k, n in enumerate(names) if n in idx}
    for v in obj.data.vertices:
        for g in v.groups:
            k = col.get(g.group)
            if k is not None: W[v.index, k] = g.weight
    return W


def write_weights(obj, names, W, before):
    """The weights of `names` that changed from `before`, written back."""
    for k, n in enumerate(names):
        changed = np.flatnonzero(np.abs(W[:, k] - before[:, k]) > 1e-6)
        if not len(changed): continue
        vg = obj.vertex_groups.get(n) or obj.vertex_groups.new(name=n)
        gone = changed[W[changed, k] <= 1e-5]
        if len(gone): vg.remove([int(i) for i in gone])
        for i in changed[W[changed, k] > 1e-5]:
            vg.add([int(i)], float(W[i, k]), 'REPLACE')


def project(P, line):
    """How far along the polyline `line` each of the points `P` lies nearest to it, and how far from it."""
    seg = np.diff(line, axis=0); lens = np.linalg.norm(seg, axis=1); arc = np.concatenate([[0], np.cumsum(lens)])
    best_d = np.full(len(P), np.inf); best_s = np.zeros(len(P))
    for k in range(len(seg)):
        t = np.clip(((P - line[k]) @ seg[k]) / max(lens[k] ** 2, 1e-12), 0, 1)
        d = np.linalg.norm(P - (line[k] + t[:, None] * seg[k]), axis=1)
        better = d < best_d
        best_d[better], best_s[better] = d[better], arc[k] + t[better] * lens[k]
    return best_s, best_d


def shares(t, joints, ease=0.4):
    """How much of a weight each of the bones between `joints` (places along a line, ascending) takes at `t`: all to
    the bone a place lies on, blended across each joint over `ease` of the shorter segment beside it."""
    n = len(joints)
    gaps = np.diff(joints) if n > 1 else np.array([1.0])
    above = []
    for k, a in enumerate(joints):
        near = min(gaps[k - 1] if k > 0 else np.inf, gaps[k] if k < n - 1 else np.inf)
        h = ease * (near if np.isfinite(near) else 0.05)
        above.append(smooth((t - (a - h)) / (2 * h)))
    above = [np.ones_like(t)] + above + [np.zeros_like(t)]
    return np.stack([above[k] - above[k + 1] for k in range(n + 1)], axis=1)


def segment_t(P, a, b):
    """How far along from `a` to `b` each point lies, 0 at `a` and 1 at `b`."""
    d = b - a
    return ((P - a) @ d) / (d @ d)


def weigh(meshes, rig, plan, hair=None):
    """Her skin and everything on her weighted to the new bones: the spine's weights spread over its new segments,
    twist bones taking their share of the limbs, the foot below her ankle to the subtalar joint, the skin over each
    shoulder blade to it, her lower face and lower teeth to her jaw, her eyes to their bones, her ponytail down its
    chain."""
    F = frames_of(rig)
    head = lambda b: F[b]['head']
    tail = lambda b: F[b]['tail']
    curve = np.asarray(plan['landmarks']['curve'], float)
    arc_of = lambda b: project(head(b)[None], curve)[0][0]
    lower_j = [arc_of(b) for b in ('spine_02', 'spine_03', 'spine_04')]
    upper_j = [arc_of(b) for b in ('neck_01', 'neck_02')]
    chain = [f'ponytail_0{k}' for k in range(1, 6)] if hair is not None else []
    names = (['pelvis', 'spine_01', 'spine_02', 'spine_03', 'spine_04', 'neck_01', 'neck_02', 'head', 'jaw', 'eye_l', 'eye_r']
             + [f'{n}_{side}' for side, _ in SIDES for n in
                ('thigh', 'thigh_twist_01', 'calf', 'calf_twist_01', 'foot', 'subtalar', 'ball', 'clavicle', 'scapula',
                 'upperarm', 'upperarm_twist_01', 'lowerarm', 'lowerarm_twist_01', 'lowerarm_twist_02', 'hand')] + chain)
    c = {n: k for k, n in enumerate(names)}
    tmj, chin = head('jaw'), tail('jaw')
    mouth_z = plan['landmarks']['stomion'][2]
    for obj in meshes:
        if not obj.vertex_groups: continue
        P = np.array([tuple(obj.matrix_world @ v.co) for v in obj.data.vertices])
        W = read_weights(obj, names); before = W.copy()
        x, y, z = P.T
        # the spine: what was on its three segments spread over four, what was on the neck over the neck's two
        # and the upper back
        s, _ = project(P, curve)
        lower = W[:, c['spine_01']] + W[:, c['spine_02']] + W[:, c['spine_03']]
        sh = shares(s, np.array(lower_j))
        for k, n in enumerate(('spine_01', 'spine_02', 'spine_03', 'spine_04')):
            W[:, c[n]] = lower * sh[:, k]
        upper = W[:, c['neck_01']].copy()
        sh = shares(s, np.array(upper_j))
        W[:, c['spine_04']] += upper * sh[:, 0]; W[:, c['neck_01']] = upper * sh[:, 1]; W[:, c['neck_02']] = upper * sh[:, 2]
        for side, sg in SIDES:
            b = lambda n: c[f'{n}_{side}']
            mine = (x * sg > -0.005)
            # twist bones: the end of each limb segment nearest its joint turns less
            for seg, tw, start, span in (('upperarm', 'upperarm_twist_01', 0.15, 0.45), ('thigh', 'thigh_twist_01', 0.15, 0.45),
                                         ('calf', 'calf_twist_01', 0.1, 0.4)):
                t = segment_t(P, head(f'{seg}_{side}'), tail(f'{seg}_{side}'))
                share = (1 - smooth((t - start) / span)) * mine
                moved = W[:, b(seg)] * share
                W[:, b(tw)] += moved; W[:, b(seg)] -= moved
            # the forearm: its turn grows from the elbow to the wrist, a third and two thirds of it on the way
            t = segment_t(P, head(f'lowerarm_{side}'), head(f'hand_{side}'))
            fore = W[:, b('lowerarm')] * mine
            knots = np.interp(t, [0, 1 / 3, 2 / 3], [0, 1, 2])
            W[:, b('lowerarm')] -= fore
            W[:, b('lowerarm')] += fore * np.clip(1 - knots, 0, 1)
            W[:, b('lowerarm_twist_01')] += fore * np.clip(1 - np.abs(knots - 1), 0, 1)
            W[:, b('lowerarm_twist_02')] += fore * np.clip(knots - 1, 0, 1)
            # the foot below her ankle turns at the subtalar joint
            ankle = head(f'foot_{side}')
            share = smooth((ankle[2] - z) / 0.02) * mine
            moved = W[:, b('foot')] * share
            W[:, b('subtalar')] += moved; W[:, b('foot')] -= moved
            # the skin over her shoulder blade
            ac = head(f'scapula_{side}')
            cx, cz = ac[0] - sg * 0.04, ac[2] - 0.085
            r = np.sqrt(((x - cx) / 0.065) ** 2 + ((z - cz) / 0.1) ** 2)
            behind = smooth((y - head('spine_04')[1] + 0.01) / 0.03)
            f = smooth(1 - r) * behind * mine
            for src, k in (('spine_04', 0.7), ('clavicle', 1.0), ('upperarm', 0.3)):
                col = c[src] if src == 'spine_04' else b(src)
                moved = W[:, col] * f * k
                W[:, b('scapula')] += moved; W[:, col] -= moved
        # her lower face and lower teeth move with her jaw; her tongue too
        name = obj.name.lower()
        if name.startswith('tongue'):
            W[:, c['jaw']] += W[:, c['head']]; W[:, c['head']] = 0
        else:
            jaw_line = np.interp(y, [chin[1], tmj[1] + 0.005], [chin[2] - 0.012, tmj[2] - 0.07])
            # the skin under her chin and towards her ear goes partly with it, fading over a few centimetres, or it tears
            f = (smooth((mouth_z - z) / 0.004) * smooth((z - jaw_line + 0.03) / 0.04) * smooth((tmj[1] + 0.015 - y) / 0.03))
            if name.startswith('teeth'): f = (z < mouth_z).astype(float)
            moved = W[:, c['head']] * f
            W[:, c['jaw']] += moved; W[:, c['head']] -= moved
        # her eyes
        if name.startswith(('high-poly', 'eyes', 'cornea')):
            for side, sg in SIDES:
                mine = x * sg > 0
                W[mine, c[f'eye_{side}']] = 1.0
            W[:, c['head']] = 0
        # her ponytail, down its chain from the tie
        if chain and name.startswith(('ponytail', 'haircards', 'hairstrands', 'hairguides')):
            line = np.asarray(hair['line'], float)
            stops = hair_chain(hair)
            seg = np.linalg.norm(np.diff(line, axis=0), axis=1); total = seg.sum()
            t, d = project(P, line)
            onto = smooth((t - 0.012) / 0.03) * (d < 0.08)
            sh = shares(t, np.array([total * k / 5 for k in range(1, 5)]))
            moved = W[:, c['head']] * onto
            W[:, c['head']] -= moved
            for k, n in enumerate(chain):
                W[:, c[n]] += moved * sh[:, k]
        write_weights(obj, names, np.clip(W, 0, 1), before)


# ---------------------------------------------------------------- data on the bones
def annotate(rig, plan, body_obj, out_path=None):
    """Each joint's data on its bone, in the bone's own frame, as glTF `extras.joint`; each weight-bearing bone's
    flesh as `extras.flesh`; and all of it in `joints.json` at `out_path`."""
    import json
    F = frames_of(rig)
    specs = joint_specs(F, plan)
    local = {}
    specs['Root'] = {'kind': 'free', 'motions': {}, 'depends': [], 'follows': [], 'order': []}
    for bone, spec in specs.items():
        R = F[bone]['R']
        out = dict(spec)
        out['motions'] = {k: {'axis': [round(float(c), 5) for c in (R.T @ v['axis'])], 'range': v['range'], 'rest': v['rest']}
                          for k, v in spec['motions'].items()}
        local[bone] = out
        rig.data.bones[bone]['joint'] = out
    # flesh: a capsule along each weight-bearing bone, as thick as what covers it most (her skin, or her kit where her
    # skin under it is gone), and its segment's mass
    covers = [o for o in rig.children if o.type == 'MESH' and not o.name.lower().startswith(
        ('hair', 'ponytail', 'bodylow', 'high-poly', 'eyes', 'cornea', 'teeth', 'tongue', 'eyebrow', 'eyelash', 'brows', 'lashes', 'penis', 'pubic'))]
    near = {}
    for o in covers:
        idx = {g.index: g.name for g in o.vertex_groups}
        M = o.matrix_world
        for v in o.data.vertices:
            for g in v.groups:
                if g.weight >= 0.3: near.setdefault(idx[g.group], []).append(tuple(M @ v.co))
    flesh = {}
    for bone in rig.data.bones:
        base = bone.name[:-2] if bone.name[-2:] in ('_l', '_r') else bone.name
        if base not in MASS[plan['sex']]: continue
        h = F[bone.name]['head']; y = F[bone.name]['y']; length = bone.length
        verts = np.array(near.get(bone.name, []))
        if len(verts):
            t_ = np.clip((verts - h) @ y, 0, length)
            radius = float(np.median(np.linalg.norm(verts - (h + t_[:, None] * y), axis=1)))
        else:
            radius = 0.02
        flesh[bone.name] = {'radius': round(radius, 4), 'length': round(float(length), 4),
                            'mass': round(MASS[plan['sex']][base] * plan['mass'], 3)}
        bone['flesh'] = flesh[bone.name]
    if out_path:
        with open(out_path, 'w') as f:
            json.dump({'joints': local, 'flesh': flesh,
                       'about': 'Angles in degrees, anatomical (0 at the anatomical position); axes in each bone\'s own '
                                'frame, a positive turn about one being its motion; a bone turns from rest by each '
                                'motion\'s value less its rest, in `order`, the last applied first.'}, f, indent=1)
    return local, flesh


def touches(rig, plan, scene):
    """The parts of her that touch a ball, as empties hung from her bones on her outermost surface (boots, socks,
    kit, skin), each with its radius and the way it faces in its bone's frame."""
    import bpy
    from mathutils import Vector, Matrix
    F = frames_of(rig)
    depsgraph = bpy.context.evaluated_depsgraph_get()
    head = lambda b: F[b]['head']
    made = []

    def touch(name, bone, base, normal, radius, reach=0.3):
        n = unit(normal)
        # from just outside her: from further, a ray at her inner foot met her other boot first
        hit, where, *_ = scene.ray_cast(depsgraph, Vector(base + n * reach), Vector(-n))
        if not hit: raise RuntimeError(f'no surface for {name}')
        e = bpy.data.objects.new(name, None); scene.collection.objects.link(e)
        e.empty_display_size = radius
        e.parent = rig; e.parent_type = 'BONE'; e.parent_bone = bone
        e.matrix_world = Matrix.Translation(where)
        e['touch'] = {'radius': radius, 'normal': [round(float(c), 4) for c in (F[bone]['R'].T @ n)]}
        made.append((name, bone, np.array(where)))

    for side, s in SIDES:
        lat = np.array([s, 0, 0])
        ankle, ball_, toe = head(f'foot_{side}'), head(f'ball_{side}'), F[f'ball_{side}']['tail']
        fwd = unit([ball_[0] - ankle[0], ball_[1] - ankle[1], 0])
        at = lambda k: ankle + (ball_ - ankle) * k
        touch(f'touch-instep_{side}', f'subtalar_{side}', at(0.6), UP + 0.4 * fwd, 0.035)
        touch(f'touch-inside_{side}', f'subtalar_{side}', at(0.7) + np.array([0, 0, -0.01]), -lat, 0.03, reach=0.08)
        touch(f'touch-outside_{side}', f'subtalar_{side}', at(0.6) + np.array([0, 0, -0.01]), lat, 0.03, reach=0.08)
        touch(f'touch-sole_{side}', f'subtalar_{side}', np.array([ball_[0], ball_[1] + 0.02, 0.01]), -UP, 0.035)
        touch(f'touch-heel_{side}', f'subtalar_{side}', np.array([ankle[0], ankle[1], 0.03]), BACK, 0.03)
        touch(f'touch-toe_{side}', f'ball_{side}', toe, fwd, 0.02)
        knee_ = head(f'calf_{side}'); hip = head(f'thigh_{side}')
        touch(f'touch-knee_{side}', f'thigh_{side}', knee_ + np.array([0, 0, 0.02]), FORWARD, 0.04)
        touch(f'touch-thigh_{side}', f'thigh_{side}', hip + (knee_ - hip) * 0.6, FORWARD + 0.4 * UP, 0.06)
    touch('touch-chest', 'spine_04', np.array([0, 0, head('spine_04')[2] - 0.03]), FORWARD, 0.08)
    touch('touch-head', 'head', head('head') + np.array([0, -0.03, 0.1]), FORWARD + 0.6 * UP, 0.06)
    return made


# ---------------------------------------------------------------- posing by the data
class Poser:
    """Poses `rig` from its bones' `joint` data as the engine would: each motion's value, or what it rests at, its
    followers following, each bone turned from rest by its motions' values less their rests."""

    def __init__(self, rig, specs=None):
        self.rig = rig
        self.specs = specs or {b.name: b['joint'].to_dict() for b in rig.data.bones if 'joint' in b}

    def measure(self, bone, name):
        from mathutils import Vector
        m = self.specs[bone]['measures'][name]
        pb, ref = self.rig.pose.bones[bone], self.rig.pose.bones[m['from']]
        R = self.rig.matrix_world.to_3x3()
        y = (R @ pb.matrix.to_3x3() @ Vector((0, 1, 0))).normalized()
        d = (R @ ref.matrix.to_3x3() @ Vector(m['direction'])).normalized()
        return math.degrees(math.acos(max(-1.0, min(1.0, y.dot(d)))))

    def follows(self, bone, motion, values, at_rest=False):
        total = 0.0
        for f in self.specs[bone]['follows']:
            if f['motion'] != motion: continue
            src_bone, src = f['on'].rsplit('.', 1)
            if src in self.specs[src_bone].get('measures', {}):
                x = self.specs[src_bone]['measures'][src]['rest'] if at_rest else self.measure(src_bone, src)
            else:
                x = self.specs[src_bone]['motions'][src]['rest'] if at_rest else self.value(src_bone, src, values)
            total += lerp_table(f['table'], x)
        return total

    def value(self, bone, motion, values):
        key = f'{bone}.{motion}'
        free = values[key] if key in values else self.specs[bone]['motions'][motion]['rest'] - self.follows(bone, motion, values, at_rest=True)
        return free + self.follows(bone, motion, values)

    def limit(self, bone, motion, end, values):
        lo, hi = self.specs[bone]['motions'][motion]['range']
        for d in self.specs[bone]['depends']:
            which, bound = d['limit'].split('.')
            if which != motion: continue
            src_bone, src = d['on'].rsplit('.', 1)
            x = lerp_table(d['table'], self.value(src_bone, src, values))
            if bound == 'max': hi = min(hi, x)
            else: lo = max(lo, x)
        return lo if end == 'min' else hi

    def turn(self, bone, values):
        from mathutils import Quaternion, Vector
        q = Quaternion()
        for motion in self.specs[bone]['order']:
            m = self.specs[bone]['motions'][motion]
            q = q @ Quaternion(Vector(m['axis']), math.radians(self.value(bone, motion, values) - m['rest']))
        return q

    def pose(self, values):
        import bpy
        from mathutils import Quaternion
        for pb in self.rig.pose.bones:
            pb.rotation_mode = 'QUATERNION'; pb.rotation_quaternion = Quaternion(); pb.location = (0, 0, 0)
        bpy.context.view_layer.update()
        for b, s in self.specs.items():
            if s['motions'] and s['kind'] != 'follower': self.rig.pose.bones[b].rotation_quaternion = self.turn(b, values)
        bpy.context.view_layer.update()
        for b, s in self.specs.items():
            if s['motions'] and s['follows']: self.rig.pose.bones[b].rotation_quaternion = self.turn(b, values)
        # each corrective shape weighs in as its joint bends from where it starts to where it was made
        for o in [o for o in self.rig.children if o.type == 'MESH' and o.data.shape_keys]:
            for fix in o.data.get('correctives', []):
                v = self.value(fix['joint'], fix['motion'], values)
                key = o.data.shape_keys.key_blocks.get(fix['target'])
                if key: key.value = float(np.clip((v - fix['from']) / (fix['full'] - fix['from']), 0, 1))
        bpy.context.view_layer.update()


# ---------------------------------------------------------------- corrective shapes
# Linear blend skinning, all a game renderer does, collapses a bent knee's cap and an elbow's crook, and thins a
# raised shoulder. Each corrective is what dual-quaternion skinning, which keeps a joint's volume, adds at one pose,
# carried back to her rest pose so that linear skinning plus it gives that: `mix` of it where dual quaternions bulge.
CORRECTIVES = [   # bone, motion, the pose it is made at, where it starts to weigh in, mix
    ('calf', 'flex', 120, 20, 1.0), ('lowerarm', 'flex', 130, 60, 1.0), ('thigh', 'flex', 100, 20, 0.45),
    ('upperarm', 'abduct', 100, 45, 0.7), ('upperarm', 'flex', 110, 30, 0.4), ('foot', 'dorsiflex', -45, -10, 1.0),
    ('hand', 'flex', 70, 15, 1.0), ('hand', 'flex', -60, -15, 1.0),
]


def skin_matrices(rig):
    """Each bone's skinning turn now, from rest to pose, in world space."""
    M = rig.matrix_world
    return {pb.name: np.array((M @ pb.matrix @ pb.bone.matrix_local.inverted() @ M.inverted()).to_3x3()) for pb in rig.pose.bones}


def evaluated(obj):
    import bpy
    dg = bpy.context.evaluated_depsgraph_get(); e = obj.evaluated_get(dg); me = e.to_mesh()
    co = np.array([tuple(obj.matrix_world @ v.co) for v in me.vertices]); e.to_mesh_clear()
    return co


TRUNK_CORRECTIVES = [('spine_01', 'flex'), ('spine_02', 'flex'), ('spine_03', 'flex'), ('neck_01', 'flex'), ('neck_02', 'turn')]


def make_correctives(rig, meshes, poser=None):
    """Every corrective on every mesh as a shape key `fix-<bone>-<motion>-<angle>`, and its trigger in the mesh's
    `correctives` (exported as its `extras`); the list, for `joints.json`."""
    import bpy
    poser = poser or Poser(rig)
    bones = {b.name for b in rig.data.bones}
    # each mesh's weights on bones, normalised, as (vertex, bone, weight)
    weights = {}
    for o in meshes:
        names = {g.index: g.name for g in o.vertex_groups}
        rows = []
        for v in o.data.vertices:
            gs = [(names[g.group], g.weight) for g in v.groups if names.get(g.group) in bones and g.weight > 0]
            total = sum(w for _, w in gs) or 1.0
            rows.append([(n, w / total) for n, w in gs])
        weights[o.name] = rows
    made = []
    wanted = [(f'{base}_{side}', motion, angle, start, mix) for side, _ in SIDES for base, motion, angle, start, mix in CORRECTIVES]
    for bone, motion in TRUNK_CORRECTIVES:
        full = round(0.9 * poser.specs[bone]['motions'][motion]['range'][1])
        wanted.append((bone, motion, full, round(0.25 * full), 1.0))
    if True:
        for bone, motion, angle, start, mix in wanted:
            name = f'fix-{bone}-{motion}-{angle}'.replace('--', '-minus-')
            poser.pose({f'{bone}.{motion}': angle})
            S = skin_matrices(rig)
            for o in meshes:
                arm = next((m for m in o.modifiers if m.type == 'ARMATURE'), None)
                if arm is None: continue
                arm.use_deform_preserve_volume = False; lbs = evaluated(o)
                arm.use_deform_preserve_volume = True; dqs = evaluated(o)
                arm.use_deform_preserve_volume = False
                delta = (dqs - lbs) * mix
                to_local = np.array(o.matrix_world.inverted().to_3x3())
                if o.data.shape_keys is None: o.shape_key_add(name='Basis', from_mix=False)
                key = o.shape_key_add(name=name, from_mix=False); key.value = 0.0
                for i, row in enumerate(weights[o.name]):
                    d = delta[i]
                    if d @ d < 9e-8 or not row: continue   # under 0.3 mm: nothing, so the key stays sparse
                    B = sum(w * S[n] for n, w in row)
                    rest = to_local @ np.linalg.solve(B, d)
                    key.data[i].co = key.data[i].co + type(key.data[i].co)(rest)
                fixes = list(o.data.get('correctives', []))
                fixes.append({'target': name, 'joint': bone, 'motion': motion, 'from': start, 'full': angle})
                o.data['correctives'] = fixes
            made.append({'target': name, 'joint': bone, 'motion': motion, 'from': start, 'full': angle})
            print('CORRECTIVE', name)
    poser.pose({})
    return made
