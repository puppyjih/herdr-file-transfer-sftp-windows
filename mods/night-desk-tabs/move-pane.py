"""Move an existing local Herdr terminal without replacing its process."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import uuid


def binary(name, folder):
    if os.name == "nt" and os.environ.get("LOCALAPPDATA"):
        installed = Path(os.environ["LOCALAPPDATA"]) / "Programs" / folder / (name + ".exe")
        if installed.is_file():
            return str(installed)
    path = shutil.which(name)
    if not path:
        raise RuntimeError(f"{name} executable unavailable")
    return path


def command(exe, *args):
    result = subprocess.run([exe, *args], capture_output=True, timeout=6)
    if result.returncode:
        raise RuntimeError(result.stderr.decode("utf-8", "replace") or result.stdout.decode("utf-8", "replace"))
    return json.loads(result.stdout) if result.stdout.strip() else None


def wait_for(test):
    until = time.monotonic() + 6
    while time.monotonic() < until:
        value = test()
        if value:
            return value
        time.sleep(0.18)
    raise RuntimeError("Herdr did not finish attaching the terminal")


def move(request):
    terminal = request["terminal"]
    source_id = request["fromTab"]
    target_id = request.get("toTab")
    direction = request.get("direction")
    peer = request.get("toPane")
    if not re.fullmatch(r"t[0-9a-z]+", terminal) or (source_id == target_id and not direction):
        return {"result": "skipped"}
    if direction and (direction not in ("left", "right", "up", "down") or target_id != source_id or peer == request["pane"]):
        return {"result": "skipped"}

    app = binary("herdr-app", "herdr-app")
    core = binary("hc", "herdr-core")

    def workspace():
        return next((space for space in command(app, "ls")["spaces"] if space["id"] == request["space"]), None)

    def action(name, **args):
        return command(app, "do", name, json.dumps(args))

    def current():
        return command(core, "get", "--json", terminal)

    space = workspace()
    if not space or space.get("machine"):
        return {"result": "skipped"}
    source = next((tab for tab in space["tabs"] if tab["id"] == source_id), None)
    if not source or not any(row["terminal"] == terminal and row["pane"] == request["pane"] for row in source["terminals"]):
        return {"result": "skipped"}
    if direction and not any(row["pane"] == peer for row in source["terminals"]):
        return {"result": "skipped"}
    if target_id:
        if not any(tab["id"] == target_id for tab in space["tabs"]):
            return {"result": "skipped"}
    elif len(source["terminals"]) < 2:
        return {"result": "skipped"}

    initial = current()
    original_labels = initial.get("labels") or {}
    if (initial.get("state") != "live" or original_labels.get("herdr.space") != space["id"]
            or original_labels.get("herdr.tab") != source_id):
        return {"result": "skipped"}

    destination = target_id or ("tb" + uuid.uuid4().hex)

    def same_terminal():
        info = current()
        if (info.get("state") != "live" or info.get("pid") != initial.get("pid")
                or info.get("created_ms") != initial.get("created_ms")):
            raise RuntimeError("The original terminal is no longer running")
        return info

    def attached(tab_id):
        here = workspace()
        target = next((tab for tab in here["tabs"] if tab["id"] == tab_id), None) if here else None
        return next((row["pane"] for row in target["terminals"] if row["terminal"] == terminal), None) if target else None

    def attach(tab_id):
        command(core, "label", terminal, "herdr.space=" + space["id"], "herdr.tab=" + tab_id)
        if initial.get("keep"):
            command(core, "keep", terminal)
        pane = wait_for(lambda: attached(tab_id))
        restore_keep()
        return pane

    def restore_keep():
        info = same_terminal()
        if not initial.get("keep") and info.get("keep"):
            command(core, "keep", terminal, "--off")

    def attach_at_edge():
        status = command(app, "status")
        if status.get("tab") != source_id or status.get("space") != space["id"]:
            raise RuntimeError("The source tab lost focus during the move")
        action("pane.focus", pane=peer)
        place = "right" if direction in ("left", "right") else "down"

        def keep():
            status = command(app, "status")
            if status.get("focused_pane") != peer:
                raise RuntimeError("The target pane lost focus during the move")
            try:
                return action("terminal.keep", terminal=terminal, place=place)
            except RuntimeError as error:
                if "no running terminal" not in str(error).lower():
                    raise
                return None

        wait_for(keep)
        pane = wait_for(lambda: attached(source_id))
        restore_keep()
        if direction in ("left", "up"):
            action("pane.swap", pane=pane, target=peer)
        return pane

    try:
        action("terminal.park", terminal=terminal)
        wait_for(lambda: not (same_terminal().get("labels") or {}).get("herdr.tab"))
        pane = attach_at_edge() if direction else attach(destination)
    except (RuntimeError, OSError, subprocess.SubprocessError, ValueError):
        try:
            labels = same_terminal().get("labels") or {}
            if labels.get("herdr.tab") not in (None, "", source_id, destination):
                return {"result": "changed", "terminal": terminal}
            location = labels.get("herdr.tab")
            if location == source_id and attached(source_id) == request["pane"]:
                if initial.get("keep") and not same_terminal().get("keep"):
                    command(core, "keep", terminal)
                return {"result": "restored", "pane": request["pane"]}
            if location == destination:
                action("terminal.park", terminal=terminal)
                wait_for(lambda: not (same_terminal().get("labels") or {}).get("herdr.tab"))
            pane = attach(source_id)
            if source.get("named") and source.get("name"):
                action("tab.rename", id=source_id, name=source["name"])
            return {"result": "restored", "pane": pane}
        except (RuntimeError, OSError, subprocess.SubprocessError, ValueError):
            return {"result": "failed", "terminal": terminal}

    try:
        focused = command(app, "status")
        if focused.get("space") == space["id"] and focused.get("tab") in (source_id, destination):
            action("pane.focus", pane=pane)
    except (RuntimeError, OSError, subprocess.SubprocessError, ValueError):
        pass
    return {"result": "moved", "pane": pane, "tab": destination}


if __name__ == "__main__":
    try:
        result = move(json.loads(sys.argv[1]))
    except (RuntimeError, OSError, subprocess.SubprocessError, ValueError):
        result = {"result": "unavailable"}
    print(json.dumps(result))
