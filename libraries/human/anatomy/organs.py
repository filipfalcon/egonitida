"""Each structure the atlas holds, made as solid as the atlas draws it and as large and shaped as the medians.

anatomy/.venv/bin/python anatomy/organs.py <shapes dir> <atlas dir> [--jobs N] [--only <structure,structure>]

Given `--only`, it makes those structures alone, and keeps the rows of the others in `atlas.csv`.

The HRA's atlas of a woman and a man (`atlas.py`), in `<atlas dir>`, draws each organ and bone finely but of one person
each, the Visible Human's: a woman of 59 and a man of 38. The medians are of everyone but coarse. Of each structure in
`PARTS`, the atlas's parts are made one solid, and fitted to the median shape of the group of the body as made, 25 to
34 and of middling build, or of everyone if build was not told apart: turned and moved onto it, stretched onto it, then
bent onto it, as `shapes.py` fits its templates. A long bone is seldom whole in a scan, so of it only its turn and its
size are taken, from what the scans hold of it, and its shape is the atlas's. Every other group of the same sex is the
fitted solid moved as its median shape differs from the body as made's, near each vertex, so all of a sex's groups have
the same vertices and triangles and blend into each other. The medians are noisy at a few mm where the atlas is not, so
each median shape is smoothed over `NOISE` mm before anything is fitted to it, each fit over `RIPPLE` mm after, and
how far a fit lies from it is measured from it as it was. A bone carries the median thickness of its hard outer layer
under each vertex.

A structure the atlas lacks, or of a sex whose atlas lacks some of it (`LACKING`), or whose fit holds a volume beyond
`HELD` of the median or lies further from it than `NEAR`, is left to its median shape.

A femur's place is not in the medians, as the scans cut it where they happen to end, but its head sits in its hip bone's
socket. The scans mostly hold only the top of it, so a side's size is uncertain: both femurs take one size, each side's
weighed by how long a piece of it the scans hold. Each group's femur carries the middle of its head as `<group>.head`
and the turn it was given from the atlas's as `<group>.turn`, and `<shapes dir>/atlas/<sex>/sockets.npz`
holds points of the atlas's hip bone as `hip_<side>.points` and the middle of the head it holds as `hip_<side>.socket`,
for `assemble.py` to lay those points on the body's hip bone and the femur's head into its socket, the femur turned as
the atlas holds it to its hip bone.

Writes `<shapes dir>/atlas/<sex>/<structure>.npz` as `shapes.py` writes its shapes, and `<shapes dir>/atlas.csv`, a row
per structure and sex with the atlas's parts, and of every group the volume held beside the median, how far the median
surface lies from the fit at the 95th percentile, and whether it was kept or why not.
"""
import csv, os, sys
from concurrent import futures

import numpy as np
from scipy import spatial

import shapes
from assemble import holds
from atlas import Atlas, head, rounds, similar, smoothed

