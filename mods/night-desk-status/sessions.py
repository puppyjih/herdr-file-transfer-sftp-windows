"""Read local Codex history and remember the verified conversation in each kept pane."""
import ctypes
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile
import time
import uuid
from contextlib import closing


HOME = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").resolve()
APP = Path(os.environ.get("HERDR_APP_HOME") or Path.home() / ".config/herdr-app").resolve()
STORE = APP / "data/night-desk-status/recovery"
CORE = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "herdr-core/default/terminals.json"
THREAD = re.compile(r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}")
ADDRESS = re.compile(r"t[0-9a-z]+")


def folder(value):
    path = str(value or "").replace("\\", "/").removeprefix("//?/")
    if path.startswith("UNC/"):
        path = "//" + path[4:]
    return path


def normalized(value):
    return os.path.normcase(folder(value)).rstrip("/\\")


def display(value, limit=110):
    return " ".join(str(value or "").split())[:limit]


def reader(file):
    return closing(sqlite3.connect(file.as_uri() + "?mode=ro", uri=True, timeout=1))


def conversations():
    with reader(HOME / "state_5.sqlite") as db:
        cols = {row[1] for row in db.execute("PRAGMA table_info(threads)")}
        title = "coalesce(nullif(name,''),title)" if "name" in cols else "title"
        where = "archived=0 AND source IN ('cli','vscode')"
        if "thread_source" in cols:
            where += " AND coalesce(thread_source,'user')='user'"
        rows = db.execute(f"SELECT id,cwd,{title},updated_at FROM threads WHERE {where} ORDER BY updated_at DESC")
        return {key: {"id": key, "cwd": folder(cwd), "name": display(name) or "Codex", "at": updated}
                for key, cwd, name, updated in rows if THREAD.fullmatch(key) and cwd}


def search(query):
    entries = conversations()
    query = query.strip().casefold()
    hits = {}
    for key, row in entries.items():
        if not query or query in (row["name"] + " " + row["cwd"] + " " + key).casefold():
            hits[key] = row
    history = HOME / "thread_history_1.sqlite"
    if query and history.is_file():
        with reader(history) as db:
            # Only visible user/agent text is searched. No command output, images or reasoning.
            rows = db.execute("""
              SELECT thread_id, json_extract(item_json,'$.text') FROM thread_items
              WHERE item_type='agentMessage' AND instr(lower(json_extract(item_json,'$.text')),?)>0
              UNION ALL
              SELECT thread_id, json_extract(part.value,'$.text')
              FROM thread_items, json_each(item_json,'$.content') AS part
              WHERE item_type='userMessage' AND json_extract(part.value,'$.type')='text'
                AND instr(lower(json_extract(part.value,'$.text')),?)>0
            """, (query, query))
            for key, text in rows:
                if key in entries and key not in hits:
                    start = max(0, text.casefold().find(query) - 26)
                    hits[key] = dict(entries[key], excerpt=display(text[start:], 130))
    return sorted(hits.values(), key=lambda row: -row["at"])


def boot_time():
    if os.name != "nt":
        return None
    tick = ctypes.windll.kernel32.GetTickCount64
    tick.restype = ctypes.c_ulonglong
    return int(time.time() - tick() / 1000)


def login_id():
    # Fast Startup can retain the kernel's uptime across a Windows shutdown.
    # TOKEN_STATISTICS begins with TokenId and AuthenticationId (two LUIDs).
    if os.name == "nt":
        data = ctypes.create_string_buffer(128)
        length = ctypes.c_ulong()
        if ctypes.windll.advapi32.GetTokenInformation(
                ctypes.c_void_p(-4), 10, data, len(data), ctypes.byref(length)) and length.value >= 16:
            return data.raw[8:16].hex()
    return None


def new_login(record, boot, login):
    return bool(record.get("boot") and (boot > record["boot"] + 90 or
                (login and record.get("login") and login != record["login"])))


def read_json(file):
    try:
        return json.loads(file.read_bytes())
    except (OSError, ValueError):
        return {}


def write_json(file, record):
    if read_json(file) == record:
        return
    file.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=file.parent, mode="w", delete=False, encoding="utf-8") as handle:
        temp = Path(handle.name)
        json.dump(record, handle, ensure_ascii=False)
    try:
        os.replace(temp, file)
    finally:
        temp.unlink(missing_ok=True)


def terminal_states():
    data = read_json(CORE).get("terminals", {})
    rows = data.values() if isinstance(data, dict) else data
    return {t["address"]: t for t in rows if isinstance(t, dict) and "address" in t}


