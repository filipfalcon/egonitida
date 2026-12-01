"""The scans of a TotalSegmentator archive the anatomy may be made from: of someone 25 or older by their recorded age.

python3 anatomy/scans.py <archive.zip> [--unpack <dir>] [--pack <kept.aar> [--shrink]]

Reads the archive's `meta.csv` without unpacking anything and writes `<archive>.kept.csv` beside it: the rows of the
scans kept, with what was dropped counted on the way. Given `--unpack`, it unpacks the kept scans alone into `<dir>`;
given `--pack`, it packs them alone into an Apple Archive laid out as the first, its `meta.csv` holding their rows alone.
With `--shrink` as well, it packs them from the zip's end, cutting the zip short behind them, and deletes it at the end.
A scan of anyone younger, or without an age, is never unpacked.
"""
import collections, csv, io, json, os, shutil, subprocess, sys, zipfile, zlib

ADULT = 25
# Left free on the disk while unpacking, for whatever else writes to it.
SPARE = 2 << 30
# Scans packed at a time while the zip is cut short behind them.
BATCH = 24


def kept(archive):
    """The rows of `archive`'s `meta.csv` whose scans are kept, and how many were dropped, by why."""
    meta = next(name for name in archive.namelist() if name.count('/') == 1 and name.endswith('/meta.csv'))
    rows = list(csv.DictReader(io.StringIO(archive.read(meta).decode('utf-8-sig')), delimiter=';'))
    dropped = collections.Counter()
    keep = []
    for row in rows:
        try: age = float(row['age'])
        except ValueError: dropped['no age'] += 1; continue
        if age < ADULT: dropped[f'under {ADULT}'] += 1; continue
        keep.append(row)
    return meta.split('/')[0], keep, dropped


def table(rows):
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=list(rows[0]), delimiter=';', lineterminator='\n')
    writer.writeheader(); writer.writerows(rows)
    return out.getvalue()


def files(archive, root, rows):
    ids = {row['image_id'] for row in rows}
    for info in archive.infolist():
        parts = info.filename.split('/')
        if len(parts) > 2 and parts[0] == root and parts[1] in ids and not info.is_dir(): yield info


def room(into, size, name):
    if shutil.disk_usage(into).free < size + SPARE: sys.exit(f'stopped before {name}: the disk is nearly full')


def unpack(archive, root, rows, into):
    os.makedirs(into, exist_ok=True)
    for info in files(archive, root, rows):
        there = os.path.join(into, info.filename)
        if os.path.isfile(there) and os.path.getsize(there) == info.file_size: continue
        room(into, info.file_size, info.filename)
        archive.extract(info, into)


def pack(archive, root, rows, path):
    """Packs the kept scans into the Apple Archive at `path`, through a folder beside it that is gone once it holds."""
    into = os.path.splitext(path)[0]
    unpack(archive, root, rows, into)
    with open(os.path.join(into, root, 'meta.csv'), 'w') as out: out.write(table(rows))
    room(into, sum(info.compress_size for info in files(archive, root, rows)), path)
    subprocess.run(['aa', 'archive', '-d', into, '-o', path, '-a', 'lzfse', '-t', str(os.cpu_count())], check=True)
    listed = subprocess.run(['aa', 'list', '-i', path], check=True, capture_output=True, text=True).stdout.split('\n')
    wanted = {info.filename for info in files(archive, root, rows)} | {f'{root}/meta.csv'}
    if not wanted <= set(listed): sys.exit(f'{path} lacks {len(wanted - set(listed))} files: {into} is kept')
    shutil.rmtree(into)


def entry(file, info):
    """The bytes of the file `info` names, read where its local header lies and checked against its checksum."""
    file.seek(info['offset'])
    header = file.read(30)
    if header[:4] != b'PK\x03\x04': sys.exit(f'no local header for {info["name"]}')
    skip = int.from_bytes(header[26:28], 'little') + int.from_bytes(header[28:30], 'little')
    file.seek(info['offset'] + 30 + skip)
    data = file.read(info['compressed'])
    if info['method'] == zipfile.ZIP_DEFLATED: data = zlib.decompress(data, -15)
    if zlib.crc32(data) != info['crc'] or len(data) != info['size']: sys.exit(f'{info["name"]} does not match its checksum')
    return data


