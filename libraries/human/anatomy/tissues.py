"""The colours of the body's tissues, as the Visible Human's cryosections photographed them.

anatomy/.venv/bin/python anatomy/tissues.py <VHP dir with female/ and male/> <out dir>

Each section is the body frozen in blue gel, cut across and photographed. The body is what is neither gel nor the dark
round it, the largest piece of it; its colours are sorted into kinds in CIELAB, and each kind named by where its middle
lies: fat pale and yellow, muscle dark and red, bone pale and grey, frost the gel's ice at the body's edge, lumen what
is dark inside, organ the rest; numbered from the lightest where a name falls to more than one kind. Writes `tissues.csv`, each kind's median colour in
sRGB and CIELAB, its spread and its share of the body, by sex, and `swatches/<sex>-<tissue>-<n>.png`, windows of the
full sections a kind fills, for the materials. The sections are of frozen tissue drained of blood, photographed under
one light: a reference for colour, not the colour of living skin's depths.
"""
import csv, os, sys

import numpy as np
from scipy import ndimage
from scipy.cluster.vq import kmeans2
from skimage import color, io

# How many kinds of colour the body's are sorted into, and every how many sections one is read.
KINDS = 14
EVERY = 3
# Read at a quarter of their size; swatches are windows of this many pixels of the full section.
SHRINK = 4
WINDOW = 96
# How much of a window one kind must fill to be its swatch, and how many swatches a kind keeps.
FILLED = 0.75
SWATCHES = 4
# CIELAB bounds of the gel and the dark; and how far down a section, as a share of it, the label and the grey scale
# under the block begin.
GEL, DARK = -12, 12
LABELS = 0.8


def body(rgb):
    """Where the body is in a section: neither gel (blue) nor dark, its largest piece, its holes filled."""
    lab = color.rgb2lab(rgb)
    inside = (lab[..., 2] > GEL) & (lab[..., 0] > DARK)
    inside = ndimage.binary_opening(inside, iterations=2)
    pieces, count = ndimage.label(inside)
    if not count: return lab, inside
    sizes = ndimage.sum(inside, pieces, range(1, count + 1))
    heights = np.array(ndimage.center_of_mass(inside, pieces, range(1, count + 1)))[:, 0] / inside.shape[0]
    kept = np.isin(pieces, 1 + np.flatnonzero((sizes >= sizes.max() * 0.05) & (heights < LABELS)))
    return lab, kept & (lab[..., 2] > GEL)


def named(middles):
    """A name for each kind by its middle in CIELAB."""
    names = []
    for lightness, red, yellow in middles:
        chroma = np.hypot(red, yellow)
        names.append('lumen' if lightness < 25 and chroma < 15 else
                     'frost' if red < 0 and yellow < 20 else
                     'bone' if lightness > 80 and chroma < 25 else
                     'fat' if lightness > 60 and yellow > 25 else
                     'muscle' if lightness < 45 and red > 12 else 'organ')
    order = np.argsort(-middles[:, 0])
    seen, total = {}, {name: names.count(name) for name in names}
    for k in order:
        name = names[k]
        seen[name] = seen.get(name, 0) + 1
        if total[name] > 1: names[k] = f'{name}-{seen[name]}'
    return names


def srgb(lab):
    return np.clip(color.lab2rgb(np.asarray(lab, float).reshape(1, 1, 3)).ravel() * 255, 0, 255)


if __name__ == '__main__':
    source, out = sys.argv[1:3]
    os.makedirs(os.path.join(out, 'swatches'), exist_ok=True)
    rows = []
    for sex in ('female', 'male'):
        files = sorted(name for name in os.listdir(os.path.join(source, sex))
                       if os.path.getsize(os.path.join(source, sex, name)))[::EVERY]
        samples = []
        for name in files:
            rgb = io.imread(os.path.join(source, sex, name))[::SHRINK, ::SHRINK, :3] / 255
            lab, inside = body(rgb)
            samples.append(lab[inside])
        samples = np.concatenate(samples)
        chosen = samples[np.random.default_rng(0).choice(len(samples), min(len(samples), 400000), replace=False)]
        middles, _ = kmeans2(chosen, KINDS, seed=0, minit='++')
        names = named(middles)
        which = np.argmin(((samples[:, None] - middles[None]) ** 2).sum(2), 1)
        for k, tissue in enumerate(names):
            mine = samples[which == k]
            if not len(mine): continue
            middle, low, high = np.median(mine, 0), np.percentile(mine, 10, 0), np.percentile(mine, 90, 0)
            rows.append(dict(sex=sex, tissue=tissue, share=round(len(mine) / len(samples), 4),
                             **{f'srgb_{c}': round(float(v)) for c, v in zip('rgb', srgb(middle))},
                             **{f'lab_{c}': round(float(v), 1) for c, v in zip('Lab', middle)},
                             **{f'lab_{c}_p10': round(float(v), 1) for c, v in zip('Lab', low)},
                             **{f'lab_{c}_p90': round(float(v), 1) for c, v in zip('Lab', high)}))
            print(sex, f'{tissue:>14}', f'{len(mine) / len(samples):6.1%}', 'sRGB', srgb(middle).round().astype(int))
        found = {k: 0 for k in range(KINDS)}
        for name in files[::4]:
            full = io.imread(os.path.join(source, sex, name))[..., :3]
            lab, inside = body(full / 255)
            kinds = np.argmin(((lab[..., None, :] - middles[None, None]) ** 2).sum(-1), -1)
            for top in range(0, full.shape[0] - WINDOW, WINDOW):
                for left in range(0, full.shape[1] - WINDOW, WINDOW):
                    window = (slice(top, top + WINDOW), slice(left, left + WINDOW))
                    if not inside[window].all(): continue
                    k = np.bincount(kinds[window].ravel(), minlength=KINDS).argmax()
                    if (kinds[window] == k).mean() >= FILLED and found[k] < SWATCHES:
                        found[k] += 1
                        io.imsave(os.path.join(out, 'swatches', f'{sex}-{names[k]}-{found[k]}.png'), full[window], check_contrast=False)
    with open(os.path.join(out, 'tissues.csv'), 'w', newline='') as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0]))
        writer.writeheader(); writer.writerows(rows)
    print('written', os.path.join(out, 'tissues.csv'))