SEGMENTS = dict(
    lung_upper_lobe_right=('right_apical', 'right_posterior', 'right_anterior'),
    lung_middle_lobe_right=('right_lateral', 'right_medial'),
    lung_lower_lobe_right=('right_superior', 'right_medial_basal', 'right_anterior_basal', 'right_lateral_basal', 'right_posterior_basal'),
    lung_upper_lobe_left=('left_apical', 'left_posterior', 'left_anterior', '(left_)?lingula_superior', '(left_)?lingula_inferior'),
    # the man's atlas misspells the posterior basal segment of the left lung
    lung_lower_lobe_left=('left_superior', 'left_medial_basal', 'left_anterior_basal', 'left_lateral_basal', 'left_(posterior|posetrior)_basal'),
)
PARTS = dict(
    aorta=r'^(ascending_aorta|aortic_arch|descending_aorta_[ab])$',
    brachiocephalic_trunk=r'^brachiocephalic_artery_[ab]$',
    brachiocephalic_vein_left=r'^brachiocephalic_vein_L$',
    brachiocephalic_vein_right=r'^brachiocephalic_vein_R$',
    brain=r'^_',
    colon=r'^(ascending_colon|transverse_colon|descending_colon|sigmoid_colon|hepatic_flexure_of_colon|splenic_flexure_of_colon|caecum|rectum)$',
    duodenum=r'^(duodenum_\w+|duodenal_ampulla)$',
    femur_left=r'^(femur_L|\w*condyle\w*femur\w*_L|medial_condyle_of_left_femur_\w+)$',
    femur_right=r'^(femur_R|\w*condyle\w*femur\w*_R|medial_condyle_of_right_femur_\w+)$',
    gallbladder=r'^gallbladder$',
    heart=r'^(left_cardiac_atrium|right_cardiac_atrium|(heart_)?left_ventricle|(heart_)?right_ventricle|interventricular_septum|(aortic|mitral|tricuspid|pulmonary)_valve)$',
    hip_left=r'^(ilium|ischium|pubis)_(compact|spongy)_bone_L$',
    hip_right=r'^(ilium|ischium|pubis)_(compact|spongy)_bone_R$',
    iliac_vena_left=r'^(left_common_iliac_vein|common_iliac_vein_L|external_iliac_vein_L)$',
    iliac_vena_right=r'^(right_common_iliac_vein|common_iliac_vein_R|external_iliac_vein_R)$',
    inferior_vena_cava=r'^inferior_vena_cava_[ab]$',
    kidney_left=r'^(kidney_capsule|outer_cortex_of_kidney|hilum_of_kidney)_L$',
    kidney_right=r'^(kidney_capsule|outer_cortex_of_kidney|hilum_of_kidney)_R$',
    liver=r'^(capsule_of_the_liver|liver_capsule|bare_area_of_liver|diaphragmatic_surface_of_liver|caudate_lobe(_of_liver)?|quadrate_lobe(_of_liver)?|\w+_impression_of_liver)$',
    lung_left=r'^(left_\w+|lingula_\w+)_bronchopulmonary_segment$',
    lung_right=r'^right_\w+_bronchopulmonary_segment$',
    pancreas=r'^(head|neck|body|tail)_of_pancreas$|^uncinate_process_of_the_pancreas$',
    portal_vein_and_splenic_vein=r'^(hepatic_portal_vein|portal_vein|splenic_vein)$',
    prostate=r'^(apex_of_prostate|base_of_prostate|(central|peripheral|transition)_zone_+of_prostate_[LR])$',
    sacrum=r'^sacrum$',
    spleen=r'^(\w+_surface_of_spleen|hilum_of_spleen)$',
    sternum=r'^sternum$',
    subclavian_artery_left=r'^left_subclavian_artery_[ab]$',
    superior_vena_cava=r'^superior_vena_cava$',
    trachea=r'^(trachea|tracheal_cartilage)$',
    urinary_bladder=r'^(fundus_of_urinary_bladder_\w+|trigone_of_urinary_bladder|urinary_bladder_neck_smooth_muscle)$',
)
for lobe, segments in SEGMENTS.items(): PARTS[lobe] = r'^(' + '|'.join(segments) + r')_bronchopulmonary_segment$'
for i in range(1, 8): PARTS[f'vertebrae_C{i}'] = fr'^cervical_vertebra_{i}$'
for i in range(1, 13): PARTS[f'vertebrae_T{i}'] = fr'^thoracic_vertebra_{i}$'
for i in range(1, 6): PARTS[f'vertebrae_L{i}'] = fr'^lumbar_vertebra_{i}$'
# What the woman's atlas lacks of these: the ischium and pubis, the external iliac veins, two segments of the right lung.
LACKING = dict(f=('hip_left', 'hip_right', 'iliac_vena_left', 'iliac_vena_right', 'lung_upper_lobe_right', 'lung_middle_lobe_right', 'lung_right'), m=())
LONG = ('femur_left', 'femur_right')
# What the atlas draws as a wall open at its ends, filled where slices across it ring it round: across its length of a
# long bone, across every axis of a vessel, the heart or the bowel, as they turn every way.
ACROSS = dict({structure: (2,) for structure in LONG}, **{structure: (0, 1, 2) for structure in (
    'aorta', 'brachiocephalic_trunk', 'brachiocephalic_vein_left', 'brachiocephalic_vein_right', 'colon', 'duodenum',
    'gallbladder', 'heart', 'iliac_vena_left', 'iliac_vena_right', 'inferior_vena_cava', 'portal_vein_and_splenic_vein',
    'subclavian_artery_left', 'superior_vena_cava', 'trachea', 'urinary_bladder', 'pancreas', 'lung_left', 'lung_right',
    *SEGMENTS)})
