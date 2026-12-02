"""The median shape of a tube too thin for `shapes.py`: a vessel or the spinal cord, made round along its median path.

anatomy/.venv/bin/python anatomy/tubes.py <shapes dir>

A thin tube's fitted meshes lie a little turned about its length from one person to the next, so the median of each
vertex keeps the tube's path but loses its thickness, down to a twentieth of its volume. Of each of its shapes in
`<shapes dir>/<source>/<structure>.npz`, the path is taken, from one end of the mesh to the other through the middle of
its vertices, and smoothed over twice the tube's radius, as a vessel bends no sharper than about its own thickness; a round tube is laid along it, as thick as holds the group's median volume over the path's length.
Its ends are flat. Every group's tube has as many rings and sides, from its upper end down, so any two blend into each
other as before. The file is written over, and the tube's rows of `<shapes dir>/shapes.csv` take the volume it holds.

A scan seldom holds the whole spinal cord, so its path is as long as the scans' and its thickness theirs: a path of the
whole cord is the body's to give it.
"""
import csv, os, sys

import numpy as np
from scipy import ndimage, sparse, spatial
from scipy.sparse import csgraph

TUBES = dict(ct=('common_carotid_artery_left', 'common_carotid_artery_right', 'spinal_cord', 'iliac_artery_left', 'iliac_artery_right'))
RINGS, SIDES = 128, 16
# The shortest walk across a thin crumpled mesh zigzags from side to side: it is smoothed over this many mm, then
# drawn into the middle of the vertices nearest each of its points this many times, smoothed over this many mm each time.
ZIGZAG, ROUNDS, SETTLE = 20, 10, 5
# The path is smoothed over this many of the tube's radii either way.
SMOOTH = 2


def path(vertices, faces):
    """The points, from the upper end down, through the middle of the vertices from one end of the mesh to the other."""
    a, b = np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]).T
    graph = sparse.coo_matrix((np.linalg.norm(vertices[a] - vertices[b], axis=1), (a, b)), shape=(len(vertices),) * 2).tocsr()
    reached = csgraph.dijkstra(graph, directed=False, indices=0)
    start = int(np.argmax(np.where(np.isfinite(reached), reached, -1)))
    reached, before = csgraph.dijkstra(graph, directed=False, indices=start, return_predecessors=True)
    end = int(np.argmax(np.where(np.isfinite(reached), reached, -1)))
    walk = [end]
    while walk[-1] != start: walk.append(int(before[walk[-1]]))
    points, length = evenly(vertices[walk])
    points, length = evenly(ndimage.gaussian_filter1d(points, ZIGZAG / (length / (RINGS - 1)), axis=0, mode='nearest'))
    for _ in range(ROUNDS):
        rings = spatial.cKDTree(points).query(vertices)[1]
        count = np.bincount(rings, minlength=RINGS)
        held = count > 0
        points[held] = np.stack([np.bincount(rings, vertices[:, axis], RINGS)[held] for axis in range(3)], 1) / count[held, None]
        points, length = evenly(ndimage.gaussian_filter1d(points, SETTLE / (length / (RINGS - 1)), axis=0, mode='nearest'))
    # drawing in pulls the ends in, so each is carried on straight as far as the furthest vertex past it
    rings = spatial.cKDTree(points).query(vertices)[1]
    ends = []
    for end, inner in ((0, 1), (RINGS - 1, RINGS - 2)):
        onward = points[end] - points[inner]
        onward /= np.linalg.norm(onward)
        ends.append(points[end] + max(float(((vertices[rings == end] - points[end]) @ onward).max()), 0) * onward)
    points, length = evenly(np.concatenate([ends[:1], points, ends[1:]]))
    if points[0, 2] < points[-1, 2]: points = points[::-1]
    return points, length


def evenly(points):
    """`RINGS` points as far apart along `points` as each other, and the length along them."""
    along = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))])
    even = np.linspace(0, along[-1], RINGS)
    return np.stack([np.interp(even, along, points[:, axis]) for axis in range(3)], 1), float(along[-1])


