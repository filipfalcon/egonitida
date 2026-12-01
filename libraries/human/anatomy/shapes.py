"""The median shape of every structure, by sex, by age and by build, in the same groups as `medians.py`.

anatomy/.venv/bin/python anatomy/shapes.py <out dir> <ct kept.csv> <ct dir> <mri kept.csv> <mri dir> [--jobs N]

Of each structure, the scan whose volume is nearest the median of everyone's, of scans holding all of it, is its
template: a mesh through the middle of its surface, if that mesh holds the scan's volume, or else the next nearest. A scan whose structure is under half or over twice that volume
holds a piece of it, or more than it, and is left out. The template is fitted to each person's surface, first turned
and moved onto it whole, then stretched onto it, then bent onto it, stiffly at first and freely at the end. The scanners' axes are the body's, so
the fitted mesh keeps its turn in the body, and only where it lies, its middle, is taken off. A group's median shape is
then the median of every vertex over the group, and every group's shape has the template's vertices and triangles, so
any two blend into each other.

Writes `<out>/<source>/<structure>.npz`, `faces` the template's triangles and for each group
`<sex>_<build or any>_<ages>` its vertices in millimetres from the structure's middle, and of a bone `<group>.cortex`
the median thickness, in mm, of its hard outer layer under each vertex, and `<out>/shapes.csv`, a row
per shape with the volume it holds beside the median volume of the same people, and the medians over them of how far,
in mm, the fit lies from the surface, and of the 95th percentile of how far the surface lies from the fit.

anatomy/.venv/bin/python anatomy/shapes.py ... --only <structure,structure> makes those alone. A structure already
written is passed over, so a run stopped halfway goes on where it stopped.
"""
import csv, os, sys
from concurrent import futures

import numpy as np
from scipy import ndimage, sparse, spatial
from scipy.sparse import csgraph
from skimage import measure

from medians import BANDS, BUILDS, ages, band, builds, measures, merged

# A template's cell, as a share of the side of a cube of the structure's median volume, and its bounds in mm.
CELL, FINEST, COARSEST = 1 / 20, 1.0, 4.0
# How far, in mm, a distance is measured; beyond it only its sign matters.
FAR = 10
RIGID, STRETCH, BENDS = 10, 10, 30
# A scan's structure further from the median volume than this many times either way is a piece of it or more than it.
APART = 2
# A template must hold its scan's volume to within this share: a scan of slices far apart has too few points for one.
# The scans nearest the median are tried in turn, this many at most.
HOLDS, TRIES = 0.1, 40
# Rounds of smoothing of each bend's moves at the first bend and at the last.
STIFF, FREE = 40, 2


def surface_of(source, arrays, structure):
    """Points on a structure's surface in millimetres, with their outward normals."""
    if source == 'ct':
        if f'{structure}.p' not in arrays: return None
        points, normals = arrays[f'{structure}.p'] / 10, arrays[f'{structure}.n'] / 127
    else:
        if f'{structure}.v' not in arrays: return None
        points, triangles = arrays[f'{structure}.v'].astype(np.float64), arrays[f'{structure}.f']
        faces = np.cross(points[triangles[:, 1]] - points[triangles[:, 0]], points[triangles[:, 2]] - points[triangles[:, 0]])
        normals = np.zeros_like(points)
        for corner in range(3): np.add.at(normals, triangles[:, corner], faces)
        normals /= np.linalg.norm(normals, axis=1, keepdims=True) + 1e-9
    # whichever way the scan's axes turned the triangles, normals point away from the middle on the whole
    if np.einsum('ij,ij->', normals, points - points.mean(0)) < 0: normals = -normals
    return points, normals


def distance(points, normals, axes):
    """The signed distance on the grid of `axes`, measured within `FAR` of the surface; a cell further is inside
    when the far cells around it are walled off from the grid's edge."""
    grid = np.stack(np.meshgrid(*axes, indexing='ij'), -1).reshape(-1, 3)
    reach, nearest = spatial.cKDTree(points).query(grid, k=4, distance_upper_bound=FAR)
    near = np.isfinite(reach[:, 0])
    held = np.isfinite(reach[near])
    found = np.where(held, nearest[near], 0)
    facing = np.einsum('ijk,ijk->ij', grid[near][:, None, :] - points[found], normals[found])
    signed = np.full(len(grid), float(FAR))
    signed[near] = np.where((facing * held).sum(1) > 0, 1, -1) * reach[near, 0]
    far = (~near).reshape([len(a) for a in axes])
    labels, _ = ndimage.label(far)
    edge = np.unique(np.concatenate([np.take(labels, end, axis).ravel() for axis in range(3) for end in (0, -1)]))
    signed[(far & ~np.isin(labels, edge)).ravel()] = -FAR
    return signed.reshape([len(a) for a in axes])


