"""The body's side profile from OpenNeuro's ds005616, as `spine.py` downloads it: medians of everyone together.

anatomy/.venv/bin/python anatomy/profile.py <spine dir> <out.csv>

Each scan is a slab down the body's middle, from the top of the head to the lumbar spine, of a healthy volunteer 25 or
older. Of those whose height is known, each length is taken as a share of their height, so that the 15 men and 9 women
are of one group of at least 20 together, never split by sex: the head from its top to the first cervical vertebra,
its depth, the eyes' height under its top, the neck from the first cervical vertebra to the seventh, the thoracic and
lumbar spine along their vertebrae's middles, and the body's depth through the spine's middle at the fourth cervical,
fourth and twelfth thoracic and third lumbar vertebrae. The curves of the neck and of the back are taken in degrees,
between the first two vertebrae's line and the last two's, and the scalp's and the skull's thickness at the head's top in
mm. A measure a scan does not hold all of is left out of it, and one of fewer than 20 people is left out.

Writes `<out.csv>` in the columns of `medians.py`'s table, source `spine`, sex and build empty.
"""
import csv, os, sys

import nibabel, numpy as np
from scipy import ndimage

FEWEST = 20
# The spine's labels from the top: the seven cervical, twelve thoracic and four lumbar vertebrae.
VERTEBRAE = dict(zip(range(41, 18, -1), [f'C{i}' for i in range(1, 8)] + [f'T{i}' for i in range(1, 13)] + [f'L{i}' for i in range(1, 5)]))
DEPTHS = ('C4', 'T4', 'T12', 'L3')
CURVES = dict(neck=('C2', 'C3', 'C6', 'C7'), back=('T1', 'T2', 'T11', 'T12'))


def label(folder, name, kind):
    image = nibabel.as_closest_canonical(nibabel.load(os.path.join(folder, f'{name}_T1w_label-{kind}.nii.gz')))
    return np.asanyarray(image.dataobj), np.array(image.header.get_zooms()[:3])


def measured(folder, name, height):
    """One volunteer's measures, the scan's axes turned to the right, the front and up."""
    spine, zooms = label(folder, name, 'spine_dseg')
    body = (label(folder, name, 'body')[0] > 0) | (label(folder, name, 'skin')[0] > 0)
    skull, skin = label(folder, name, 'skull')[0] > 0, label(folder, name, 'skin')[0] > 0
    eyes = label(folder, name, 'eyes')[0] > 0
    found = [value for value in VERTEBRAE if (spine == value).any()]
    middles = dict(zip((VERTEBRAE[value] for value in found), np.array(ndimage.center_of_mass(spine > 0, spine, found)) * zooms))
    cut = lambda mask, axis: mask.take(0, axis).any() or mask.take(-1, axis).any()
    out = {}
    top = np.flatnonzero(body.any((0, 1)))[-1] * zooms[2] if body.any() and not body.take(-1, 2).any() else None
    if top is not None and 'C1' in middles:
        out['head_top_to_C1'] = (top - middles['C1'][2]) / height
        head = body[:, :, int(middles['C1'][2] / zooms[2]):]
        if not cut(head, 1): out['head_depth'] = np.ptp(np.flatnonzero(head.any((0, 2)))) * zooms[1] / height
        if eyes.any(): out['eyes_under_top'] = (top - ndimage.center_of_mass(eyes)[2] * zooms[2]) / height
    path = lambda names: sum(np.linalg.norm(middles[b] - middles[a]) for a, b in zip(names, names[1:])) if all(n in middles for n in names) else None
    for measure, names in dict(neck=[f'C{i}' for i in range(1, 8)], thoracic=['C7'] + [f'T{i}' for i in range(1, 13)],
                               lumbar=['T12'] + [f'L{i}' for i in range(1, 4)]).items():
        if (length := path(names)) is not None: out[f'{measure}_length'] = length / height
    for vertebra in DEPTHS:
        if vertebra not in middles: continue
        x, _, z = (middles[vertebra] / zooms).round().astype(int)
        line = body[x, :, z]
        if line.any() and not line[0] and not line[-1]: out[f'depth_{vertebra}'] = np.ptp(np.flatnonzero(line)) * zooms[1] / height
    for measure, (a, b, c, d) in CURVES.items():
        if all(n in middles for n in (a, b, c, d)):
            first, last = (middles[b] - middles[a])[1:], (middles[d] - middles[c])[1:]
            out[f'{measure}_curve_deg'] = np.degrees(np.arccos(np.dot(first, last) / np.linalg.norm(first) / np.linalg.norm(last)))
    if top is not None and skull.any():
        x, y = np.round(np.array(ndimage.center_of_mass(skull)[:2])).astype(int)
        column = np.flatnonzero(skull[x, y, :])
        crown = np.flatnonzero(skin[x, y, :] | body[x, y, :])
        if len(column) and len(crown):
            out['scalp_mm'] = (crown[-1] - column[-1]) * zooms[2]
            gaps = np.flatnonzero(np.diff(column[::-1]) != -1)
            out['skull_mm'] = (gaps[0] + 1 if len(gaps) else len(column)) * zooms[2]
    return out


if __name__ == '__main__':
    folder, out = sys.argv[1], sys.argv[2]
    rows = [row for row in csv.DictReader(open(os.path.join(folder, 'participants.tsv')), delimiter='\t')
            if row['height (cm)'] not in ('', 'n/a')]
    values = {}
    for row in rows:
        name = row['participant_id']
        labels = os.path.join(folder, 'derivatives', 'labels', name, 'anat')
        for measure, value in measured(labels, name, float(row['height (cm)']) * 10).items(): values.setdefault(measure, []).append(value)
        print(name, flush=True)
    ages = f"{min(int(float(row['age'])) for row in rows)}-{max(int(float(row['age'])) for row in rows)}"
    with open(out, 'w', newline='') as file:
        writer = csv.writer(file)
        writer.writerow(['source', 'structure', 'measure', 'sex', 'build', 'ages', 'people', 'median'])
        for measure, taken in sorted(values.items()):
            if len(taken) >= FEWEST: writer.writerow(['spine', 'body', measure, '', '', ages, len(taken), round(float(np.median(taken)), 4)])
            print(f'{measure}: {len(taken)} people, median {np.median(taken):.4f}' + ('' if len(taken) >= FEWEST else ' (too few, left out)'))
    print(f'written {out}')
