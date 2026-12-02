"""One group's anatomy laid into the human's body, and the body's trunk shaped round it, to be looked over.

anatomy/.venv/bin/python anatomy/inside.py <shapes dir> <medians.csv> <profile.csv> <body .glb> <out.obj> <m|f> <build, any, fit, slim, thick or curvy> <age> [<figures.npz>]

Puts the group's structures together as `assemble.py` does and lays them onto the body's skeleton, turned, scaled and
moved as one and then each part as the anchors nearest it: each vertebra's body onto the body's spine at its level,
the spine being the curve through the trunk's joints where `blender/anatomy.py` puts them, each at the middle of the
levels it stands for, and as deep under the back's skin as the lean build's fat, the wall and what lies behind the
vertebra put it; each femur's head onto its hip joint and the middle of its condyles onto its knee; each clavicle's
ends onto the joints at the sternum and the shoulder blade; and the skull's top under the scalp the profile measures.
Then it moves the trunk's skin to where the anatomy, the wall of muscle the scans do not take apart and the group's fat
under the skin put it. `fit` is the body in its best condition: the lean build's bones, organs and fat, and each
muscle of the build with the most of it; `slim`, `thick` and `curvy` are the other kinds `KINDS` makes. It prints the body's girths, its waist to its height and its fat as the tape
estimates it, before and after.

Writes an OBJ as `assemble.py` does, the body's shaped skin with it as `skin`, and the skin as it was beside it.
Given a figures file, it also keeps there, for `blender/human.py`, the skin as it was (`made`) and as this kind shaped
it, in Blender's axes, and of `fit` how deep the column lies under the back's skin at each vertebra's height and how
far each leg moved in. The body read must be one built without figures.
"""
import csv, os, sys

import numpy as np
from scipy import interpolate, spatial

from assemble import assembled, holds, written
from shapes import volume
from atlas import Atlas, head, rounds, sampled, similar, smoothed

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'blender'))
from anatomy import SEGMENTS, disc_positions

VERTEBRAE = [f'C{i}' for i in range(1, 8)] + [f'T{i}' for i in range(1, 13)] + [f'L{i}' for i in range(1, 6)]
COLUMN = ('spine_01', 'spine_02', 'spine_03', 'spine_04', 'neck_01', 'neck_02', 'head')
ARMS = ('clavicle', 'scapula', 'upperarm', 'lowerarm', 'hand', 'thumb', 'index', 'middle', 'ring', 'pinky')
LEGS = ('thigh', 'calf', 'foot', 'subtalar', 'ball')
# How far below the femur's lowest point, in mm, the middle of its condyles is taken from.
CONDYLES = 40
# How far in from a clavicle's inner and outer ends, in mm, the middles of its joints are taken from.
END = 10
# How far either side of the midline, in mm, what lies behind a vertebra is taken from, and its back's skin.
BACK, MIDLINE = 60, 20
# The muscle, in mm, between the outermost structure and the fat under the skin: the trunk's wall, which the scans do
# not take apart, at its front, its sides and its back, over the chest (down to T10) and the belly. A rough estimate of
# a fit young adult's, as ultrasound measures them, to be put on firmer ground: the rectus, the three flat muscles of
# the belly's side and the fascia over the back's muscles; the pectoral, serratus and trapezius over the chest. Below
# the lowest vertebra the gluteal muscles and the iliopsoas are taken apart, so the pelvis's wall is the rectus's
# lowest part in front and fascia elsewhere.
WALLS = dict(chest=(15, 10, 10), belly=(10, 15, 5), pelvis=(10, 3, 3))
CHEST = [f'C{i}' for i in range(1, 8)] + [f'T{i}' for i in range(1, 11)]
# How far out, as a percentile of what lies there, the anatomy is taken to reach in each twelfth of the way round: the
# outermost point is a loop of bowel lying spread in the scanner.
OUTERMOST = 98
# Builds and the structures that are muscle: a fit body takes its muscles from the build with the most of them.
BUILDS = ('slight', 'middling', 'heavy')
MUSCLES = ('autochthon', 'gluteus', 'iliopsoas')
# How many vertebrae down from the skull the skin is first shaped at; above, the scans' jaw and larynx lie as the head
# lay in them, not as it stands.
FROM = 6
# How far below the hip joints, in mm, the skin's shaping fades out; and how far its moves are smoothed over.
FADE, EVEN = 200, 40
# How many times the moves are averaged with their neighbours round the body and up it: the skin drapes over a bone's
# point rather than following it into one twelfth.
DRAPE = 2
# How far above and below a vertebra's level, in mm, the skin and the anatomy are taken by it.
SLAB = 10
# How far apart, in mm, the skin is taken over its triangles.
STEP = 5
TURNS = 12
# The build MakeHuman's base mesh is as lean as: its back is that build's back, the spine as deep under it as that
# build's fat puts it, and a fuller build's back moves out from there.
LEAN = 'slight'
# How far, in mm, a point follows the anchors near it rather than those further off.
REACH = 50
# A fit body's waist to its height, either sex. Even the leanest scanned group carries fat between its belly's organs
# that keeps them apart, so a fit body has them drawn in toward the spine until its waist is this; bones, muscles and
# what lies behind the peritoneum stay. Drawn in fully below T12, not at all from T10 up.
FIT = 0.44
# Kinds of body made from the groups: the build whose fat lies under the skin, the builds whose muscles are taken (the
# fullest of each), the waist to height its belly's organs are drawn in to (none: as they lay), the build whose fat
# lies over the hips, the buttocks and the thighs (none: the lean mesh's), and the fat, in mm, round the upper arms.
# The scans measure fat only down to L5, so the hips' and thighs' is the fat that build has more than the lean one at
# L5, carried down; the arms' is a rough estimate until measurements replace it.
KINDS = dict(fit=('slight', BUILDS, FIT, None, 0),
             slim=('slight', ('slight',), 0.42, None, 0),
             thick=('slight', BUILDS, 0.42, 'heavy', 0),
             curvy=('middling', ('middling', 'heavy'), None, 'heavy', 10))
