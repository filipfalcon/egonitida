"""One group's median shapes put together into one body, to be looked over.

anatomy/.venv/bin/python anatomy/assemble.py <shapes dir> <medians.csv> <out.obj> <m|f> <build or any> <age>

Takes each CT structure's shape of the group holding `<age>`, the atlas's fitted by `organs.py` where there is one, and
puts it where its middle lies from the first lumbar vertebra's by the same group's medians. Where the group holds no such
median, it is placed by those of its sex and age whatever their build, as far from the nearest structure placed both ways
as they put it; a structure with no shape or no place is named and left out, as is a long bone the scans cut (`CUT`). A
femur fitted by `organs.py` carries its head's middle instead: it goes where the atlas's hip bone, laid onto the body's,
holds its socket, turned as the atlas holds it to that hip bone.
Writes a Wavefront OBJ in metres, an object per structure, Y up and the body facing +Z, which Blender imports facing
the front view.
"""
import csv, os, sys

import numpy as np
from scipy import spatial

from atlas import similar

# How many rounds lay the atlas's hip bone onto the body's to find its socket.
ROUNDS = 40
# Long bones the scans cut off where they happen to end: the middle of what they hold says little of where the bone is.
CUT = ('femur_left', 'femur_right', 'humerus_left', 'humerus_right')


def holds(ages, age):
    low, _, high = ages.rstrip('+').partition('-')
    return int(low) <= age and (ages.endswith('+') or age <= int(high))


def assembled(shapes, medians, sex, build, age):
    """Each structure's vertices in mm from L1, toward the right, the front and up, and its triangles; and the names of
    those left out. `build` is `''` for any."""
    found = {}
    for row in csv.DictReader(open(medians)):
        if row['source'] == 'ct' and row['measure'].startswith('from_L1_') and row['sex'] == sex and row['build'] in (build, '') and holds(row['ages'], age):
            found.setdefault((row['structure'], row['measure'][-1]), {})[row['build']] = float(row['median'])
    fine, coarse = {}, {}
    for (structure, axis), builds in found.items():
        if structure in CUT: continue
        if build in builds: fine.setdefault(structure, {})[axis] = builds[build]
        if '' in builds: coarse.setdefault(structure, {})[axis] = builds['']
    where = {structure: dict(axes) for structure, axes in fine.items()}
    for structure, axes in coarse.items():
        for axis in set(axes) - set(fine.get(structure, {})):
            anchors = [other for other in fine if other != structure and len(fine[other]) == len(coarse.get(other, {})) == 3]
            anchor = min(anchors, key=lambda other: sum((coarse[other][a] - axes.get(a, coarse[other][a])) ** 2 for a in 'xyz'))
            where.setdefault(structure, {})[axis] = axes[axis] + fine[anchor][axis] - coarse[anchor][axis]
    placed, left, femurs = {}, [], {}
    for name in sorted(os.listdir(os.path.join(shapes, 'ct'))):
        structure = name.removesuffix('.npz')
        fitted = os.path.join(shapes, 'atlas', sex, name)
        arrays = np.load(fitted if os.path.exists(fitted) else os.path.join(shapes, 'ct', name))
        key = next((key for kind in (build or 'any', 'any') for key in arrays
                    if key.startswith(f'{sex}_{kind}_') and '.' not in key and holds(key.split('_')[-1], age)), None)
        if key is not None and f'{key}.head' in arrays:
            femurs[structure] = arrays[key], arrays['faces'], arrays[f'{key}.head'], arrays[f'{key}.turn']
        elif key is None or len(where.get(structure, {})) < 3:
            left.append(structure)
        else:
            placed[structure] = arrays[key] + [where[structure][axis] for axis in 'xyz'], arrays['faces']
    sockets = os.path.join(shapes, 'atlas', sex, 'sockets.npz')
    sockets = np.load(sockets) if os.path.exists(sockets) else {}
    for structure, (vertices, faces, head, fragment) in femurs.items():
        hip = f"hip_{structure.split('_')[1]}"
        if hip not in placed or f'{hip}.points' not in sockets:
            left.append(structure); continue
        points, body = sockets[f'{hip}.points'].astype(float), placed[hip][0]
        moved = points - points.mean(0) + body.mean(0)
        for _ in range(ROUNDS):
            turn, scale, middle = similar(moved, body[spatial.cKDTree(body).query(moved)[1]])
            moved = scale * (moved - moved.mean(0)) @ turn.T + middle
        turn, scale, middle = similar(points, moved)
        socket = scale * (sockets[f'{hip}.socket'] - points.mean(0)) @ turn.T + middle
        placed[structure] = (vertices - head) @ fragment @ turn.T + socket, faces
    return placed, left


def written(out, placed):
    """`placed`, vertices in mm toward the right, the front and up, as an OBJ in metres, Y up and facing +Z."""
    lines, offset = [], 1
    for structure, (vertices, faces) in placed.items():
        x, y, z = vertices.T / 1000
        lines.append(f'o {structure}')
        lines += [f'v {a:.5f} {b:.5f} {c:.5f}' for a, b, c in zip(-x, z, y)]
        lines += [f'f {a} {b} {c}' for a, b, c in faces + offset]
        offset += len(x)
    open(out, 'w').write('\n'.join(lines) + '\n')


if __name__ == '__main__':
    shapes, medians, out, sex, build, age = sys.argv[1:7]
    placed, left = assembled(shapes, medians, sex, '' if build == 'any' else build, int(age))
    written(out, placed)
    print(f'written {out}; left out: {", ".join(left) or "none"}')