def shrink(path, out):
    """Packs the kept scans into the Apple Archive at `out` from the end of the zip at `path`, cutting the zip short
    behind each batch packed, so the disk never holds much more than the zip did. What it has done is written to
    `<zip>.shrink.json` after each batch, and a run stopped halfway goes on from there; the zip is gone at the end."""
    state = os.path.splitext(path)[0] + '.shrink.json'
    if os.path.exists(state): done = json.load(open(state))
    else:
        archive = zipfile.ZipFile(path)
        root, rows, _ = kept(archive)
        infos = sorted(archive.infolist(), key=lambda info: info.header_offset)
        ends = [later.header_offset for later in infos[1:]] + [archive.start_dir]
        people = {}
        for info, end in zip(infos, ends):
            parts = info.filename.split('/')
            if len(parts) > 2 and parts[1] in {row['image_id'] for row in rows} and not info.is_dir():
                people.setdefault(parts[1], []).append(dict(name=info.filename, offset=info.header_offset, end=end,
                    method=info.compress_type, compressed=info.compress_size, size=info.file_size, crc=info.CRC))
        done = dict(root=root, meta=table(rows), people=people, packed=[])
        json.dump(done, open(state, 'w'))
    root, people = done['root'], done['people']
    left = sorted((image_id for image_id in people if image_id not in done['packed']), key=lambda image_id: -people[image_id][0]['offset'])
    if os.path.exists(out):
        listed = set(subprocess.run(['aa', 'list', '-i', out], check=True, capture_output=True, text=True).stdout.split('\n'))
        held = [image_id for image_id in left if all(info['name'] in listed for info in people[image_id])]
    else: held = []
    with open(path, 'r+b') as file:
        for first in range(0, len(left), BATCH):
            batch = left[first:first + BATCH]
            into = os.path.splitext(out)[0] + '.batch'
            shutil.rmtree(into, ignore_errors=True)
            if not os.path.exists(out):
                os.makedirs(os.path.join(into, root))
                with open(os.path.join(into, root, 'meta.csv'), 'w') as meta: meta.write(done['meta'])
            for image_id in batch:
                if image_id in held: continue
                for info in people[image_id]:
                    room(os.path.dirname(os.path.abspath(out)), info['size'], info['name'])
                    there = os.path.join(into, info['name'])
                    os.makedirs(os.path.dirname(there), exist_ok=True)
                    with open(there, 'wb') as target: target.write(entry(file, info))
            if os.path.exists(into):
                command = 'append' if os.path.exists(out) else 'archive'
                subprocess.run(['aa', command, '-d', into, '-o', out, '-a', 'lzfse', '-t', str(os.cpu_count())], check=True)
                shutil.rmtree(into)
            done['packed'] += batch
            json.dump(done, open(state + '.new', 'w')); os.replace(state + '.new', state)
            later = [people[image_id][0]['offset'] for image_id in left[first + BATCH:]]
            cut = min(info['offset'] for image_id in batch for info in people[image_id])
            # nothing yet to pack may lie behind the cut
            if later: cut = max(cut, max(people[image_id][-1]['end'] for image_id in left[first + BATCH:]))
            file.truncate(cut)
            print(f'{len(done["packed"])}/{len(people)} packed, the zip down to {cut / 1e9:.1f} GB', flush=True)
    listed = set(subprocess.run(['aa', 'list', '-i', out], check=True, capture_output=True, text=True).stdout.split('\n'))
    wanted = {info['name'] for infos in people.values() for info in infos} | {f'{root}/meta.csv'}
    if not wanted <= listed: sys.exit(f'{out} lacks {len(wanted - listed)} files: the zip and {state} are kept')
    os.remove(path); os.remove(state)
    print(f'{out} holds all {len(people)}; the zip is gone')


if __name__ == '__main__':
    path = sys.argv[1]
    if '--shrink' in sys.argv: shrink(path, sys.argv[sys.argv.index('--pack') + 1]); sys.exit()
    archive = zipfile.ZipFile(path)
    root, rows, dropped = kept(archive)
    with open(os.path.splitext(path)[0] + '.kept.csv', 'w') as out: out.write(table(rows))
    print(f'kept {len(rows)}', dict(collections.Counter(row["gender"] or "?" for row in rows)), 'dropped', dict(dropped))
    if '--unpack' in sys.argv: unpack(archive, root, rows, sys.argv[sys.argv.index('--unpack') + 1])
    if '--pack' in sys.argv: pack(archive, root, rows, sys.argv[sys.argv.index('--pack') + 1])