def template(points, normals, size_ml):
    """A mesh through the middle of a surface given as points, its largest piece."""
    cell = float(np.clip(np.cbrt(size_ml * 1000) * CELL, FINEST, COARSEST))
    low, high = points.min(0) - 2 * FAR, points.max(0) + 2 * FAR
    axes = [np.arange(a, b, cell) for a, b in zip(low, high)]
    vertices, triangles, _, _ = measure.marching_cubes(distance(points, normals, axes), 0, spacing=(cell,) * 3)
    vertices += low
    pieces = csgraph.connected_components(edges(triangles, len(vertices)))[1]
    largest = pieces == np.argmax(np.bincount(pieces))
    kept = largest[triangles].all(1)
    renumber = np.cumsum(largest) - 1
    return vertices[largest], renumber[triangles[kept]], cell


def edges(triangles, count):
    pairs = np.concatenate([triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]])
    return sparse.coo_matrix((np.ones(len(pairs)), (pairs[:, 0], pairs[:, 1])), shape=(count, count)).tocsr()


def smoother(triangles, count):
    """Each vertex's move replaced by the mean of its own and its neighbours'."""
    joined = edges(triangles, count)
    joined = ((joined + joined.T) > 0).astype(np.float64) + sparse.identity(count)
    return sparse.diags(1 / np.asarray(joined.sum(1)).ravel()) @ joined


def turned(a, b):
    """The turn and move that take points `a` nearest onto `b`."""
    middle_a, middle_b = a.mean(0), b.mean(0)
    u, _, vt = np.linalg.svd((a - middle_a).T @ (b - middle_b))
    flip = np.diag([1, 1, np.sign(np.linalg.det(vt.T @ u.T))])
    turn = vt.T @ flip @ u.T
    return turn, middle_b - turn @ middle_a


def pairs(fitted, points, tree):
    """Each vertex with its nearest point and each point with its nearest vertex, so neither side is left out."""
    nearest = spatial.cKDTree(fitted).query(points)[1]
    return np.concatenate([fitted, fitted[nearest]]), np.concatenate([points[tree.query(fitted)[1]], points])


def fit(vertices, smooth, points):
    """The template's vertices fitted to the surface `points`, the median distance from them to the surface, and
    the 95th percentile of the distance from the surface to them."""
    tree = spatial.cKDTree(points)
    fitted = vertices - vertices.mean(0) + points.mean(0)
    for _ in range(RIGID):
        turn, move = turned(*pairs(fitted, points, tree))
        fitted = fitted @ turn.T + move
    for _ in range(STRETCH):
        a, b = pairs(fitted, points, tree)
        solved = np.linalg.lstsq(np.hstack([a, np.ones((len(a), 1))]), b, rcond=None)[0]
        fitted = np.hstack([fitted, np.ones((len(fitted), 1))]) @ solved
    for bend in range(BENDS):
        toward = points[tree.query(fitted)[1]] - fitted
        nearest = spatial.cKDTree(fitted).query(points)[1]
        back, count = np.zeros_like(fitted), np.bincount(nearest, minlength=len(fitted))
        np.add.at(back, nearest, points - fitted[nearest])
        reached = count > 0
        toward[reached] = (toward[reached] + back[reached] / count[reached, None]) / 2
        for _ in range(int(round(STIFF + (FREE - STIFF) * bend / (BENDS - 1)))): toward = smooth @ toward
        fitted += toward
    missed = spatial.cKDTree(fitted).query(points)[0]
    return fitted, float(np.median(tree.query(fitted)[0])), float(np.percentile(missed, 95))


def volume(vertices, triangles):
    a, b, c = (vertices[triangles[:, corner]] for corner in range(3))
    return abs(np.einsum('ij,ij->', a, np.cross(b, c))) / 6000


