"""The medians of every measure `surfaces.py` and `ct.py` wrote, by sex, by age and by build.

anatomy/.venv/bin/python anatomy/medians.py <out.csv> <ct kept.csv> <ct dir> <mri kept.csv> <mri dir>

Build is the fat's share of the body's cross-section at the third lumbar vertebra, split at its thirds for each sex
into slight, middling and heavy; it is known only of CT scans reaching that vertebra, so MRI is by sex and age alone,
and every group also has its median of everyone, `build` empty. A group of fewer than 20 people is merged with the age
band beside it, the smaller one, until it has 20; one that has not even with every age is left out.

A structure's size is taken only where the scan holds all of it. The fat under the skin is taken by where on the body
it lies, by the nearest vertebra, the hip bones and the thigh bones, front and back apart in the trunk so that no arm
lying beside it is counted. It is taken too by vertebra and twelfths of the way round the trunk, `fat_<vertebra>_<degrees>`
from the front toward the left, where at the chest's and belly's sides an arm lying against it is counted with it.

Of CT, each structure's middle is taken from the first lumbar vertebra's, `from_L1_x`, `_y` and `_z`, in mm toward the
right, the front and up, of scans holding all of both, so a group's structures can be put together into one body.

Writes `<out.csv>`, a row per source, structure, measure, sex, build and ages: how many people and their median.
"""
import csv, glob, os, sys

import numpy as np

ADULT = 25
BANDS = ((25, 35), (35, 50), (50, 65), (65, 200))
BUILDS = ('slight', 'middling', 'heavy')
FEWEST = 20
SIZES = ('volume_ml', 'width', 'depth', 'height')
DENSITY = ('hu10', 'hu50', 'hu90', 'cortex50')
# How far, in mm, a point of the outline may be from the nearest vertebra's middle along the body and still be by it.
NEAR = 30
# A normal more forward or back than this is the trunk's front or back, not its side.
FACING = 0.7
REGION = dict(C='neck', T='chest', L='belly')
# Parts of a turn round the trunk the fat is taken by at each vertebra.
TURNS = 12


def band(age):
    return next(f'{low}-{high - 1}' if high < 200 else f'{low}+' for low, high in BANDS if low <= age < high)


def people(kept):
    rows = csv.DictReader(open(kept), delimiter=';')
    return {row['image_id']: (row['gender'], band(float(row['age']))) for row in rows
            if row['gender'] in ('m', 'f') and float(row['age']) >= ADULT}


def extent(arrays, structure):
    if f'{structure}.p' not in arrays: return None
    z = arrays[f'{structure}.p'][:, 2] / 10
    return z.min(), z.max()


def fat(rows, arrays):
    """The median fat under the skin of each part of the body the scan holds."""
    if 'body.fat' not in arrays: return {}
    points, normals, thickness = arrays['body.p'] / 10, arrays['body.n'] / 127, arrays['body.fat'] / 10
    z = points[:, 2]
    vertebrae = [(row['structure'].split('_')[1], float(row['z'])) for row in rows if row['structure'].startswith('vertebrae_')]
    region = np.full(len(points), '', object)
    if vertebrae:
        levels = np.array([level for _, level in vertebrae])
        nearest = np.argmin(np.abs(z[:, None] - levels[None, :]), 1)
        close = np.abs(z - levels[nearest]) <= NEAR
        names = np.array([REGION.get(name[0], '') for name, _ in vertebrae], object)
        region[close] = names[nearest[close]]
        top = dict(vertebrae).get('C1')
        if top is not None: region[z > top + NEAR] = 'head'
    hip = [extent(arrays, f'hip_{side}') for side in ('left', 'right')]
    hip = [span for span in hip if span]
    if hip:
        low, high = min(span[0] for span in hip), max(span[1] for span in hip)
        lowest = dict(vertebrae).get('L5')
        pelvis = (z >= low) & (z <= high) & ((z < lowest) if lowest is not None else True)
        region[pelvis] = 'pelvis'
        femur = [extent(arrays, f'femur_{side}') for side in ('left', 'right')]
        femur = [span for span in femur if span]
        if femur: region[(z < low) & (z >= min(span[0] for span in femur))] = 'thighs'
    facing = normals[:, 1]
    trunk = np.isin(region, ('chest', 'belly', 'pelvis'))
    region[trunk & (facing > FACING)] = region[trunk & (facing > FACING)] + '_front'
    region[trunk & (facing < -FACING)] = region[trunk & (facing < -FACING)] + '_back'
    region[trunk & (np.abs(facing) <= FACING)] = ''
    return {f'fat_{name}': float(np.median(thickness[region == name])) for name in set(region) - {''}
            if (region == name).sum() >= 10}


