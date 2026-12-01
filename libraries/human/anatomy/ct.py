"""Everything the medians take from the kept CT scans of a TotalSegmentator archive, read once so the archive can go.

anatomy/.venv/bin/python anatomy/ct.py <kept.aar> <out dir> [--jobs N] [--limit N]

Takes the scans out of the archive packed by `scans.py` a batch at a time, into a folder that is gone once they are
read. For each it writes `<out>/<id>.npz` and `<out>/<id>.csv`:

- every structure as points on its surface with their outward normals, `<name>.p` in tenths of a millimetre in the
  scanner's space and `<name>.n` in 127ths, with its density as the scan measured it: the 10th, 50th and 90th
  percentile in Hounsfield units;
- each bone's hard outer layer, `<bone>.cortex`, its thickness in tenths of a millimetre at each of its points;
- the body, its outline as points like the structures', and under each the fat's thickness, `body.fat`;
- at the middle of the third lumbar vertebra, the share of the body's cross-section that is fat, by which the medians
  sort people by build.

A scan already written is passed over, so a run stopped halfway goes on where it stopped.
"""
import csv, multiprocessing, os, subprocess, sys, tempfile, time, shutil

import nibabel, numpy as np
from scipy import ndimage
from skimage import measure

from surfaces import meta

# Spacing of the points on a structure's surface and on the body's, in millimetres.
SPACING, BODY_SPACING = 2.5, 5.0
FAT = (-190, -30)
# Above spongy bone's 150 to 300 HU, below what a thin cortex reaches at 1.5 mm voxels.
CORTEX = 350
BONES = ('vertebrae', 'rib', 'skull', 'sternum', 'clavicula', 'scapula', 'humerus', 'hip', 'sacrum', 'femur')
# Scans taken out of the archive in one pass over it, about 0.7 GB of them.
BATCH = 24
MEASURES = ['image_id', 'structure', 'voxels', 'volume_ml', 'components', 'cut', 'x', 'y', 'z', 'width', 'depth',
            'height', 'points', 'hu10', 'hu50', 'hu90', 'cortex50', 'fat50', 'l3_fat_share']


def axial(affine):
    """The array axis that runs closest to the body's long axis."""
    return int(np.argmax(np.abs(affine[2, :3])))


def box(mask):
    """The smallest block of `mask` holding all of it, and whether it reaches the scan's edge."""
    spans = []
    for axis in range(3):
        held = np.flatnonzero(mask.any(axis=tuple(other for other in range(3) if other != axis)))
        spans.append(slice(held[0], held[-1] + 1))
    cut = any(span.start == 0 or span.stop == size for span, size in zip(spans, mask.shape))
    return tuple(spans), cut


def surface(mask, low, zooms, spacing):
    """Points on the surface of `mask`, a block whose corner is `low` in the scan, in the scan's voxel indices, with
    their outward normals, about `spacing` mm apart."""
    smooth = ndimage.gaussian_filter(np.pad(mask, 2).astype(np.float32), 0.6 * min(zooms) / np.asarray(zooms))
    step = max(1, int(round(spacing / min(zooms))))
    # a structure of a few voxels smooths below a half everywhere; its surface goes through half its peak instead
    level = min(0.5, smooth.max() / 2)
    # a coarse step can miss a small structure whole; it is tried at every voxel then, and left out if still missed
    for size in dict.fromkeys((step, 1)):
        try: vertices, _, normals, _ = measure.marching_cubes(smooth, level, spacing=tuple(zooms), step_size=size, allow_degenerate=False)
        except RuntimeError: continue
        # marching_cubes points its normals down the gradient, out of the mask
        return vertices / zooms + np.asarray(low) - 2, normals
    return np.zeros((0, 3)), np.zeros((0, 3))


def inward(volume, points, normals, zooms, depth, keep):
    """How far, in mm, from each point inward the run of voxels `keep` holds goes on, up to `depth`."""
    steps = np.arange(0.5, depth, 0.5)
    rays = points[:, None, :] - normals[:, None, :] * steps[None, :, None] / zooms
    values = ndimage.map_coordinates(volume, rays.reshape(-1, 3).T, order=1, mode='nearest').reshape(len(points), len(steps))
    # a gap of up to 1.5 mm in the run, a voxel of noise, does not end it
    held = ndimage.binary_closing(keep(values), structure=np.ones((1, 4), bool))
    # the run starts within the first 8 mm, past the skin, and ends at its first wider gap
    started = held[:, :16].any(1)
    first = np.argmax(held, 1)
    after = np.where(np.arange(len(steps))[None, :] >= first[:, None], ~held, False)
    end = np.where(after.any(1), np.argmax(after, 1), len(steps))
    return np.where(started, (end - first) * 0.5, 0.0)


def packed(points, normals, affine):
    world = nibabel.affines.apply_affine(affine, points)
    turned = normals @ affine[:3, :3].T
    turned /= np.linalg.norm(turned, axis=1, keepdims=True) + 1e-9
    return np.round(world * 10).astype(np.int16), np.round(turned * 127).astype(np.int8), world


def body(ct, axis):
    """The body at half the scan's resolution: everything denser than air, in its largest piece, so not the table it
    lies on, with the holes of its axial slices filled."""
    solid = ndimage.binary_opening(ct[::2, ::2, ::2] > -300)
    labels, count = ndimage.label(solid)
    if not count: return solid
    whole = labels == (np.argmax(np.bincount(labels.ravel())[1:]) + 1)
    for i in range(whole.shape[axis]):
        index = [slice(None)] * 3; index[axis] = i
        whole[tuple(index)] = ndimage.binary_fill_holes(whole[tuple(index)])
    return whole


