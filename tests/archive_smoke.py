"""Local-only Files archive checks. No Herdr settings, network or user files."""
from pathlib import Path
import base64
import json
import os
import subprocess
import sys
import tempfile
import zipfile

MOD = Path(__file__).resolve().parents[1] / "mods" / "files-transfer-windows"


def call(kind, root, op, names, name="", fail=False):
    data = json.dumps(dict(op=op, root=root.as_posix(), names=names, name=name), ensure_ascii=False)
    if kind == "windows":
        cmd = "& { " + (MOD/"archive.ps1").read_text(encoding="utf8") + "\n} '" + data.replace("'", "''") + "'"
        args = ["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand",
                base64.b64encode(cmd.encode("utf-16le")).decode()]
    else:
        args = [sys.executable, "-I", "-X", "utf8", "-c", (MOD/"archive.py").read_text(encoding="utf8"), data]
    r = subprocess.run(args, capture_output=True, timeout=25)
    if fail:
        assert r.returncode, (kind, op, names, r.stdout[:140])
        return
    assert r.returncode == 0, (kind, op, (r.stderr+r.stdout).decode("utf8", "replace")[:420])
    return json.loads(r.stdout)


def test(kind):
    with tempfile.TemporaryDirectory(prefix="herdr-zip-") as tmp:
        root = Path(tmp)
        first = "검사 [1]'s"
        folder = root / first
        folder.mkdir()
        (folder / "empty").mkdir()
        sample = "측정 $값!.txt"
        (folder / sample).write_bytes(b"hello")
        (folder / ".hidden").write_bytes(b"keep")
        (root / "other.bin").write_bytes(b"\0\1")
        names = [first, "other.bin"]
        (root/"자료.zip").write_bytes(b"existing")
        result = call(kind, root, "create", names, "자료.zip")
        assert result["name"] == "자료 (1).zip" and result["count"] == 5, result
        assert (root/"자료.zip").read_bytes() == b"existing"
        (root/"자료 (1)").mkdir()
        z = [result["name"]]
        idx = call(kind, root, "list", z)
        assert idx["count"] == 5 and idx["bytes"] == 11, idx
        out = root / call(kind, root, "extract", z)["name"]
        assert out.name == "자료 (1) (1)"
        assert (out/first/sample).read_bytes() == b"hello"
        assert (out/first/"empty").is_dir() and (out/first/".hidden").read_bytes() == b"keep"
        for f in ["../escape", "C:/bad", "/outside", r"..\escape", "safe:ads", "a/../../escape","CON.txt"]:
            with zipfile.ZipFile(root/"bad.zip","w") as bad:
                bad.writestr("normal.txt","ok")
                bad.writestr(f,"reject")
            call(kind,root,"extract",["bad.zip"],fail=True)
            assert not (root/"bad").exists() and not (root/"escape").exists()
        with zipfile.ZipFile(root/"bad.zip","w") as bad:
            link = zipfile.ZipInfo("link")
            link.create_system = 3
            link.external_attr = 0o120777 << 16
            bad.writestr(link,"../elsewhere")
        call(kind,root,"extract",["bad.zip"],fail=True)
        call(kind,root,"create",["../bad"],"other",fail=True)
        call(kind,root,"list",["자료.zip"],fail=True)
        assert not list(root.glob(".herdr-zip.*"))
        print(kind, "ZIP checks passed")


if __name__ == "__main__":
    test("python")
    if os.name=="nt":
        test("windows")