def thick(volume_ml, length):
    """The radius of a tube of `SIDES` sides holding `volume_ml` over `length` in mm."""
    return np.sqrt(volume_ml * 1000 / (length * SIDES / 2 * np.sin(2 * np.pi / SIDES)))


def smoothed(points, length, volume_ml):
    """The path smoothed over `SMOOTH` radii of the tube it carries, and that radius, taken again of the shorter path."""
    spacing = length / (RINGS - 1)
    points, length = evenly(ndimage.gaussian_filter1d(points, SMOOTH * thick(volume_ml, length) / spacing, axis=0, mode='nearest'))
    return points, thick(volume_ml, length)


def tube(points, radius):
    """A round tube of `radius` along `points`, its rings turned along with the path, its ends closed."""
    tangents = np.gradient(points, axis=0)
    tangents /= np.linalg.norm(tangents, axis=1, keepdims=True)
    across = np.cross(tangents[0], [1.0, 0, 0] if abs(tangents[0, 0]) < 0.9 else [0, 1.0, 0])
    normals = [across / np.linalg.norm(across)]
    for tangent in tangents[1:]:
        normal = normals[-1] - normals[-1] @ tangent * tangent
        normals.append(normal / np.linalg.norm(normal))
    normals = np.array(normals)
    binormals = np.cross(tangents, normals)
    turns = np.linspace(0, 2 * np.pi, SIDES, endpoint=False)
    rings = points[:, None] + radius * (np.cos(turns)[None, :, None] * normals[:, None] + np.sin(turns)[None, :, None] * binormals[:, None])
    vertices = np.concatenate([rings.reshape(-1, 3), points[[0, -1]]])
    ring, side = np.meshgrid(np.arange(RINGS - 1), np.arange(SIDES), indexing='ij')
    here, next_side = ring * SIDES + side, ring * SIDES + (side + 1) % SIDES
    quads = np.stack([here, next_side, next_side + SIDES, here + SIDES], -1).reshape(-1, 4)
    top, bottom = RINGS * SIDES, RINGS * SIDES + 1
    first, last = np.arange(SIDES), (RINGS - 1) * SIDES + np.arange(SIDES)
    faces = np.concatenate([quads[:, [0, 1, 2]], quads[:, [0, 2, 3]],
                            np.stack([np.full(SIDES, top), np.roll(first, -1), first], 1),
                            np.stack([np.full(SIDES, bottom), last, np.roll(last, -1)], 1)])
    return vertices, faces


def signed(vertices, faces):
    a, b, c = (vertices[faces[:, corner]] for corner in range(3))
    return np.einsum('ij,ij->', a, np.cross(b, c)) / 6000


if __name__ == '__main__':
    out = sys.argv[1]
    listed = os.path.join(out, 'shapes.csv')
    rows = list(csv.DictReader(open(listed)))
    columns = list(rows[0])
    for source, structures in TUBES.items():
        for structure in structures:
            file = os.path.join(out, source, f'{structure}.npz')
            arrays = dict(np.load(file))
            made, faces = {}, None
            for row in rows:
                if (row['source'], row['structure']) != (source, structure): continue
                key = f"{row['sex']}_{row['build'] or 'any'}_{row['ages']}"
                made[key], faces = tube(*smoothed(*path(arrays[key], arrays['faces']), float(row['median_ml'])))
                row['vertices'] = len(made[key])
            if signed(next(iter(made.values())), faces) < 0: faces = faces[:, ::-1]
            for row in rows:
                if (row['source'], row['structure']) != (source, structure): continue
                key = f"{row['sex']}_{row['build'] or 'any'}_{row['ages']}"
                row['shape_ml'] = round(float(signed(made[key], faces)), 3)
            np.savez_compressed(file, faces=faces.astype(np.int32), **{key: vertices.astype(np.float32) for key, vertices in made.items()})
            print(f'{source} {structure}: {len(made)} tubes', flush=True)
    with open(listed, 'w', newline='') as file:
        writer = csv.DictWriter(file, columns)
        writer.writeheader()
        writer.writerows(rows)
    print(f'written {listed}')