LOWEST = 'L5'
VISCERA = ('liver', 'stomach', 'spleen', 'gallbladder', 'pancreas', 'duodenum', 'small_bowel', 'colon', 'urinary_bladder')
DRAWN, UNDRAWN = 'T12', 'T10'


def wall(level, part):
    """The trunk's wall at a vertebra's `level`, or one below the lowest, and twelfth `part` of the way round."""
    front, side, back = WALLS['pelvis' if '-' in level else 'chest' if level in CHEST else 'belly']
    return front if part in (0, 1, 11) else back if part in (5, 6) else side


def vertebral_body(vertices):
    """The middle of a vertebra's body: of its surface in front of its middle."""
    return vertices[vertices[:, 1] > vertices[:, 1].mean()].mean(0)


def narrowed(placed, body):
    """How far, in mm, each leg's joints move in toward the midline so the hip joints are as far apart as the femurs'
    heads; never out."""
    heads = [head(placed[f'femur_{side}'][0])[0] for side in ('left', 'right') if f'femur_{side}' in placed]
    if len(heads) < 2: return 0
    return max((abs(body.joint('thigh_l')[0] - body.joint('thigh_r')[0]) - np.linalg.norm(heads[0] - heads[1])) / 2, 0)


def leg_joint(body, name, inward):
    """A leg's joint moved `inward` mm toward the midline."""
    joint = body.joint(name)
    return joint - [np.sign(joint[0]) * inward, 0, 0]