def storage(address):
    if not ADDRESS.fullmatch(address):
        raise ValueError("Invalid local terminal address")
    return STORE / (address + ".json")


def distinguish(address, candidates):
    # Match only unshared phrases from the visible conversation. Never log the screen.
    history = HOME / "thread_history_1.sqlite"
    if not history.exists() or not ADDRESS.fullmatch(address):
        return None
    try:
        result = subprocess.run(["hc", "read", address, "--lines", "100"], capture_output=True,
                                timeout=2, check=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, subprocess.SubprocessError):
        return None
    def plain(value):
        return re.sub(r"[\W_]+", "", value).casefold()
    screen = plain(result.stdout.decode("utf-8", "replace"))
    phrases = {}
    with reader(history) as db:
        for row in candidates:
            samples = db.execute("""SELECT item_json FROM thread_items WHERE thread_id=?
                AND item_type IN ('userMessage','agentMessage') ORDER BY rollout_ordinal DESC LIMIT 35""", (row["id"],))
            for raw, in samples:
                message = json.loads(raw)
                chunks = [message.get("text", "")] if message.get("type") == "agentMessage" else [
                    part["text"] for part in message.get("content", []) if part.get("type") == "text"]
                for chunk in chunks:
                    text = plain(chunk[:2000])
                    for offset in range(0, len(text)-23, 12):
                        phrase = text[offset:offset+24]
                        if phrase in screen:
                            phrases.setdefault(phrase, set()).add(row["id"])
    owners = [next(iter(value)) for value in phrases.values() if len(value) == 1]
    if len(owners) >= 2 and len(set(owners)) == 1:
        return next(item for item in candidates if item["id"] == owners[0])
    return None


def matching_thread(target, entries, previous, requested=None):
    title = re.sub(r"^[\u2800-\u28ff✦✧⚡●◌\s]+", "", target["title"]).strip().casefold()
    titles = {title, title.rsplit(" | ", 1)[0]}
    in_folder = [v for v in entries.values() if normalized(v["cwd"]) == normalized(target["cwd"])]
    matches = [v for v in in_folder if v["name"].casefold() in titles]
    locks = [v for v in matches if (HOME / "thread-writer-locks" / (v["id"] + ".lock")).exists()]
    candidates = locks or matches
    if not candidates:
        # Some terminals display a custom name. Only a person may choose a fallback.
        candidates = [v for v in in_folder if (HOME / "thread-writer-locks" / (v["id"] + ".lock")).exists()]
    if requested:
        if not any(v["id"] == requested for v in candidates):
            raise ValueError("This conversation no longer belongs to the selected terminal")
        return entries[requested], []
    if matches and len(candidates) == 1:
        return candidates[0], []
    if previous.get("process") == target.get("process") and previous.get("created") == target.get("created"):
        for item in candidates:
            if item["id"] == previous.get("id"):
                return item, []
    if matches and len(candidates) > 1:
        match = distinguish(target["address"], candidates)
        if match:
            return match, []
    return None, candidates


