#!/usr/bin/env python3
"""Re-derive the upstream sources of the Alpine packages in the Docker image, for reviewing licenses/alpine.json.

For each origin in an apk database (`docker run --rm --entrypoint cat <image> /lib/apk/db/installed`) it reads the
APKBUILD at the aports release tag as TEXT (it is never executed), takes the source archive named in `source=` and the
SHA-512 in `sha512sums=`, downloads the archive (from its URL, or from Alpine's distfiles mirror by file name when the URL
needs shell expansion or is unreachable), checks the SHA-512 and lists the licence-like files at the top of the archive
(up to two directories deep). It extracts nothing to disk but those files, under --out/extracted/<origin>/.

    python3 licenses/tools/alpine_sources.py --apk-db installed --tag v3.23.5 --out /tmp/alpine-sources
    python3 licenses/tools/alpine_sources.py --check-policy licenses/alpine.json --out /tmp/alpine-sources   # re-extract every notice

Standard library only. A human then decides which files become `notices` in licenses/alpine.json.
"""
import argparse, hashlib, json, os, re, sys, tarfile, urllib.request, zipfile

LICENCE_LIKE = re.compile(r'(^|/)(copying|license|licence|copyright|notice|authors|unlicense)[^/]*$', re.I)
UA = {'User-Agent': 'chessprobe-licence-review/1.0'}


def get(url, dest):
    if os.path.exists(dest):
        return
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r, open(dest + '.part', 'wb') as f:
        while chunk := r.read(1 << 20):
            f.write(chunk)
    os.rename(dest + '.part', dest)


def parse_apkbuild(text):
    """Top-level `name=value` assignments (quoted values may span lines); `$var` and `${var}` are substituted, shell
    expansions such as ${var%%x} are left as they are, which the caller treats as unresolved."""
    values, lines, i = {}, text.split('\n'), 0
    while i < len(lines):
        m = re.match(r'^([A-Za-z_][A-Za-z0-9_]*)=(.*)$', lines[i])
        if m:
            key, val = m.groups()
            if val[:1] in ('"', "'") and val.count(val[0]) % 2 == 1:
                quote, buf = val[0], [val[1:]]
                i += 1
                while i < len(lines) and quote not in lines[i]:
                    buf.append(lines[i]); i += 1
                buf.append(lines[i].split(quote)[0] if i < len(lines) else '')
                val = '\n'.join(buf)
            else:
                val = re.sub(r'\s+#.*$', '', val.strip()).strip('"\'')
            values[key] = val
        i += 1

    def subst(s, depth=0):
        if depth > 6:
            return s
        return re.sub(r'\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)', lambda m: subst(values[m.group(1) or m.group(2)], depth + 1) if (m.group(1) or m.group(2)) in values else m.group(0), s)

    return {
        'pkgver': subst(values.get('pkgver', '')),
        'license': subst(values.get('license', '')),
        'source': [subst(x) for x in values.get('source', '').split()],
        'sha512': {p[1]: p[0] for p in (l.split() for l in values.get('sha512sums', '').strip().split('\n')) if len(p) == 2},
    }


