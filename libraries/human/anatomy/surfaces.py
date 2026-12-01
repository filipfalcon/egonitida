"""Every structure of every kept scan in a TotalSegmentator archive, as a surface in millimetres and its measures.

anatomy/.venv/bin/python anatomy/surfaces.py <kept.aar> <out dir> [--jobs N] [--limit N]

Takes the scans out of the archive packed by `scans.py` a batch at a time, into a folder that is gone once they are
read. For each it writes `<out>/<id>.npz`, a surface per structure the scan has, `<name>.v` its vertices in
the scanner's millimetres and `<name>.f` its triangles, and `<out>/<id>.csv`, a row of measures per structure. A scan
already written is passed over, so a run stopped halfway goes on where it stopped.
"""
import csv, io, multiprocessing, os, shutil, subprocess, sys, tempfile, time

import nibabel, numpy as np
from scipy import ndimage
from skimage import measure

# Structures smaller than this many voxels keep every voxel's step in their surface; larger ones take every other.
FINE = 20_000
# Scans taken out of the archive in one pass over it, about a gigabyte of them.
BATCH = 64
MEASURES = ['image_id', 'structure', 'voxels', 'volume_ml', 'components', 'cut', 'x', 'y', 'z', 'width', 'depth', 'height',
            'vertices', 'triangles']


def meta(archive):
    listed = subprocess.run(['aa', 'list', '-i', archive], check=True, capture_output=True, text=True).stdout.split('\n')
    root = next(path for path in listed if path)
    with tempfile.TemporaryDirectory() as into:
        subprocess.run(['aa', 'extract', '-i', archive, '-d', into, '-include-path', f'{root}/meta.csv'], check=True)
        return root, list(csv.DictReader(open(os.path.join(into, root, 'meta.csv')), delimiter=';'))


def surface(mask, affine):
    """The surface of `mask` in the scanner's millimetres, through the middle of its edge voxels."""
    box = ndimage.find_objects(mask.astype(np.uint8))[0]
    low = np.array([s.start for s in box]) - 2
    cropped = np.pad(mask[box], 2).astype(np.float32)
    smooth = ndimage.gaussian_filter(cropped, 0.6)
    level = min(0.5, smooth.max() / 2)
    for step in dict.fromkeys((1 if mask.sum() < FINE else 2, 1)):
        try: vertices, triangles, _, _ = measure.marching_cubes(smooth, level, step_size=step, allow_degenerate=False)
        except RuntimeError: continue
        vertices = nibabel.affines.apply_affine(affine, vertices + low)
        return vertices.astype(np.float32), triangles.astype(np.int32)
    return np.zeros((0, 3), np.float32), np.zeros((0, 3), np.int32)


def scan(job):
    into, root, image_id, out = job
    began = time.time()
    folder = os.path.join(into, root, image_id, 'segmentations')
    arrays, rows = {}, []
    for name in sorted(os.listdir(folder)):
        image = nibabel.load(os.path.join(folder, name))
        mask = np.asanyarray(image.dataobj) > 0
        if not mask.any(): continue
        structure = name.removesuffix('.nii.gz')
        components = ndimage.label(mask)[1]
        cut = any(mask.take(end, axis).any() for axis in range(3) for end in (0, -1))
        vertices, triangles = surface(mask, image.affine)
        if not len(vertices): continue
        low, high = vertices.min(0), vertices.max(0)
        voxel = abs(np.linalg.det(image.affine[:3, :3]))
        arrays[f'{structure}.v'], arrays[f'{structure}.f'] = vertices, triangles
        rows.append(dict(image_id=image_id, structure=structure, voxels=int(mask.sum()),
                         volume_ml=round(mask.sum() * voxel / 1000, 3), components=components, cut=int(cut),
                         **dict(zip('xyz', np.round(vertices.mean(0), 1))),
                         **dict(zip(('width', 'depth', 'height'), np.round(high - low, 1))),
                         vertices=len(vertices), triangles=len(triangles)))
    arrays['_affine'] = image.affine.astype(np.float32)
    arrays['_shape'] = np.array(image.shape, np.int32)
    np.savez_compressed(os.path.join(out, f'{image_id}.npz'), **arrays)
    with open(os.path.join(out, f'{image_id}.csv'), 'w', newline='') as file:
        writer = csv.DictWriter(file, MEASURES); writer.writeheader(); writer.writerows(rows)
    shutil.rmtree(os.path.join(into, root, image_id))
    return image_id, time.time() - began, f'{len(rows)} structures'


if __name__ == '__main__':
    archive, out = sys.argv[1], sys.argv[2]
    jobs = int(sys.argv[sys.argv.index('--jobs') + 1]) if '--jobs' in sys.argv else os.cpu_count()
    limit = int(sys.argv[sys.argv.index('--limit') + 1]) if '--limit' in sys.argv else None
    os.makedirs(out, exist_ok=True)
    root, rows = meta(archive)
    left = [row['image_id'] for row in rows[:limit] if not os.path.exists(os.path.join(out, f"{row['image_id']}.csv"))]
    print(f'{len(rows[:limit]) - len(left)} written before, {len(left)} to go', flush=True)
    began, done = time.time(), 0
    with multiprocessing.Pool(jobs) as pool:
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