def measured(image_id, structure, voxels, voxel, cut, world, **more):
    return dict(image_id=image_id, structure=structure, voxels=voxels, volume_ml=round(voxels * voxel / 1000, 3), cut=int(cut),
                **dict(zip('xyz', np.round(world.mean(0), 1))),
                **dict(zip(('width', 'depth', 'height'), np.round(world.max(0) - world.min(0), 1))), points=len(world), **more)


def scan(job):
    """One scan, or why it failed: nothing of it is written then, so the next run tries it again."""
    try: return read(*job)
    except Exception as error: return job[2], 0.0, f'failed: {error!r}'


def read(into, root, image_id, out):
    began = time.time()
    folder = os.path.join(into, root, image_id)
    image = nibabel.load(os.path.join(folder, 'ct.nii.gz'))
    raw, slope, inter = image.dataobj.get_unscaled(), image.dataobj.slope, image.dataobj.inter
    ct = (raw if slope == 1 and inter == 0 else raw * slope + inter).astype(np.int16)
    del raw
    affine, zooms = image.affine, np.array(image.header.get_zooms()[:3], np.float64)
    voxel, axis = float(np.prod(zooms)), axial(affine)
    arrays, rows, l3 = {}, [], None
    for name in sorted(os.listdir(os.path.join(folder, 'segmentations'))):
        whole = np.asanyarray(nibabel.load(os.path.join(folder, 'segmentations', name)).dataobj) > 0
        if not whole.any(): continue
        structure = name.removesuffix('.nii.gz')
        block, cut = box(whole)
        mask = whole[block]
        del whole
        low = [span.start for span in block]
        if structure == 'vertebrae_L3': l3 = int(round(np.argwhere(mask)[:, axis].mean())) + low[axis]
        points, normals = surface(mask, low, zooms, SPACING)
        if not len(points): continue
        p, n, world = packed(points, normals, affine)
        arrays[f'{structure}.p'], arrays[f'{structure}.n'] = p, n
        hu = np.percentile(ct[block][mask], (10, 50, 90))
        row = measured(image_id, structure, int(mask.sum()), voxel, cut, world, components=ndimage.label(mask)[1],
                       hu10=round(hu[0]), hu50=round(hu[1]), hu90=round(hu[2]))
        if structure.startswith(BONES):
            cortex = inward(ct, points, normals, zooms, 15, lambda v: v >= CORTEX)
            arrays[f'{structure}.cortex'] = np.round(cortex * 10).astype(np.int16)
            row['cortex50'] = round(float(np.median(cortex)), 2)
        rows.append(row)
    whole = body(ct, axis)
    if whole.any():
        block, cut = box(whole)
        points, normals = surface(whole[block], [span.start for span in block], zooms * 2, BODY_SPACING)
        points *= 2
        fat = inward(ct, points, normals, zooms, 80, lambda v: (v >= FAT[0]) & (v <= FAT[1]))
        p, n, world = packed(points, normals, affine)
        arrays['body.p'], arrays['body.n'], arrays['body.fat'] = p, n, np.round(fat * 10).astype(np.int16)
        row = measured(image_id, 'body', int(whole.sum()) * 8, voxel, cut, world, fat50=round(float(np.median(fat)), 2))
        if l3 is not None:
            section = whole.take(l3 // 2, axis)
            values = ct.take(l3, axis)[::2, ::2]
            fatty = (values >= FAT[0]) & (values <= FAT[1]) & section
            row['l3_fat_share'] = round(float(fatty.sum() / max(section.sum(), 1)), 4)
        rows.append(row)
    arrays['_affine'] = affine.astype(np.float32)
    np.savez_compressed(os.path.join(out, f'{image_id}.npz'), **arrays)
    with open(os.path.join(out, f'{image_id}.csv'), 'w', newline='') as file:
        writer = csv.DictWriter(file, MEASURES); writer.writeheader(); writer.writerows(rows)
    shutil.rmtree(folder)
    return image_id, time.time() - began, f'{len(rows)} structures'


if __name__ == '__main__':
    archive, out = sys.argv[1], sys.argv[2]
    jobs = int(sys.argv[sys.argv.index('--jobs') + 1]) if '--jobs' in sys.argv else os.cpu_count()
    limit = int(sys.argv[sys.argv.index('--limit') + 1]) if '--limit' in sys.argv else None
    os.makedirs(out, exist_ok=True)
    root, rows = meta(archive)
    if any(float(row['age']) < 25 for row in rows): sys.exit('a scan in the archive is under 25')
    left = [row['image_id'] for row in rows[:limit] if not os.path.exists(os.path.join(out, f"{row['image_id']}.csv"))]
    print(f'{len(rows[:limit]) - len(left)} written before, {len(left)} to go', flush=True)
    began, done = time.time(), 0
    with multiprocessing.Pool(jobs, maxtasksperchild=8) as pool:
        for first in range(0, len(left), BATCH):
            batch = left[first:first + BATCH]
            with tempfile.TemporaryDirectory() as into:
                paths = os.path.join(into, 'paths')
                with open(paths, 'w') as file: file.write('\n'.join(f'{root}/{image_id}' for image_id in batch))
                subprocess.run(['aa', 'extract', '-i', archive, '-d', into, '-include-path-list', paths, '-t', str(jobs)], check=True)
                for image_id, seconds, what in pool.imap_unordered(scan, [(into, root, image_id, out) for image_id in batch]):
                    done += 1
                    print(f'{done}/{len(left)} {image_id} {seconds:.1f}s {what}', flush=True)
    print(f'all in {time.time() - began:.0f}s')
