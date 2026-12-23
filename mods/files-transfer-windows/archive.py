"""ZIP for Linux and macOS. The Files panel sends this source to the selected host."""
import json
import os
import re
import shutil
import stat
import sys
import tempfile
import unicodedata
import zipfile
from pathlib import Path

LIMIT = 16 * 1024**3
MAX_FILES = 50000


def segment(s):
    if (not s or s.endswith((".", " ")) or re.search(r'[<>:"/\\|?*\x00-\x1f]', s)
            or re.match(r'(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)', s)):
        raise ValueError("Unsafe ZIP name: " + s[:80])
    return s


def members(z):
    if len(z.filelist) > MAX_FILES:
        raise ValueError("ZIP entry limit: 50000")
    seen, entries, total = set(), [], 0
    for info in z.infolist():
        raw = info.orig_filename.replace("\\", "/")
        if info.flag_bits & 1:
            raise ValueError("Encrypted ZIP is not supported")
        name = raw[:-1] if raw.endswith("/") else raw
        for part in name.split("/"):
            segment(part)
        kind = stat.S_IFMT(info.external_attr >> 16)
        if kind not in (0, stat.S_IFDIR, stat.S_IFREG) or info.external_attr & 1024:
            raise ValueError("Links and special files are not supported")
        key = unicodedata.normalize("NFC", name).casefold()
        if key in seen:
            raise ValueError("Duplicate ZIP path")
        seen.add(key)
        total += info.file_size
        if total > LIMIT:
            raise ValueError("ZIP limit: 16 GiB")
        if raw.endswith("/") and info.file_size:
            raise ValueError("Invalid ZIP folder")
        entries.append((info, name, raw.endswith("/")))
    return entries, total


def run(q):
    root, op = Path(q["root"]), q["op"]
    names = [segment(n) for n in q["names"]]
    if not names or not root.is_absolute() or not root.is_dir():
        raise ValueError("Choose a folder and at least one item")
    create = op == "create"
    if not create and (op not in ("list", "extract") or len(names) != 1 or not names[0].lower().endswith(".zip")):
        raise ValueError("Choose one ZIP archive")
    stem = segment(re.sub(r"(?i)\.zip$", "", q["name"] if create else names[0]).rstrip(". ") or "Archive")

    def reserve(stage=None):
        for i in range(10000):
            p = root / (stem + (" (%d)" % i if i else "") + (".zip" if create else ""))
            try:
                if stage:
                    os.link(stage, p)
                else:
                    p.mkdir(mode=0o700)
                return p
            except FileExistsError:
                continue
        raise ValueError("No free ZIP destination")

    if create:
        total, count, seen = 0, 0, set()

        def add(path, rel):
            nonlocal total, count
            segment(path.name)
            key = unicodedata.normalize("NFC", rel).casefold()
            if key in seen:
                raise ValueError("Duplicate ZIP path")
            seen.add(key)
            info = path.lstat()
            count += 1
            if count > MAX_FILES:
                raise ValueError("ZIP entry limit: 50000")
            if stat.S_ISDIR(info.st_mode):
                z.write(path, rel + "/")
                for child in path.iterdir():
                    add(child, rel + "/" + child.name)
            elif stat.S_ISREG(info.st_mode):
                total += info.st_size
                if total > LIMIT:
                    raise ValueError("ZIP limit: 16 GiB")
                with os.fdopen(os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)), "rb") as src:
                    item = zipfile.ZipInfo.from_file(path, rel, strict_timestamps=False)
                    item.compress_type = zipfile.ZIP_DEFLATED
                    with z.open(item, "w", force_zip64=info.st_size > 2**31-1) as dest:
                        shutil.copyfileobj(src, dest, 256 * 1024)
                    if item.file_size != info.st_size:
                        raise ValueError("File changed while compressing")
            else:
                raise ValueError("Links and special files are not supported")

        with tempfile.NamedTemporaryFile(dir=root, prefix=".herdr-zip.") as stage:
            with zipfile.ZipFile(stage, "w", zipfile.ZIP_DEFLATED, strict_timestamps=False) as z:
                for name in names:
                    add(root / name, name)
            stage.flush()
            out = reserve(stage.name)
    else:
        path = root / names[0]
        if not stat.S_ISREG(path.lstat().st_mode):
            raise ValueError("Choose a regular ZIP file")
        with os.fdopen(os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)), "rb") as stream, zipfile.ZipFile(stream) as z:
            entries, total = members(z)
            count = len(entries)
            if op == "list":
                return dict(count=count, bytes=total, items=[
                    dict(name=n, dir=d, size=t.file_size) for t, n, d in entries[:200]])
            if total > shutil.disk_usage(root).free:
                raise ValueError("Insufficient disk space")
            out = reserve()
            try:
                for item, name, is_dir in entries:
                    dest = out / name
                    if is_dir:
                        dest.mkdir(parents=True, exist_ok=True)
                        continue
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    with z.open(item) as src, dest.open("xb") as dst:
                        shutil.copyfileobj(src, dst, 256 * 1024)
                        if dst.tell() != item.file_size:
                            raise ValueError("Incomplete ZIP entry")
            except BaseException:
                shutil.rmtree(out)
                raise
    return dict(name=out.name, count=count, bytes=total)


if __name__ == "__main__":
    try:
        print(json.dumps(run(json.loads(sys.argv[1]))))
    except Exception as exc:
        print(json.dumps({"error": str(exc)[:360]}))
        sys.exit(1)
