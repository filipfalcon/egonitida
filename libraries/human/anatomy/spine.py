"""The whole-body T1 scans of OpenNeuro's ds005616 and their labels, of volunteers 25 or older alone.

anatomy/.venv/bin/python anatomy/spine.py <ds005616 clone> <out dir>

The clone is the dataset's git repository without its files, which git-annex keeps elsewhere; its `git-annex` branch
must be fetched. Each file a kept volunteer has, the T1 scan and every T1 label but the raw ones, is downloaded from
OpenNeuro's public bucket at the version the clone names, checked against its checksum, and written under `<out dir>`
at its path in the dataset, with `participants.tsv` of the kept volunteers alone. A file already written is passed
over, so a run stopped halfway goes on where it stopped.
"""
import csv, hashlib, os, re, subprocess, sys, urllib.request

ADULT = 25
PUBLIC = 'fca320d8-a4db-4ea2-aa59-241ec6954def'
BUCKET = 'https://s3.amazonaws.com/openneuro.org/ds005616/'


def git(clone, *args):
    return subprocess.run(['git', '-C', clone, *args], check=True, capture_output=True, text=True).stdout


if __name__ == '__main__':
    clone, out = sys.argv[1], sys.argv[2]
    rows = list(csv.DictReader(open(os.path.join(clone, 'participants.tsv')), delimiter='\t'))
    kept = [row for row in rows if row['age'] not in ('', 'n/a') and float(row['age']) >= ADULT]
    names = {row['participant_id'] for row in kept}
    print(f'{len(kept)} of {len(rows)} volunteers are {ADULT} or older')
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, 'participants.tsv'), 'w', newline='') as file:
        writer = csv.DictWriter(file, list(rows[0]), delimiter='\t'); writer.writeheader(); writer.writerows(kept)
    wanted = [path for path in git(clone, 'ls-files').splitlines()
              if (match := re.fullmatch(r'(?:derivatives/labels/)?(sub-[^/]+)/anat/\1_T1w(?:_label-[^/]+)?\.nii\.gz', path))
              and match[1] in names and '-raw' not in path]
    logs = {os.path.basename(path).removesuffix('.log.rmet'): path for path in git(clone, 'ls-tree', '-r', '--name-only', 'git-annex').splitlines()
            if path.endswith('.log.rmet')}
    total = 0
    for i, path in enumerate(sorted(wanted), 1):
        target = os.path.join(out, path)
        if os.path.exists(target): continue
        key = os.path.basename(os.readlink(os.path.join(clone, path)))
        size, digest = re.match(r'SHA256E-s(\d+)--([0-9a-f]{64})', key).groups()
        versions = [line.split(':V +')[1].split('#')[0] for line in git(clone, 'show', f'git-annex:{logs[key]}').splitlines()
                    if f'{PUBLIC}:V +' in line and line.endswith(f'#ds005616/{path}')]
        data = urllib.request.urlopen(f'{BUCKET}{path}?versionId={versions[-1]}').read()
        if len(data) != int(size) or hashlib.sha256(data).hexdigest() != digest: sys.exit(f'{path} does not match its checksum')
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target + '.part', 'wb') as file: file.write(data)
        os.rename(target + '.part', target)
        total += len(data)
        print(f'{i}/{len(wanted)} {path} {len(data) >> 20} MB', flush=True)
    print(f'done, {total / 1e9:.2f} GB')