# How many cells the gaps of a structure's parts are closed by: the kidney's cortex turns deep into its sinus.
CLOSE = dict(kidney_left=8, kidney_right=8)
# A fit is kept if its volume is within this share of the median's and the median's surface lies within this many mm
# of it at the 95th percentile; a long bone's volume is not the median's, as the scans seldom hold all of it.
HELD, NEAR, NEAR_LONG = 0.15, 5.0, 12.0
# The body as made: of this age, and of this build where build was told apart.
AGE, BUILD = 30, 'middling'
# Smoothing a fit's moves draws it a little within the median's surface, which costs a thin structure much of its
# volume: a fit is then pushed out along its normals to hold the median's volume, by this many mm at most.
INFLATE = 2.0
# The medians are noisy at a few mm, where the atlas is not: how far, in mm, each median shape is smoothed over before
# the atlas is fitted to it, so a fit takes the medians' size and form but keeps the atlas's detail.
NOISE = 5.0
# How far, in mm, a fit is smoothed over at last, rid of the ripples it takes from following the median closely.
RIPPLE = 3.0
# A vertex moves as the median's nearest this many vertices move.
NEIGHBOURS = 8
ROUNDS = 40
# How many points of the atlas's hip bone find where its socket lies in the body's.
SOCKET_POINTS = 4000


def scaled(vertices, points):
    """`vertices` turned, scaled and moved onto `points`, which may hold only their upper part."""
    top = vertices[:, 2] > vertices[:, 2].max() - (points[:, 2].max() - points[:, 2].min())
    fitted = vertices - vertices[top].mean(0) + points.mean(0)
    for _ in range(ROUNDS):
        near = fitted[spatial.cKDTree(fitted).query(points)[1]]
        turn, scale, middle = similar(near, points)
        fitted = scale * (fitted - near.mean(0)) @ turn.T + middle
    return fitted


def moved(fitted, base, other):
    """`fitted`, lying on the median shape `base`, moved near each vertex as `other` differs from `base`."""
    distances, nearest = spatial.cKDTree(base).query(fitted, NEIGHBOURS)
    weights = 1 / (distances + 1e-3)
    return fitted + np.einsum('ij,ijk->ik', weights, (other - base)[nearest]) / weights.sum(1, keepdims=True)


def inflated(vertices, triangles, volume_ml):
    """`vertices` pushed out along their normals, all by as much, to hold `volume_ml`, by `INFLATE` mm at most."""
    for _ in range(3):
        a, b, c = (vertices[triangles[:, corner]] for corner in range(3))
        # the triangles may wind either way round: outward is the way that holds a positive volume
        crossed = np.cross(b - a, c - a) * np.sign(np.einsum('ij,ij->', a, np.cross(b, c)))
        normals = np.zeros_like(vertices)
        for corner in range(3): np.add.at(normals, triangles[:, corner], crossed)
        normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-9)
        area = np.linalg.norm(crossed, axis=1).sum() / 2
        push = np.clip((volume_ml - shapes.volume(vertices, triangles)) * 1000 / area, -INFLATE, INFLATE)
        vertices = vertices + push * normals
    return vertices


