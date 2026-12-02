"""The HRA's whole-body atlas of a woman or a man, its parts in the medians' axes.

The atlas is a glTF binary of the Visible Human's organs, `3d-vh-f-united.glb` and `3d-vh-m-united.glb`, in metres,
up as Y grows, ahead as Z grows and toward the left as X grows. The medians' axes are millimetres toward the right as x
grows, ahead as y grows and up as z grows.
"""
import json, re, struct

import numpy as np
from scipy import ndimage, sparse
from skimage import measure

# A solid's cell, in mm; how many cells its parts' gaps are sealed by before its outside is found; and how much finer
# than the side of a cube of its volume its surface is, in cells at most `COARSEST`.
CELL, SEAL, FINENESS, COARSEST = 1.0, 2, 40, 3
# How far, in mm, a solid's surface is smoothed over to rid it of the cells' stairs; and how many rounds of Taubin's
# smoothing reach as far as an edge, as each takes off little.
STAIRS, ROUND = 2.0, 10
KINDS = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
SIZES = dict(SCALAR=1, VEC2=2, VEC3=3, VEC4=4, MAT4=16)


def turned(rotation):
    x, y, z, w = rotation
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


def local(node):
    if 'matrix' in node: return np.array(node['matrix']).reshape(4, 4).T
    matrix = np.eye(4)
    matrix[:3, :3] = turned(node.get('rotation', (0, 0, 0, 1))) * node.get('scale', (1, 1, 1))
    matrix[:3, 3] = node.get('translation', (0, 0, 0))
    return matrix


