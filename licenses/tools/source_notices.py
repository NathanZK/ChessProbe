"""Finds permission notices in the source headers of the Java libraries that the shipped jar and licenses/policy.json lack.

    python3 licenses/tools/source_notices.py <backend jar> [library.jar ...]

Run it for each library that is new or changed version (all of them without names). It downloads the published
`-sources.jar` from Maven Central, reads every comment, and lists each one that grants permission under terms and whose
copyright holder is named neither in the jar's own licence files nor in the texts the policy ties to it. A listed notice
is reviewed by hand: EPL headers need nothing beyond the EPL text; a notice that must accompany copies is carried
(`notices`). It cannot see a notice that a file does not contain, and libraries without a sources jar are named.
"""
import io
import json
import re
import sys
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GRANT = re.compile(r"permission\s+(is\s+hereby|to\s+use)|hereby\s+granted|redistribution\s+and\s+use|(mozilla|eclipse|gnu|lesser|general)\s+(public|distribution)\s+licen", re.I)
HOLDER = re.compile(r"copyright\s*(\(c\)|©|\d|by)|\(c\)\s*\d", re.I)
COMMENT = re.compile(r"/\*.*?\*/|(?:^[ \t]*//[^\n]*\n)+", re.S | re.M)
SOURCE = re.compile(r"\.(java|kt|c|h|xml|properties)$")
LICENCE = re.compile(r"(licen[cs]e|notice|copying|copyright|about)[^/]*$", re.I)


def norm(text):
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def holder_key(line):
    return norm(re.sub(r"copyright|\(c\)|©|all rights reserved.*|\b(19|20)\d\d\b|present", "", line, flags=re.I))


def uncarried(sources, carried):
    """{holder: (files, line, example)} for the granting comments of `sources` ((name, text) pairs) not named in `carried`."""
    carried, found = norm(carried), {}
    for name, text in sources:
        for comment in COMMENT.findall(text):
            if not GRANT.search(comment):
                continue
            for line in (l.strip(" \t*/") for l in comment.splitlines() if HOLDER.search(l)):
                key = holder_key(line)
                if key and key not in carried:
                    found[key] = (found.get(key, (0,))[0] + 1, line, name)
    return found


def texts(archive, pattern):
    return [(n, archive.read(n).decode("utf8", "replace")) for n in archive.namelist() if pattern.search(n) and not n.endswith(".class")]


def main(jar, names):
    policy = json.loads((ROOT / "policy.json").read_text())["jars"]
    outer = zipfile.ZipFile(jar)
    for file in names or sorted(policy):
        entry = policy[file]
        artifact, version = re.fullmatch(r"(.+?)-(\d.*)\.jar", file).groups()
        url = f"https://repo1.maven.org/maven2/{entry['group'].replace('.', '/')}/{artifact}/{version}/{artifact}-{version}-sources.jar"
        try:
            sources = zipfile.ZipFile(io.BytesIO(urllib.request.urlopen(url, timeout=300).read()))
        except urllib.error.HTTPError as error:
            print(f"{file}: no sources jar (HTTP {error.code}): read its repository at the release tag")
            continue
        carried = [t for _, t in texts(zipfile.ZipFile(io.BytesIO(outer.read(f"BOOT-INF/lib/{file}"))), LICENCE)]
        carried += [(ROOT / "texts" / f).read_text() for f in [n["file"] for n in entry.get("notices", [])] + [entry.get("textFile")] if f]
        for count, line, example in uncarried(texts(sources, SOURCE), "\n".join(carried)).values():
            print(f"{file}: {count} file(s) like {example}: {line}")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2:])