def anchors(placed, body, skin, scalp, fats, inward):
    """Pairs of points, where each is in the anatomy and where it goes in the body."""
    discs = disc_positions()
    level = {v: np.mean([s for key, s in discs.items() if v in key.split('/')]) for v in VERTEBRAE}
    column = interpolate.CubicSpline([np.mean([discs[l] for l in SEGMENTS[bone]]) for bone in COLUMN],
                                     [body.joint(bone) for bone in COLUMN], bc_type='natural')
    everything = np.concatenate([vertices for vertices, _ in placed.values()])
    pairs = []
    for v in VERTEBRAE:
        if f'vertebrae_{v}' not in placed: continue
        middle, there = vertebral_body(placed[f'vertebrae_{v}'][0]), column(level[v])
        if v[0] != 'C':
            behind = everything[(np.abs(everything[:, 2] - middle[2]) <= SLAB) & (np.abs(everything[:, 0] - middle[0]) <= BACK)]
            back = skin[(np.abs(skin[:, 2] - there[2]) <= SLAB) & (np.abs(skin[:, 0] - there[0]) <= MIDLINE)]
            thickness = np.mean([fats[f'fat_{v}_{degrees}'] for degrees in ('150', '180') if f'fat_{v}_{degrees}' in fats] or [0])
            there = there + [0, back[:, 1].min() + thickness + wall(v, 6) + middle[1] - behind[:, 1].min() - there[1], 0]
            print(f'  {v:>3} the body column {there[1] - column(level[v])[1]:+.0f} mm forward')
        pairs.append((middle, there))
    for side in ('left', 'right'):
        femur = placed.get(f'femur_{side}')
        if femur is None: continue
        pairs.append((head(femur[0])[0], leg_joint(body, f'thigh_{side[0]}', inward)))
        pairs.append((femur[0][femur[0][:, 2] < femur[0][:, 2].min() + CONDYLES].mean(0),
                      leg_joint(body, f'calf_{side[0]}', inward)))
    skull = placed['skull'][0]
    top = skull[np.argmax(skull[:, 2])]
    pairs.append((top, skin[np.argmax(skin[:, 2])] - [0, 0, scalp]))
    for side in ('left', 'right'):
        clavicle = placed.get(f'clavicula_{side}')
        if clavicle is None: continue
        across = np.abs(clavicle[0][:, 0])
        pairs.append((clavicle[0][across < across.min() + END].mean(0), body.joint(f'clavicle_{side[0]}')))
        pairs.append((clavicle[0][across > across.max() - END].mean(0), body.joint(f'scapula_{side[0]}')))
    return np.array([p for p, _ in pairs]), np.array([q for _, q in pairs])


def bent(points, sources, targets):
    """`points` turned, scaled and moved as one so that `sources` lie as near `targets` as they can, then each moved on
    as its nearest sources are still to go, weighed by how near they are, so each source lands on its target. The
    further a point is from its nearest source, the further it looks, so a bone between two sources bends evenly from
    one to the other rather than breaking where they are as far."""
    turn, scale, middle = similar(sources, targets)
    print(f'scaled by {scale:.3f}')
    placed = lambda p: scale * (p - sources.mean(0)) @ turn.T + middle
    still = targets - placed(sources)
    points = placed(points)
    moved = np.empty_like(points)
    for start in range(0, len(points), 100000):
        far = ((points[start:start + 100000, None] - placed(sources)[None]) ** 2).sum(2)
        nearest = far.min(1, keepdims=True)
        weights = np.exp(-(far - nearest) / (REACH ** 2 + nearest))
        moved[start:start + 100000] = points[start:start + 100000] + weights @ still / weights.sum(1, keepdims=True)
    return moved