def check_policy(policy_path, out):
    """Re-extract every notice of licenses/alpine.json from its upstream archive and compare it with the committed file and
    its recorded SHA-256; also re-check the archives' SHA-512. Exit status 1 on any difference."""
    policy = json.load(open(policy_path))
    texts = os.path.join(os.path.dirname(policy_path), 'texts', 'alpine')
    os.makedirs(os.path.join(out, 'src'), exist_ok=True)
    problems, checked, archives = [], 0, {}
    def archive(origin, source):
        name = os.path.basename(source['url'])
        dest = os.path.join(out, 'src', name)
        if name not in archives:
            get(source['url'] if '$' not in source['url'] else None, dest) if os.path.exists(dest) is False else None
            if hashlib.sha512(open(dest, 'rb').read()).hexdigest() != source['sha512']:
                problems.append(f'{origin}: {name} does not match its recorded SHA-512')
            archives[name] = dest
        return archives[name]
    for origin, e in policy['origins'].items():
        for src in [e.get('source'), *e.get('extraSources', [])]:
            if src:
                try: archive(origin, src)
                except Exception as ex: problems.append(f'{origin}: cannot fetch {src["url"]}: {ex}')
        for n in e['notices']:
            try:
                if n['member'].startswith('aports:'):
                    url = f"https://raw.githubusercontent.com/alpinelinux/aports/{policy['aports'].rsplit('/', 1)[-1]}/{n['member'][7:]}"
                    raw = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60).read()
                    if hashlib.sha512(raw).hexdigest() != n['sha512OfSource']:
                        problems.append(f'{origin}: {n["member"]} does not match its recorded SHA-512'); continue
                else:
                    path = archive(origin, e['source'])
                    if path.endswith('.zip'): raw = zipfile.ZipFile(path).read(n['member'])
                    else: raw = tarfile.open(path).extractfile(n['member']).read()
                if 'lines' in n:
                    a, z = n['lines']; raw = ('\n'.join(raw.decode('utf8').split('\n')[a - 1:z]) + '\n').encode()
                committed = open(os.path.join(texts, n['file']), 'rb').read()
                if hashlib.sha256(raw).hexdigest() != n['sha256'] or raw != committed:
                    problems.append(f'{origin}: {n["file"]} differs from {n["member"]}')
                checked += 1
            except Exception as ex:
                problems.append(f'{origin}: {n["file"]}: {ex}')
    print(f'{checked} notices re-extracted from their upstream sources; {len(problems)} problem(s)')
    for p in problems: print(' -', p)
    sys.exit(1 if problems else 0)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--apk-db')
    ap.add_argument('--tag', help='aports release tag, e.g. v3.23.5')
    ap.add_argument('--out', required=True)
    ap.add_argument('--check-policy', metavar='alpine.json', help='re-extract every notice of the policy and compare, instead of listing sources')
    args = ap.parse_args()
    if args.check_policy:
        check_policy(args.check_policy, args.out)
    if not (args.apk_db and args.tag):
        ap.error('--apk-db and --tag are required unless --check-policy is given')
    origins = sorted({m.group(1) for m in re.finditer(r'^o:(.+)$', open(args.apk_db).read(), re.M)})
    os.makedirs(os.path.join(args.out, 'src'), exist_ok=True)
    report = {}
    for origin in origins:
        text = None
        for repo in ('main', 'community'):
            try:
                url = f'https://raw.githubusercontent.com/alpinelinux/aports/{args.tag}/{repo}/{origin}/APKBUILD'
                text = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30).read().decode('utf8', 'replace')
                break
            except Exception:
                pass
        if text is None:
            report[origin] = {'error': 'no APKBUILD at the tag'}; continue
        b = parse_apkbuild(text)
        archive = next((s for s in b['source'] if re.search(r'\.(tar\.[a-z0-9]+|tgz|zip)$', s.split('::')[-1])), None)
        if not archive:
            report[origin] = {'note': 'no source archive in the APKBUILD (an Alpine-own package)', 'license': b['license']}; continue
        name, _, url = archive.partition('::') if '::' in archive else (os.path.basename(archive), '', archive)
        archives = [k for k in b['sha512'] if re.search(r'\.(tar\.[a-z0-9]+|tgz|zip)$', k)]
        sums_name = name if name in b['sha512'] else (os.path.basename(url) if '$' not in url else (archives[0] if archives else os.path.basename(url)))
        want = b['sha512'].get(sums_name)
        dest = os.path.join(args.out, 'src', sums_name)
        for candidate in ([url] if '$' not in url else []) + [f'https://distfiles.alpinelinux.org/distfiles/{args.tag[:-2]}/{sums_name}']:
            try:
                get(candidate, dest); used = candidate; break
            except Exception as e:
                used = None
        if not used:
            report[origin] = {'error': 'the archive could not be downloaded', 'url': url}; continue
        digest = hashlib.sha512(open(dest, 'rb').read()).hexdigest()
        files = {}
        if want and digest != want:
            report[origin] = {'error': 'the archive does not match the SHA-512 of the APKBUILD; nothing was extracted', 'sha512': digest}
            print(origin, 'HASH MISMATCH', file=sys.stderr); continue
        if dest.endswith('.zip'):
            z = zipfile.ZipFile(dest); names = [n for n in z.namelist() if LICENCE_LIKE.search(n) and n.count('/') <= 2 and not n.endswith('/')]; read = z.read
        else:
            t = tarfile.open(dest); members = {m.name: m for m in t.getmembers() if m.isfile()}
            names = [n for n in members if LICENCE_LIKE.search(n) and n.count('/') <= 2]; read = lambda n: t.extractfile(members[n]).read()
        for n in names:
            data = read(n)
            if len(data) < 400_000:
                files[n] = hashlib.sha256(data).hexdigest()
                d = os.path.join(args.out, 'extracted', origin); os.makedirs(d, exist_ok=True)
                open(os.path.join(d, n.replace('/', '__')), 'wb').write(data)
        report[origin] = {'license': b['license'], 'url': used, 'sha512': digest, 'sha512MatchesApkbuild': digest == want if want else None, 'files': files}
        print(origin, 'OK' if digest == want else 'HASH MISMATCH' if want else 'no hash in the APKBUILD', len(files), file=sys.stderr)
    json.dump(report, open(os.path.join(args.out, 'report.json'), 'w'), indent=1)


if __name__ == '__main__':
    main()