def around(rows, arrays):
    """The median fat under the skin by vertebra and by the way round the trunk, in `TURNS` from the front toward the
    left, about the middle of the outline at that vertebra."""
    if 'body.fat' not in arrays: return {}
    points, thickness = arrays['body.p'] / 10, arrays['body.fat'] / 10
    vertebrae = {row['structure'].split('_')[1]: float(row['z']) for row in rows if row['structure'].startswith('vertebrae_')}
    if not vertebrae: return {}
    names = list(vertebrae)
    levels = np.array([vertebrae[name] for name in names])
    nearest = np.argmin(np.abs(points[:, 2][:, None] - levels[None, :]), 1)
    close = np.abs(points[:, 2] - levels[nearest]) <= NEAR / 2
    found = {}
    for i, name in enumerate(names):
        at = close & (nearest == i)
        if at.sum() < TURNS * 4: continue
        middle = points[at, :2].mean(0)
        right, forward = (points[at, :2] - middle).T
        turn = (np.degrees(np.arctan2(-right, forward)) % 360 // (360 / TURNS)).astype(int)
        for part in range(TURNS):
            held = thickness[at][turn == part]
            if len(held) >= 3: found[f'fat_{name}_{part * 360 // TURNS:03d}'] = float(np.median(held))
    return found


def placed(rows):
    """Each structure's middle from the first lumbar vertebra's, in mm toward the right, the front and up, of scans
    holding all of both."""
    whole = {row['structure']: row for row in rows if not int(row['cut']) and row['structure'] != 'body'}
    if 'vertebrae_L1' not in whole: return {}
    origin = [float(whole['vertebrae_L1'][axis]) for axis in 'xyz']
    return {(structure, f'from_L1_{axis}'): float(row[axis]) - origin[i]
            for structure, row in whole.items() for i, axis in enumerate('xyz')}


def measures(source, kept, folder):
    """Every person's every measure: (structure, measure) -> {image_id: value}, and the CT's build share."""
    who = people(kept)
    values, share = {}, {}
    for path in sorted(glob.glob(os.path.join(folder, '*.csv'))):
        image_id = os.path.basename(path).removesuffix('.csv')
        if image_id not in who: continue
        rows = list(csv.DictReader(open(path)))
        for row in rows:
            structure = row['structure']
            if 'cyst' in structure: continue
            taken = [] if int(row['cut']) else list(SIZES)
            if source == 'ct': taken += DENSITY
            for measure in taken:
                if row.get(measure, '') not in ('', 'nan'): values.setdefault((structure, measure), {})[image_id] = float(row[measure])
            if structure == 'body' and row.get('l3_fat_share'): share[image_id] = float(row['l3_fat_share'])
        if source == 'ct':
            arrays = np.load(path.removesuffix('.csv') + '.npz')
            for measure, value in (fat(rows, arrays) | around(rows, arrays)).items(): values.setdefault(('body', measure), {})[image_id] = value
            for key, value in placed(rows).items(): values.setdefault(key, {})[image_id] = value
    if share: values[('body', 'l3_fat_share')] = dict(share)
    return who, values, share


def builds(who, share):
    """Each person whose build is known, by the thirds of their sex's shares."""
    built = {}
    for sex in ('m', 'f'):
        shares = {image_id: value for image_id, value in share.items() if who[image_id][0] == sex}
        if not shares: continue
        thirds = np.percentile(list(shares.values()), (100 / 3, 200 / 3))
        print(f'{sex} build thirds at L3 fat share {thirds[0]:.3f} {thirds[1]:.3f} of {len(shares)}')
        for image_id, value in shares.items(): built[image_id] = BUILDS[int(np.searchsorted(thirds, value))]
    return built


def merged(groups):
    """Age bands in order, each a list of values, joined to the smaller neighbour while any has too few."""
    spans = [([name], list(values)) for name, values in groups]
    while len(spans) > 1 and min(len(values) for _, values in spans) < FEWEST:
        i = min(range(len(spans)), key=lambda i: len(spans[i][1]))
        sides = [j for j in (i - 1, i + 1) if 0 <= j < len(spans)]
        j = min(sides, key=lambda j: len(spans[j][1]))
        a, b = sorted((i, j))
        spans[a:b + 1] = [(spans[a][0] + spans[b][0], spans[a][1] + spans[b][1])]
    return [(names, values) for names, values in spans if len(values) >= FEWEST]


def ages(names):
    first, last = names[0], names[-1]
    return first if len(names) == 1 else f"{first.split('-')[0]}-{last.split('-')[-1]}" if not last.endswith('+') else f"{first.split('-')[0]}+"


if __name__ == '__main__':
    out, sources = sys.argv[1], dict(ct=sys.argv[2:4], mri=sys.argv[4:6])
    names = [band(low) for low, _ in BANDS]
    with open(out, 'w', newline='') as file:
        writer = csv.writer(file)
        writer.writerow(['source', 'structure', 'measure', 'sex', 'build', 'ages', 'people', 'median'])
        for source, (kept, folder) in sources.items():
            who, values, share = measures(source, kept, folder)
            built = builds(who, share)
            for (structure, measure), taken in sorted(values.items()):
                for sex in ('m', 'f'):
                    for build in ('',) + (BUILDS if built else ()):
                        groups = [(name, [value for image_id, value in taken.items() if who[image_id] == (sex, name)
                                          and (not build or built.get(image_id) == build)]) for name in names]
                        for span, group in merged(groups):
                            writer.writerow([source, structure, measure, sex, build, ages(span), len(group),
                                             round(float(np.median(group)), 3)])
    print(f'written {out}')