def made(job):
    shapes_dir, atlas_dir, sex, structure, source, rows = job
    atlas = Atlas(os.path.join(atlas_dir, f'3d-vh-{sex}-united.glb'))
    names = atlas.named(PARTS[structure])
    arrays = np.load(os.path.join(shapes_dir, source, f'{structure}.npz'))
    keys = [key for key in arrays if key.startswith(f'{sex}_') and '.' not in key]
    base = next((key for build in (BUILD, 'any') for key in keys if key.split('_')[1] == build and holds(key.split('_')[-1], AGE)), None)
    report = dict(structure=structure, sex=sex, parts=len(names))
    if base is None or not names: return structure, sex, None, [dict(report, kept='no group or no parts')]
    long = structure in LONG
    vertices, triangles, atlas_ml = atlas.solid(names, CLOSE.get(structure, 2), ACROSS.get(structure, ()))
    count = rounds(arrays[base].astype(float), arrays['faces'], NOISE)
    clean = {key: smoothed(arrays[key].astype(float), arrays['faces'], count) for key in keys}
    points = clean[base]
    if long: fitted = {key: scaled(vertices, arrays[key].astype(float)) for key in keys}
    else:
        fitted = shapes.fit(vertices, shapes.smoother(triangles, len(vertices)), points)[0]
        fitted = {key: fitted if key == base else moved(fitted, points, clean[key]) for key in keys}
        finish = rounds(fitted[base], triangles, RIPPLE)
        fitted = {key: inflated(smoothed(moves, triangles, finish), triangles, float(rows[key]['median_ml'])) for key, moves in fitted.items()}
    out, reports, kept = dict(faces=triangles.astype(np.int32)), [], True
    for key in keys:
        held = shapes.volume(fitted[key], triangles) / float(rows[key]['median_ml'])
        reach = float(np.percentile(spatial.cKDTree(fitted[key]).query(arrays[key])[0], 95))
        fails = [] if long else [f'holds {held:.2f}'] if abs(held - 1) > HELD else []
        fails += [f'{reach:.1f} mm away'] if reach > (NEAR_LONG if long else NEAR) else []
        kept &= not fails
        reports.append(dict(report, group=key, atlas_ml=round(atlas_ml, 1), vertices=len(vertices), shape_ml=round(shapes.volume(fitted[key], triangles), 1),
                            median_ml=rows[key]['median_ml'], reach_mm=round(reach, 2), kept='yes' if not fails else ', '.join(fails)))
        out[key] = fitted[key].astype(np.float32)
        if long:
            turn, scale, middle = similar(vertices, fitted[key])
            out[f'{key}.head'] = (scale * (head(vertices)[0] - vertices.mean(0)) @ turn.T + middle).astype(np.float32)
            out[f'{key}.scale'], out[f'{key}.held'] = np.float32(scale), np.float32(np.ptp(arrays[key][:, 2]))
            out[f'{key}.turn'] = turn.astype(np.float32)
        if f'{key}.cortex' in arrays:
            out[f'{key}.cortex'] = arrays[f'{key}.cortex'][spatial.cKDTree(arrays[key]).query(fitted[key])[1]]
    return structure, sex, out if kept else None, reports


def paired(femurs):
    """Both femurs of a sex scaled alike, about their heads: by each side's scale, weighed by how much of it the scans hold."""
    for key in [key for key in femurs['femur_left'] if '.' not in key and key != 'faces' and key in femurs['femur_right']]:
        sides = [femurs[side] for side in ('femur_left', 'femur_right')]
        shared = sum(float(s[f'{key}.scale'] * s[f'{key}.held']) for s in sides) / sum(float(s[f'{key}.held']) for s in sides)
        for s in sides:
            s[key] = (s[f'{key}.head'] + (s[key] - s[f'{key}.head']) * shared / s[f'{key}.scale']).astype(np.float32)
            s[f'{key}.scale'] = np.float32(shared)