class Atlas:
    def __init__(self, path):
        data = open(path, 'rb').read()
        length = struct.unpack('<I', data[12:16])[0]
        self.gltf = json.loads(data[20:20 + length])
        self.binary = data[28 + length:]
        self.places, self.nodes = {}, {}
        stack = [(node, np.eye(4)) for node in self.gltf['scenes'][0]['nodes']]
        while stack:
            index, above = stack.pop()
            node = self.gltf['nodes'][index]
            matrix = above @ local(node)
            self.nodes[node.get('name', str(index))] = matrix
            if 'mesh' in node: self.places[self.gltf['meshes'][node['mesh']]['name']] = (node['mesh'], matrix)
            stack += [(child, matrix) for child in node.get('children', ())]

    def read(self, index):
        accessor = self.gltf['accessors'][index]
        view = self.gltf['bufferViews'][accessor['bufferView']]
        kind, size, count = KINDS[accessor['componentType']], SIZES[accessor['type']], accessor['count']
        start = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
        stride = view.get('byteStride', 0) or np.dtype(kind).itemsize * size
        rows = np.ndarray((count, stride // np.dtype(kind).itemsize), kind, self.binary, start)
        return rows[:, :size].copy()

    def part(self, name):
        """The vertices, in the medians' axes, and the triangles of the mesh called `name`."""
        index, matrix = self.places[name]
        vertices, triangles = [], []
        for primitive in self.gltf['meshes'][index]['primitives']:
            points = self.read(primitive['attributes']['POSITION']).astype(float)
            faces = self.read(primitive['indices']).reshape(-1, 3).astype(np.int64) if 'indices' in primitive else np.arange(len(points)).reshape(-1, 3)
            triangles.append(faces + sum(len(v) for v in vertices))
            vertices.append(points)
        points = np.concatenate(vertices) @ matrix[:3, :3].T + matrix[:3, 3]
        return turned_to_medians(points), np.concatenate(triangles)

    def attribute(self, name, attribute):
        """The vertex attribute `attribute` of the mesh called `name`, in the order `part` gives its vertices."""
        return np.concatenate([self.read(primitive['attributes'][attribute])
                               for primitive in self.gltf['meshes'][self.places[name][0]]['primitives']])

    def joint(self, name):
        """Where the node called `name` stands, in the medians' axes."""
        return turned_to_medians(self.nodes[name][:3, 3][None])[0]

    def joints(self, name):
        """The names of the bones the mesh called `name` is skinned to, in the order its `JOINTS_0` counts them."""
        node = next(node for node in self.gltf['nodes'] if node.get('mesh') == self.places[name][0])
        return [self.gltf['nodes'][index]['name'] for index in self.gltf['skins'][node['skin']]['joints']]

    def named(self, pattern):
        """The names of the parts `pattern` finds, the atlas's `VH_F_` or `VH_M_` left off."""
        return sorted(name for name in self.places if re.search(pattern, name[5:]))

    def solid(self, names, close=SEAL, across=()):
        """The parts called `names` as one solid: its surface's vertices and triangles, and its volume in ml.

        Many parts are a thin skin or a hollow shell, or have holes another part fills, so they are drawn into cells,
        sealed, and everything the outside does not reach is inside. A hollow part open at its ends, a long bone, a
        vessel, a chamber of the heart or the bowel, is filled too where a slice across it rings it round, the slices
        lying across each axis of `across`. Gaps narrower than twice `close` cells are closed, cavities filled, and
        only the largest piece kept, its surface smoothed over `STAIRS` mm."""
        parts = [self.part(name) for name in names]
        vertices = np.concatenate([part[0] for part in parts])
        triangles = np.concatenate([part[1] + sum(len(other[0]) for other in parts[:i]) for i, part in enumerate(parts)])
        pad = max(SEAL, close) + 3
        low = vertices.min(0) - pad * CELL
        wall = np.zeros(np.ceil((vertices.max(0) + pad * CELL - low) / CELL).astype(int) + 1, bool)
        wall[tuple(np.floor((sampled(vertices, triangles, CELL / 3) - low) / CELL).astype(int).T)] = True
        labels, _ = ndimage.label(~ndimage.binary_dilation(wall, iterations=SEAL))
        inside = ndimage.binary_erosion(labels != labels[0, 0, 0], iterations=SEAL, border_value=0) | wall
        if across:
            sealed = ndimage.binary_dilation(inside, iterations=SEAL)
            for axis in across:
                slices = np.stack([ndimage.binary_fill_holes(cut) for cut in np.moveaxis(sealed, axis, 0)], axis)
                inside |= ndimage.binary_erosion(slices, iterations=SEAL, border_value=0)
        inside = ndimage.binary_closing(inside, ndimage.generate_binary_structure(3, 1), iterations=close)
        labels, _ = ndimage.label(ndimage.binary_fill_holes(inside))
        inside = labels == np.argmax(np.bincount(labels.ravel())[1:]) + 1
        size = inside.sum() * CELL ** 3
        step = int(np.clip(round(size ** (1 / 3) / FINENESS / CELL), 1, COARSEST))
        points, faces, _, _ = measure.marching_cubes(ndimage.gaussian_filter(inside.astype(float), 0.7), 0.5, step_size=step)
        points = points * CELL + low
        return smoothed(points, faces, rounds(points, faces, STAIRS)), faces, size / 1000


def rounds(vertices, triangles, reach):
    """How many rounds of `smoothed` reach `reach` mm over a mesh of these edges: as many as `ROUND` times the square of
    how many edges long `reach` is."""
    edge = np.linalg.norm(vertices[triangles[:, 0]] - vertices[triangles[:, 1]], axis=1).mean()
    return int(np.ceil(ROUND * (reach / edge) ** 2))


def smoothed(vertices, triangles, count):
    """`vertices` each made more like their neighbours `count` times, by Taubin's rule, which does not shrink them."""
    a, b = np.concatenate([triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]]).T
    near = sparse.coo_matrix((np.ones(len(a) * 2), (np.r_[a, b], np.r_[b, a])), shape=(len(vertices),) * 2).tocsr()
    near.data[:] = 1
    near = sparse.diags(1 / np.asarray(near.sum(1)).ravel()) @ near
    for _ in range(count):
        for step in (0.5, -0.53):
            vertices = vertices + step * (near @ vertices - vertices)
    return vertices


def turned_to_medians(points):
    """glTF's points, in metres, Y up and facing +Z, in mm toward the right, the front and up."""
    return np.stack([-points[:, 0], points[:, 2], points[:, 1]], 1) * 1000


def similar(a, b):
    """The turn, scale and middle that best carry points `a` onto `b`: `scale * (a - a.mean(0)) @ turn.T + middle`."""
    ma, mb = a.mean(0), b.mean(0)
    u, s, vt = np.linalg.svd((b - mb).T @ (a - ma))
    d = np.sign(np.linalg.det(u @ vt))
    turn = u @ np.diag([1, 1, d]) @ vt
    return turn, (s * [1, 1, d]).sum() / ((a - ma) ** 2).sum(), mb


def ball(points):
    """The middle and radius of the sphere nearest `points`."""
    solved = np.linalg.lstsq(np.c_[2 * points, np.ones(len(points))], (points ** 2).sum(1), rcond=None)[0]
    return solved[:3], float(np.sqrt(solved[3] + solved[:3] @ solved[:3]))


def head(vertices):
    """The middle and radius of a femur's head: the ball atop its half nearer the body's middle, with its neck left off."""
    medial = vertices[:, 0] * -np.sign(vertices[:, 0].mean()) > -abs(vertices[:, 0].mean())
    top = vertices[medial][np.argmax(vertices[medial, 2])]
    middle, radius = ball(vertices[np.linalg.norm(vertices - top, axis=1) < 30])
    for _ in range(10):
        near = np.abs(np.linalg.norm(vertices - middle, axis=1) - radius) < radius * 0.15
        middle, radius = ball(vertices[near & (vertices[:, 2] > middle[2] - radius * 0.3)])
    return middle, radius


def sampled(vertices, triangles, step):
    """Points over every triangle, no further apart than `step`."""
    a, b, c = (vertices[triangles[:, corner]] for corner in range(3))
    sides = np.max([np.linalg.norm(b - a, axis=1), np.linalg.norm(c - a, axis=1), np.linalg.norm(c - b, axis=1)], 0)
    cuts = np.maximum(np.ceil(sides / step), 1).astype(int)
    points = []
    for cut in np.unique(cuts):
        held = cuts == cut
        i, j = np.meshgrid(np.arange(cut + 1), np.arange(cut + 1), indexing='ij')
        inner = i + j <= cut
        u, v = (i[inner] / cut)[None, :, None], (j[inner] / cut)[None, :, None]
        points.append((a[held, None] * (1 - u - v) + b[held, None] * u + c[held, None] * v).reshape(-1, 3))
    return np.concatenate(points)