def shape(job):
    source, folder, structure, who, built, sizes = job

    def load(image_id):
        with np.load(os.path.join(folder, f'{image_id}.npz')) as arrays:
            found = surface_of(source, arrays, structure)
            cortex = arrays[f'{structure}.cortex'] / 10 if f'{structure}.cortex' in arrays else None
        return (*found, cortex) if found is not None and len(found[0]) >= 8 else None

    middle = np.median([sizes[image_id] for image_id in who if image_id in sizes]) if sizes else 0
    held = sorted(image_id for image_id in who if image_id in sizes and middle / APART <= sizes[image_id] <= middle * APART)
    if len(held) < 20: return structure, [], {}
    for model in sorted(held, key=lambda image_id: abs(sizes[image_id] - middle))[:TRIES]:
        found = load(model)
        if found is None: continue
        vertices, triangles, cell = template(found[0], found[1], sizes[model])
        if abs(volume(vertices, triangles) / sizes[model] - 1) <= HOLDS: break
    else: return structure, [], {}
    smooth = smoother(triangles, len(vertices))
    fitted, gaps, misses, cortices = {}, {}, {}, {}
    for image_id in held:
        found = load(image_id)
        if found is None: continue
        points, _, cortex = found
        placed, gaps[image_id], misses[image_id] = fit(vertices, smooth, points)
        fitted[image_id] = (placed - points.mean(0)).astype(np.float32)
        if cortex is not None: cortices[image_id] = cortex[spatial.cKDTree(points).query(placed)[1]].astype(np.float16)
    names = [band(low) for low, _ in BANDS]
    rows, arrays = [], dict(faces=triangles.astype(np.int32))
    for sex in ('m', 'f'):
        for build in ('',) + (BUILDS if built else ()):
            groups = [(name, [image_id for image_id in fitted if who[image_id] == (sex, name)
                              and (not build or built.get(image_id) == build)]) for name in names]
            for span, group in merged(groups):
                median = np.median(np.stack([fitted[image_id] for image_id in group]), 0)
                key = f"{sex}_{build or 'any'}_{ages(span)}"
                arrays[key] = median
                if cortices: arrays[f'{key}.cortex'] = np.median(np.stack([cortices[image_id] for image_id in group]).astype(np.float32), 0).astype(np.float16)
                rows.append(dict(source=source, structure=structure, sex=sex, build=build, ages=ages(span), people=len(group),
                                 vertices=len(vertices), cell_mm=round(cell, 2), shape_ml=round(volume(median, triangles), 3),
                                 median_ml=round(float(np.median([sizes[image_id] for image_id in group])), 3),
                                 gap_mm=round(float(np.median([gaps[image_id] for image_id in group])), 2),
                                 miss_mm=round(float(np.median([misses[image_id] for image_id in group])), 2)))
    return structure, rows, arrays


if __name__ == '__main__':
    out, sources = sys.argv[1], dict(ct=sys.argv[2:4], mri=sys.argv[4:6])
    jobs = int(sys.argv[sys.argv.index('--jobs') + 1]) if '--jobs' in sys.argv else 4
    only = sys.argv[sys.argv.index('--only') + 1].split(',') if '--only' in sys.argv else None
    path = os.path.join(out, 'shapes.csv')
    columns = ['source', 'structure', 'sex', 'build', 'ages', 'people', 'vertices', 'cell_mm', 'shape_ml', 'median_ml', 'gap_mm', 'miss_mm']
    if not os.path.exists(path):
        os.makedirs(out, exist_ok=True)
        with open(path, 'w', newline='') as file: csv.DictWriter(file, columns).writeheader()
    for source, (kept, folder) in sources.items():
        who, values, share = measures(source, kept, folder)
        built = builds(who, share)
        os.makedirs(os.path.join(out, source), exist_ok=True)
        work = [(source, folder, structure, who, built, taken) for (structure, measure), taken in sorted(values.items(), key=lambda item: -len(item[1]))
                if measure == 'volume_ml' and structure != 'body' and (only is None or structure in only)
                and not os.path.exists(os.path.join(out, source, f'{structure}.npz'))]
        # a worker the system kills for memory breaks this pool and stops the run, where `multiprocessing.Pool` waits forever
        with futures.ProcessPoolExecutor(jobs, max_tasks_per_child=1) as pool:
            for structure, rows, arrays in (done.result() for done in futures.as_completed([pool.submit(shape, job) for job in work])):
                if rows: np.savez_compressed(os.path.join(out, source, f'{structure}.npz'), **arrays)
                with open(path, 'a', newline='') as file: csv.DictWriter(file, columns).writerows(rows)
                print(f'{source} {structure}: {len(rows)} shapes', flush=True)
    print(f'written {path}')
