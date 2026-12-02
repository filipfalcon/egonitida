"""One group's median shapes put together into one body, to be looked over.

anatomy/.venv/bin/python anatomy/assemble.py <shapes dir> <medians.csv> <out.obj> <m|f> <build or any> <age>

Takes each CT structure's shape of the group holding `<age>`, the atlas's fitted by `organs.py` where there is one, and
puts it where its middle lies from the first lumbar vertebra's by the same group's medians; a structure with no shape
or no place in the group is named and left out.
Writes a Wavefront OBJ in metres, an object per structure, Y up and the body facing +Z, which Blender imports facing
the front view.
"""
import csv, os, sys

import numpy as np


def holds(ages, age):
    low, _, high = ages.rstrip('+').partition('-')
    return int(low) <= age and (ages.endswith('+') or age <= int(high))


if __name__ == '__main__':
    shapes, medians, out, sex, build, age = sys.argv[1:7]
    age, build = int(age), '' if sys.argv[5] == 'any' else build
    where = {}
    for row in csv.DictReader(open(medians)):
        if row['source'] == 'ct' and row['measure'].startswith('from_L1_') and row['sex'] == sex and row['build'] == build and holds(row['ages'], age):
            where.setdefault(row['structure'], {})[row['measure'][-1]] = float(row['median'])
    lines, offset, left = [], 1, []
    for name in sorted(os.listdir(os.path.join(shapes, 'ct'))):
        structure = name.removesuffix('.npz')
        fitted = os.path.join(shapes, 'atlas', sex, name)
        arrays = np.load(fitted if os.path.exists(fitted) else os.path.join(shapes, 'ct', name))
        key = next((key for key in arrays if key.startswith(f"{sex}_{build or 'any'}_") and '.' not in key and holds(key.split('_')[-1], age)), None)
        if key is None or len(where.get(structure, {})) < 3:
            left.append(structure); continue
        x, y, z = (arrays[key] + [where[structure][axis] for axis in 'xyz']).T / 1000
        lines.append(f'o {structure}')
        lines += [f'v {a:.5f} {b:.5f} {c:.5f}' for a, b, c in zip(-x, z, y)]
        lines += [f'f {a} {b} {c}' for a, b, c in arrays['faces'] + offset]
        offset += len(x)
    open(out, 'w').write('\n'.join(lines) + '\n')
    print(f'written {out}; left out: {", ".join(left) or "none"}')