def track(request):
    entries = conversations()
    states = terminal_states()
    now, login = boot_time(), login_id()
    if now is None:
        raise ValueError("Recovery requires Windows")
    saved, ambiguous, missed = [], [], []
    current = set()
    choices = request.get("attach", {})
    matches = {}
    for target in request["targets"]:
        address = target["address"]
        state = states.get(address)
        if not state or not state.get("keep") or state.get("state") != "live":
            continue
        target["process"] = (state.get("foreground") or {}).get("pid") or target.get("process") or state.get("pid")
        target["created"] = state.get("created_ms")
        path = storage(address)
        previous = read_json(path)
        if new_login(previous, now, login):
            # The app can briefly report the old title while its shell is starting.
            fg = state.get("foreground") or {}
            if not any("codex" in str(arg).lower() for arg in [fg.get("name"), *(fg.get("argv") or [])]):
                continue
            previous = {}
        current.add(address)
        chosen = choices.get(address)
        item, candidates = matching_thread(target, entries, previous, chosen)
        matches[address] = [target, previous, item, candidates]
    # Duplicate titles in two tabs must not open the same conversation twice.
    owners = {}
    for address, (_, _, item, _) in matches.items():
        if item:
            owners.setdefault(item["id"], []).append(address)
    for key, addresses in owners.items():
        if len(addresses) > 1:
            chosen = next((addr for addr in addresses if choices.get(addr) == key), None)
            for addr in addresses:
                if addr != chosen:
                    matches[addr][2:] = [None, [entries[key]] if not chosen else []]
            if not chosen:
                owners[key] = []
    for address, (target, previous, item, candidates) in matches.items():
        state = states[address]
        path = storage(address)
        if not item and len(candidates) > 1:
            remaining = [v for v in candidates if not owners.get(v["id"])]
            if len(remaining) == 1 and all(v["name"].casefold() in target["title"].casefold() and
                                           (HOME / "thread-writer-locks" / (v["id"] + ".lock")).exists()
                                           for v in candidates) and sum(
                    any(v["id"] == remaining[0]["id"] for v in options)
                    for _, _, _, options in matches.values()) == 1:
                item = remaining[0]
            candidates = remaining
        if not item:
            ambiguous.append({"address": address, "name": display(target["title"]), "choices": candidates})
            if previous.get("boot") and abs(previous["boot"] - now) < 90:
                path.unlink(missing_ok=True)
            continue
        stamp = state.get("created_ms")
        record = dict(item, address=address, created=stamp, space=(state.get("labels") or {}).get("herdr.space"),
                      process=target["process"], boot=now, login=login)
        if previous.get("id") == item["id"] and previous.get("process") == target["process"]:
            if previous.get("boot") and abs(previous["boot"] - now) < 90:
                record["boot"] = previous["boot"]
        write_json(path, record)
        saved.append(record)
    # A deliberate return to a shell or closing a tab disarms its boot record.
    for file in STORE.glob("t*.json"):
        if file.stem in current or not ADDRESS.fullmatch(file.stem):
            continue
        old = read_json(file)
        if not old or not old.get("boot") or not states:
            continue
        state = states.get(file.stem)
        if new_login(old, now, login):
            entry = entries.get(old.get("id"))
            if entry and not owners.get(entry["id"]) and normalized(entry["cwd"]) == normalized(old.get("cwd")):
                missed.append(dict(entry, address=file.stem, space=old.get("space")))
        elif not state or state.get("state") != "live" or file.stem in request.get("shells", []):
            file.unlink(missing_ok=True)
    if choices and not any(choices.get(row["address"]) == row["id"] for row in saved):
        raise ValueError("The selected terminal is no longer available")
    installed = (STORE / "enabled").is_file()
    if installed and "enable" in request:
        if request["enable"]:
            (STORE / "disabled").unlink(missing_ok=True)
        else:
            (STORE / "disabled").touch()
    return {"saved": saved, "ambiguous": ambiguous, "missed": missed, "installed": installed,
            "enabled": installed and not (STORE / "disabled").exists()}


def claim(address, pid, cwd):
    """One claim per boot, only by the matching restored Herdr PowerShell process."""
    file = storage(address)
    old = read_json(file)
    now = boot_time()
    if not now or not new_login(old, now, login_id()) or old.get("address") != address:
        return None
    if not (STORE / "enabled").is_file() or (STORE / "disabled").exists():
        return None
    if not THREAD.fullmatch(old.get("id", "")) or normalized(cwd) != normalized(old["cwd"]):
        return None
    # The shell profile can run just before Core publishes its new process ID.
    for _ in range(12):
        state = terminal_states().get(address)
        if state and state.get("pid") == pid and state.get("state") == "live":
            break
        time.sleep(.15)
    if not state or not state.get("keep") or state.get("pid") != pid or state.get("state") != "live":
        return None
    if (not old.get("created") or not old.get("space") or state.get("created_ms") != old["created"]
            or state.get("labels", {}).get("herdr.space") != old["space"]
            or (state.get("resume") or {}).get("launch")):
        return None
    item = conversations().get(old["id"])
    if not item or normalized(item["cwd"]) != normalized(cwd):
        return None
    claim_file = file.with_suffix(".restoring")
    try:
        os.replace(file, claim_file)
    except FileNotFoundError:
        return None
    if read_json(claim_file) != old:
        return None
    claim_file.unlink(missing_ok=True)
    return str(uuid.UUID(item["id"]))


if __name__ == "__main__":
    command = sys.argv[1]
    if command == "search":
        result = search(sys.argv[2] if len(sys.argv) > 2 else "")
    elif command == "track":
        result = track(json.loads(sys.argv[2]))
    elif command == "claim":
        result = claim(sys.argv[2], int(sys.argv[3]), sys.argv[4])
        if result:
            print(result)
        sys.exit(0)
    else:
        raise SystemExit("Unknown operation")
    print(json.dumps(result, ensure_ascii=True))