def twelfth(around):
    """Which twelfth of the way round, from the front toward the left, each of `around`, toward the right and the
    front, lies in."""
    return (np.degrees(np.arctan2(-around[:, 0], around[:, 1])) % 360 // (360 / TURNS)).astype(int) % TURNS


def drawn(placed, column, factor):
    """The belly's organs, each point drawn toward the spine at its height, to `factor` of how far out it lay."""
    levels = sorted(column.values(), key=lambda centre: centre[2])
    heights = np.array([centre[2] for centre in levels])
    full, none = column[DRAWN][2], column[UNDRAWN][2]
    moved = {}
    for structure, (vertices, faces) in placed.items():
        if structure in VISCERA:
            z = vertices[:, 2]
            middle = np.stack([np.interp(z, heights, [centre[axis] for centre in levels]) for axis in (0, 1)], 1)
            by = 1 - (1 - factor) * np.clip((none - z) / (none - full), 0, 1)
            vertices = vertices.copy()
            vertices[:, :2] = middle + (vertices[:, :2] - middle) * by[:, None]
        moved[structure] = vertices, faces
    return moved


def shaped(skin, triangles, trunk, breasts, surface, points, column, fats, hips, told=True):
    """The skin moved out or in from the spine, by level and twelfth of the way round it, to where the outermost
    structure, the wall and the group's fat under the skin put it: at each vertebra, and at levels from the lowest
    down to the hip joints' middle by the lowest one's fat. Smoothly between levels and twelfths, to nothing over one
    level above the highest and `FADE` below the hip joints; only so far as a vertex is the trunk's, not an arm's, and
    a breast's never in. `surface` is the trunk's skin taken densely, `trunk` and `breasts` each vertex's share."""
    names = sorted((name for name in VERTEBRAE[FROM:] if name in column), key=lambda name: column[name][2])
    lowest = column[names[0]]
    count = max(int((lowest[2] - hips[2]) // (column[names[1]][2] - lowest[2])), 1)
    levels = [(f'{names[0]}-{k}', lowest + (hips - lowest) * k / count, names[0]) for k in range(count, 0, -1)]
    levels += [(name, column[name], name) for name in names]
    centres = np.array([centre for _, centre, _ in levels])
    heights = centres[:, 2]
    nearest = np.argmin(np.abs(points[:, 2][:, None] - heights[None]), 1)
    moves = np.full((len(levels), TURNS), np.nan)
    for i, (name, centre, by) in enumerate(levels):
        ring = surface[np.abs(surface[:, 2] - heights[i]) <= SLAB, :2] - centre[:2]
        held = points[(nearest == i) & (np.abs(points[:, 2] - heights[i]) <= 2 * SLAB), :2] - centre[:2]
        for part in range(TURNS):
            outline, deepest = ring[twelfth(ring) == part], held[twelfth(held) == part]
            thickness = fats.get(f'fat_{by}_{part * 360 // TURNS:03d}')
            if len(outline) and len(deepest) and thickness is not None:
                moves[i, part] = (np.percentile(np.linalg.norm(deepest, axis=1), OUTERMOST) + wall(name, part) + thickness
                                  - np.median(np.linalg.norm(outline, axis=1)))
        known = np.flatnonzero(np.isfinite(moves[i]))
        moves[i] = np.interp(np.arange(TURNS), known, moves[i, known], period=TURNS) if len(known) else 0
    for _ in range(DRAPE):
        moves = (np.roll(moves, 1, 1) + 2 * moves + np.roll(moves, -1, 1)) / 4
        moves[1:-1] = (moves[:-2] + 2 * moves[1:-1] + moves[2:]) / 4
    if told:
        print('the skin moved out, mm, from the front toward the left:')
        for (name, _, _), row in zip(levels, moves): print(f'  {name:>5} ' + ' '.join(f'{value:5.0f}' for value in row))
    heights = np.r_[hips[2] - FADE, heights, 2 * heights[-1] - heights[-2]]
    moves = np.vstack([np.zeros(TURNS), moves, np.zeros(TURNS)])
    centres = np.vstack([centres[:1], centres, centres[-1:]])[:, :2]
    z = skin[:, 2]
    middle = np.stack([np.interp(z, heights, centres[:, axis]) for axis in (0, 1)], 1)
    around = skin[:, :2] - middle
    turn = (np.degrees(np.arctan2(-around[:, 0], around[:, 1])) % 360) / (360 / TURNS) - 0.5
    first, share = np.floor(turn).astype(int) % TURNS, turn - np.floor(turn)
    below = np.clip(np.searchsorted(heights, z) - 1, 0, len(heights) - 2)
    up = np.clip((z - heights[below]) / (heights[below + 1] - heights[below]), 0, 1)
    by = lambda part: moves[below, part] * (1 - up) + moves[below + 1, part] * up
    move = (by(first) * (1 - share) + by((first + 1) % TURNS) * share) * trunk
    move = np.where(move < 0, move * (1 - breasts), move)
    moved = np.zeros_like(skin)
    moved[:, :2] = around / np.maximum(np.linalg.norm(around, axis=1, keepdims=True), 1e-9) * move[:, None]
    return skin + smoothed(moved, triangles, rounds(skin, triangles, EVEN))


def normals(points, triangles):
    """Each vertex's outward direction, its triangles' weighted by their areas."""
    corners = points[triangles]
    faces = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    found = np.zeros_like(points)
    for k in range(3): np.add.at(found, triangles[:, k], faces)
    return found / np.maximum(np.linalg.norm(found, axis=1, keepdims=True), 1e-9)


def padded(skin, triangles, trunk, arms, waist, hips, knees, below, round_arms):
    """Fat laid on the skin along its normals: `below` (front, side, back) from nothing at the waist to all of it at
    the hip joints, kept down a third of the thigh and to nothing at the knees, and `round_arms` round the upper arms."""
    z = skin[:, 2]
    height = np.interp(z, [knees, hips - (hips - knees) / 3, hips, waist], [0, 1, 1, 0], left=0, right=0)
    outward = normals(skin, triangles)
    across = outward[:, :2] / np.maximum(np.linalg.norm(outward[:, :2], axis=1, keepdims=True), 1e-9)
    front, side, back = below
    thickness = side * across[:, 0] ** 2 + np.where(across[:, 1] > 0, front, back) * across[:, 1] ** 2
    thickness = thickness * height * trunk + round_arms * arms
    return skin + smoothed(outward * thickness[:, None], triangles, rounds(skin, triangles, EVEN))


def blender(points):
    """Points in the medians' axes, in mm, as Blender has them: in metres, Z up, the figure facing -Y."""
    return np.stack([-points[:, 0], -points[:, 1], points[:, 2]], 1) / 1000


def fat(medians, sex, build, age):
    """The group's fat under the skin by vertebra and twelfth of the way round, its build's or, lacking it, anyone's."""
    found = {}
    for row in csv.DictReader(open(medians)):
        if row['source'] == 'ct' and row['structure'] == 'body' and row['sex'] == sex and row['build'] in (build, '') \
                and holds(row['ages'], age) and row['measure'].count('_') == 2:
            found.setdefault(row['measure'], {})[row['build']] = float(row['median'])
    return {measure: builds.get(build, builds.get('')) for measure, builds in found.items()}


def girth(points, z):
    """In cm, round the body at height `z` as a tape goes round it."""
    return spatial.ConvexHull(points[np.abs(points[:, 2] - z) <= 3, :2]).area / 10


def narrowest(surface, column):
    """The waist, in cm: the narrowest girth between L4 and T12."""
    return min(girth(surface, z) for z in np.arange(column['L4'][2], column['T12'][2], 5))


def checked(surface, sex, column, hips):
    """The body's waist to its height, and its fat as the US Navy's tape method estimates it from its girths."""
    height = np.ptp(surface[:, 2]) / 10
    waist = narrowest(surface, column)
    hip = max(girth(surface, z) for z in np.arange(hips[2] - 150, hips[2], 5))
    neck = girth(surface, column['C5'][2])
    inches = lambda cm: cm / 2.54
    fat = (163.205 * np.log10(inches(waist + hip - neck)) - 97.684 * np.log10(inches(height)) - 78.387 if sex == 'f'
           else 86.010 * np.log10(inches(waist - neck)) - 70.041 * np.log10(inches(height)) + 36.76)
    return f'waist {waist:.0f} cm, hips {hip:.0f} cm, neck {neck:.0f} cm; waist to height {waist / height:.2f}, fat {fat:.0f} %'


if __name__ == '__main__':
    shapes, medians, profile, glb, out, sex, build, age = sys.argv[1:9]
    age, kind = int(age), KINDS.get(build)
    build, strongest, waisted, hipped, round_arms = kind or ('' if build == 'any' else build, (), None, None, 0)
    placed, left = assembled(shapes, medians, sex, build, age)
    if kind:
        for strong in strongest:
            for structure, (vertices, faces) in assembled(shapes, medians, sex, strong, age)[0].items():
                if structure.startswith(MUSCLES) and structure in placed and volume(vertices, faces) > volume(*placed[structure]):
                    placed[structure] = vertices, faces
                    print(f'{structure} from the {strong} build')
    body = Atlas(glb)
    skin, triangles = body.part('Body')
    names = body.joints('Body')
    weights = body.attribute('Body', 'WEIGHTS_0').astype(float)
    joints = body.attribute('Body', 'JOINTS_0').astype(int)
    # The mesh is cut into pieces whose edges hold copies of one point; joined, the skin moves as one and does not tear.
    skin, one = np.unique(np.round(skin, 2), axis=0, return_inverse=True)
    one = one.ravel()
    triangles = one[triangles]
    share = lambda bones: np.bincount(one, (weights * np.array([name.startswith(bones) for name in names])[joints]).sum(1)
                                      / weights.sum(1), len(skin)) / np.bincount(one, minlength=len(skin))
    trunk, breasts = 1 - share(ARMS), share(('breast',))
    surface = lambda skin: sampled(skin, triangles[(trunk > 0.5)[triangles].all(1)], STEP)
    scalp = next(float(row['median']) for row in csv.DictReader(open(profile)) if row['measure'] == 'scalp_mm')
    fats = fat(medians, sex, build, age)
    inward = narrowed(placed, body)
    original = skin
    skin = skin - np.stack([np.sign(skin[:, 0]) * inward * share(LEGS), 0 * skin[:, 0], 0 * skin[:, 0]], 1)
    print(f'the legs moved {inward:.0f} mm in toward the midline')
    sources, targets = anchors(placed, body, surface(skin), scalp, fat(medians, sex, LEAN, age), inward)
    counts = np.cumsum([0] + [len(vertices) for vertices, _ in placed.values()])
    everything = bent(np.concatenate([vertices for vertices, _ in placed.values()]), sources, targets)
    placed = {structure: (everything[counts[i]:counts[i + 1]], faces) for i, (structure, (_, faces)) in enumerate(placed.items())}
    held = [v for v in VERTEBRAE if f'vertebrae_{v}' in placed]
    count = len(held)
    hips = (body.joint('thigh_l') + body.joint('thigh_r')) / 2
    before = original
    column = dict(zip(held, targets[:count]))
    together = lambda placed: np.concatenate([vertices for vertices, _ in placed.values()])
    reshaped = lambda placed, told=False: shaped(skin, triangles, trunk, breasts, surface(skin), together(placed), column,
                                                 fats, hips, told)
    if waisted:
        tall = np.ptp(surface(skin)[:, 2]) / 10
        ratio = lambda factor: narrowest(surface(reshaped(drawn(placed, column, factor))), column) / tall
        enough, short = 0.5, 1.0
        if ratio(short) <= waisted:
            enough = short
        else:
            for _ in range(8):
                middle = (enough + short) / 2
                enough, short = (middle, short) if ratio(middle) <= waisted else (enough, middle)
        placed = drawn(placed, column, enough)
        print(f'the belly\'s organs drawn in to {enough:.2f} of how far out they lay')
    skin = reshaped(placed, True)
    below = (0, 0, 0)
    if hipped:
        more, lean = fat(medians, sex, hipped, age), fat(medians, sex, LEAN, age)
        at = lambda *degrees: np.mean([more[f'fat_{LOWEST}_{d:03d}'] - lean[f'fat_{LOWEST}_{d:03d}'] for d in degrees])
        below = max(at(0), 0), max(at(90, 270), 0), max(at(180), 0)
        print(f'hips and thighs: {below[0]:.0f}, {below[1]:.0f} and {below[2]:.0f} mm more fat at the front, sides and back')
    if any(below) or round_arms:
        knees = (body.joint('calf_l')[2] + body.joint('calf_r')[2]) / 2
        skin = padded(skin, triangles, trunk, share(('upperarm',)), column['L3'][2], hips[2], knees, below, round_arms)
    spread = lambda points: np.linalg.norm(points[1:] - points[:-1], axis=1).sum()
    print(f'column {spread(sources[:count]):.0f} mm in the anatomy, {spread(targets[:count]):.0f} mm in the body; '
          f'hips {np.linalg.norm(sources[count] - sources[count + 2]):.0f} and {np.linalg.norm(targets[count] - targets[count + 2]):.0f} mm apart; '
          f'femurs {np.linalg.norm(sources[count] - sources[count + 1]):.0f} and {np.linalg.norm(targets[count] - targets[count + 1]):.0f} mm long')
    print(f'before: {checked(surface(before), sex, column, hips)}')
    print(f'now:    {checked(surface(skin), sex, column, hips)}')
    written(out, dict(placed, skin=(skin, triangles)))
    written(out.replace('.obj', '-before.obj'), dict(skin=(before, triangles)))
    print(f'written {out}; left out: {", ".join(left) or "none"}')
    if len(sys.argv) > 9:
        figures = sys.argv[9]
        kept = dict(np.load(figures)) if os.path.exists(figures) else {}
        made = blender(original)
        if 'made' in kept and np.abs(kept['made'] - made).max() > 1e-6:
            raise ValueError(f'{figures} was made from another body')
        kept.update(made=made, **{sys.argv[7]: blender(skin)})
        if sys.argv[7] == 'fit':
            back = surface(skin)
            levels = [v for v in held if v[0] != 'C']
            depth = [column[v][1] - back[(np.abs(back[:, 2] - column[v][2]) <= SLAB) & (np.abs(back[:, 0]) <= MIDLINE), 1].min()
                     for v in levels]
            kept.update(column_z=np.array([column[v][2] for v in levels]) / 1000, column_depth=np.array(depth) / 1000,
                        inward=np.array(inward / 1000))
        np.savez(figures, **kept)
        print(f'written {sys.argv[7]} into {figures}')