def sockets(shapes_dir, atlas_dir):
    """Where each femur's head sits in the atlas's hip bone, beside points of that hip bone to find it by."""
    for sex in ('f', 'm'):
        atlas, out = Atlas(os.path.join(atlas_dir, f'3d-vh-{sex}-united.glb')), {}
        for side in ('left', 'right'):
            femur = atlas.solid(atlas.named(PARTS[f'femur_{side}']), across=ACROSS[f'femur_{side}'])[0]
            hip = atlas.solid(atlas.named(PARTS[f'hip_{side}']))[0]
            out[f'hip_{side}.points'] = hip[np.random.default_rng(0).permutation(len(hip))[:SOCKET_POINTS]].astype(np.float32)
            out[f'hip_{side}.socket'] = head(femur)[0].astype(np.float32)
        os.makedirs(os.path.join(shapes_dir, 'atlas', sex), exist_ok=True)
        np.savez_compressed(os.path.join(shapes_dir, 'atlas', sex, 'sockets.npz'), **out)


if __name__ == '__main__':
    shapes_dir, atlas_dir = sys.argv[1:3]
    jobs = int(sys.argv[sys.argv.index('--jobs') + 1]) if '--jobs' in sys.argv else 4
    only = sys.argv[sys.argv.index('--only') + 1].split(',') if '--only' in sys.argv else None
    rows = {}
    for row in csv.DictReader(open(os.path.join(shapes_dir, 'shapes.csv'))):
        rows.setdefault((row['source'], row['structure']), {})[f"{row['sex']}_{row['build'] or 'any'}_{row['ages']}"] = row
    work = []
    for structure in PARTS:
        if only and structure not in only: continue
        source = 'ct' if ('ct', structure) in rows else 'mri'
        for sex in ('f', 'm'):
            if structure not in LACKING[sex] and (source, structure) in rows:
                work.append((shapes_dir, atlas_dir, sex, structure, source, rows[(source, structure)]))
    columns = ['structure', 'sex', 'group', 'parts', 'atlas_ml', 'vertices', 'shape_ml', 'median_ml', 'reach_mm', 'kept']
    listed = os.path.join(shapes_dir, 'atlas.csv')
    others = [row for row in csv.DictReader(open(listed)) if row['structure'] not in only] if only and os.path.exists(listed) else []
    with open(listed, 'w', newline='') as file:
        writer = csv.DictWriter(file, columns)
        writer.writeheader()
        writer.writerows(others)
    def save(sex, structure, out):
        os.makedirs(os.path.join(shapes_dir, 'atlas', sex), exist_ok=True)
        np.savez_compressed(os.path.join(shapes_dir, 'atlas', sex, f'{structure}.npz'), **out)
    femurs = {'f': {}, 'm': {}}
    # a worker the system kills for memory breaks this pool and stops the run, where `multiprocessing.Pool` waits forever
    with futures.ProcessPoolExecutor(jobs, max_tasks_per_child=1) as pool:
        for structure, sex, out, reports in (done.result() for done in futures.as_completed([pool.submit(made, job) for job in work])):
            if out is not None and structure in LONG: femurs[sex][structure] = out
            elif out is not None: save(sex, structure, out)
            with open(listed, 'a', newline='') as file: csv.DictWriter(file, columns, restval='').writerows(reports)
            print(f"{sex} {structure}: {'kept' if out is not None else 'left to the median: ' + '; '.join(sorted({r['kept'] for r in reports if r['kept'] != 'yes'}))}", flush=True)
    for sex, fitted in femurs.items():
        if len(fitted) == 2: paired(fitted)
        for structure, out in fitted.items(): save(sex, structure, out)
    if not only or {'femur_left', 'femur_right', 'hip_left', 'hip_right'} & set(only): sockets(shapes_dir, atlas_dir)
    print(f'written {listed}')
