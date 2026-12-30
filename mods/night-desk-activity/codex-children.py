#!/usr/bin/env python3
"""Project Codex subagent metadata for named local Herdr terminals."""
import itertools
import json
import os
import re
import sqlite3
import sys
import time
from contextlib import closing
from pathlib import Path


def read_only(path):
    return closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.5))


def child_status(turn, edge):
    status = {"inProgress": "working", "completed": "done", "failed": "failed",
              "interrupted": "stopped"}.get(turn, "idle")
    return "stopped" if edge == "closed" and status in ("working", "idle") else status


def folder_key(value):
    path = str(value or "").replace("\\", "/").removeprefix("//?/").rstrip("/")
    return path.casefold() if os.name == "nt" else path


def title_key(value):
    return re.sub(r"^[\u2800-\u28ff✦✧⚡●◌\s]+", "", str(value or "")).strip().casefold()


def root_candidates(state, targets):
    by_title = {}
    for thread, cwd, name, title in state.execute(
        "SELECT id,cwd,name,title FROM threads WHERE archived=0 AND coalesce(thread_source,'')!='subagent'"
    ):
        for label in {title_key(name), title_key(title)} - {""}:
            by_title.setdefault((folder_key(cwd), label), set()).add(thread)

    for target in targets:
        full = title_key(target.get("title"))
        folder = folder_key(target.get("cwd"))
        # Codex alternates [ ! ] / [ . ] while asking for input. Keep exact
        # candidates too so an ambiguous status prefix never chooses a thread.
        stripped = re.sub(r"^\[\s*[!.]\s*\]\s*(?:action required\s*\|\s*)?", "", full)
        labels = {full, stripped, full.rsplit(" | ", 1)[0], stripped.rsplit(" | ", 1)[0]}
        matches = set().union(*(by_title.get((folder, label), set()) for label in labels))
        if folder and matches:
            yield target, matches


def roots_for(state, targets):
    for target, matches in root_candidates(state, targets):
        if len(matches) == 1:
            yield target, next(iter(matches))


def recap_resume(home, request):
    """Resolve an archived answer to a local Codex thread. Never launch from a saved pane address."""
    from recap_store import DB
    thread = request.get("thread")
    column = {"project":"project", "space":"space_id"}.get(request.get("scope"))
    if not column or not request.get("key") or not request.get("turn") or not isinstance(thread,str) or not re.fullmatch(
            r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}", thread):
        return {"error":"missing"}
    if not DB.is_file() or not (home/"state_5.sqlite").is_file():
        return {"error":"missing"}
    with read_only(DB) as archive:
        source = archive.execute(f"""SELECT space_id, address FROM answers
            WHERE thread=? AND turn=? AND {column}=?""", (thread,request["turn"],request["key"])).fetchone()
    if not source or "/" in source[1]:
        return {"error":"missing"}
    with read_only(home/"state_5.sqlite") as state:
        row = state.execute("""SELECT cwd,archived FROM threads WHERE id=?
            AND coalesce(thread_source,'user')='user'""", (thread,)).fetchone()
        if not row or row[1]:
            return {"error":"archived" if row else "missing"}
        ambiguous = False
        for target, matches in root_candidates(state,request.get("targets",[])):
            if thread not in matches or "/" in target["address"]:
                continue
            if len(matches)==1:
                return {"thread":thread,"address":target["address"]}
            ambiguous = True
        if ambiguous:
            return {"error":"ambiguous"}
    folder = Path(row[0] or "")
    if not folder.is_absolute() or not folder.is_dir():
        return {"error":"folder"}
    # Strip Windows' extended path prefix for the terminal launcher.
    cwd = str(folder).replace("\\","/").removeprefix("//?/")
    if cwd.startswith("UNC/"):
        cwd = "//"+cwd[4:]
    return {"thread":thread,"folder":cwd,"space":source[0]}


def recorded_task(path, home):
    if not path:
        return ""
    try:
        transcript = Path(path).resolve()
        if not transcript.is_relative_to(home / "sessions"):
            return ""
        with transcript.open(encoding="utf-8") as file:
            for line in itertools.islice(file, 48):
                event = json.loads(line)
                item = event.get("payload") or {}
                if event.get("type") != "response_item" or item.get("role") != "user":
                    continue
                kinds = (item.get("internal_chat_message_metadata_passthrough") or {}).get("content_item_kinds") or []
                for kind, part in zip(kinds, item.get("content") or []):
                    if kind == "user.text" and part.get("text"):
                        return part["text"]
    except (OSError, ValueError):
        pass
    return ""


def children_for(state, history, root, home):
    entries = state.execute("""
        SELECT t.id,t.agent_nickname,t.agent_path,t.agent_role,t.rollout_path,e.status
        FROM thread_spawn_edges e JOIN threads t ON t.id=e.child_thread_id
        WHERE e.parent_thread_id=? ORDER BY t.updated_at_ms DESC,t.id DESC
    """, (root,))
    working, recent = [], []
    for thread, nick, path, role, rollout, edge in entries:
        turn = history.execute("""
            SELECT status FROM thread_turns WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1
        """, (thread,)).fetchone()
        status = child_status(turn[0] if turn else None, edge)
        if status != "working" and len(recent) >= 8:
            continue
        label = (path or "").rsplit("/", 1)[-1].replace("_", " ")
        task = " ".join((recorded_task(rollout, home) or label or role or "").split())
        child = {"id": thread, "name": nick or label or "Subagent", "task": task[:220], "status": status}
        (working if status == "working" else recent).append(child)
    return working + recent


# Only inspect tool metadata for the matching, active turn. A short tail makes
# even sub-second edits visible between polls. Never return commands or output.
ACTION_WINDOW_MS = 18000
COMMAND_START = r"(?:^|[\r\n;|&]|\s-(?:command|c)\s+)\s*['\" ]*"
WRITE = re.compile(COMMAND_START + r"(?:apply_patch|set-content|add-content|out-file|new-item\s+.*?-itemtype\s+file|tee|sed\s+-i)\b", re.I)
READ = re.compile(COMMAND_START + r"(?:get-content|get-childitem|select-string|import-csv|get-item|rg|grep|cat|ls|findstr|head|tail|less|git\s+(?:show|diff)|sed\s+-n)\b", re.I)


def classify_action(kind, actions, command):
    if kind == "fileChange":
        return "coding"
    if kind == "imageView":
        return "reading"
    if kind != "commandExecution":
        return None
    if WRITE.search(command):
        return "coding"
    if any(item.get("type") in ("read", "listFiles", "search") for item in actions) or READ.search(command):
        return "reading"
    return None


def active_action(history, root, turn, now_ms):
    row = history.execute("""
        SELECT item_type, coalesce(completed_at_ms, started_at_ms, created_at_ms),
               json_extract(item_json,'$.status'), json_extract(item_json,'$.commandActions'),
               substr(json_extract(item_json,'$.command'),1,4096)
        FROM thread_items WHERE thread_id=? AND turn_id=?
            AND item_type IN ('fileChange','commandExecution','imageView','mcpToolCall','webSearch','dynamicToolCall')
        ORDER BY rollout_ordinal DESC LIMIT 1
    """, (root, turn)).fetchone()
    if not row:
        return None
    kind, timestamp, status, actions, command = row
    if not timestamp or status in ("failed", "declined", "cancelled", "canceled"):
        return None
    if status != "inProgress" and not 0 <= now_ms - timestamp < ACTION_WINDOW_MS:
        return None
    action = classify_action(kind, json.loads(actions or "[]") or [], command or "")
    if action:
        return {"kind": action, "at": timestamp, "running": status == "inProgress"}
    return None


def read_families(home, targets):
    state_file = home / "state_5.sqlite"
    history_file = home / "thread_history_1.sqlite"
    if not state_file.is_file() or not history_file.is_file():
        return {}
    with read_only(state_file) as state, read_only(history_file) as history:
        families = {}
        for target, root in roots_for(state, targets):
            children = children_for(state, history, root, home)
            latest = history.execute(
                "SELECT status,turn_id FROM thread_turns WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1",
                (root,),
            ).fetchone()
            action = None
            if latest and latest[0] == "inProgress" and target.get("working"):
                try:
                    action = active_action(history, root, latest[1], int(time.time() * 1000))
                except (sqlite3.Error, ValueError, TypeError, AttributeError):
                    pass  # Missing optional activity metadata must not hide the family.
            families[target["address"]] = {"title": target["title"], "cwd": target["cwd"], "action": action,
                                            "root": root, "children": children,
                                            "failed": bool(latest and latest[0] == "failed")}
        return families


def assistant_message(history, child, turn, final_item):
    if final_item:
        row = history.execute("""
            SELECT item_json FROM thread_items
            WHERE thread_id=? AND turn_id=? AND item_id=? AND item_type='agentMessage'
        """, (child, turn, final_item)).fetchone()
        if row:
            text = json.loads(row[0]).get("text")
            if isinstance(text, str) and text.strip():
                return text, True

    latest = ""
    for raw, in history.execute("""
        SELECT item_json FROM thread_items
        WHERE thread_id=? AND turn_id=? AND item_type='agentMessage'
        ORDER BY rollout_ordinal DESC LIMIT 20
    """, (child, turn)):
        item = json.loads(raw)
        text = item.get("text")
        if not isinstance(text, str) or not text.strip():
            continue
        if item.get("phase") == "final_answer":
            return text, True
        if not latest:
            latest = text
    return latest, False


def read_result(home, parent, child, turn_id=None):
    state_file = home / "state_5.sqlite"
    history_file = home / "thread_history_1.sqlite"
    if not state_file.is_file() or not history_file.is_file():
        return None
    with read_only(state_file) as state, read_only(history_file) as history:
        is_main = parent == child and turn_id is not None
        if is_main:
            row = state.execute("""
                SELECT coalesce(nullif(name,''), nullif(title,''), 'Codex') FROM threads
                WHERE id=? AND coalesce(thread_source,'')!='subagent'
            """, (parent,)).fetchone()
            identity = (row[0], None, None, None, "open") if row else None
        else:
            identity = state.execute("""
            SELECT t.agent_nickname,t.agent_path,t.agent_role,t.rollout_path,e.status
            FROM thread_spawn_edges e JOIN threads t ON t.id=e.child_thread_id
            WHERE e.parent_thread_id=? AND e.child_thread_id=?
            """, (parent, child)).fetchone()
        if not identity:
            return None
        nick, path, role, rollout, edge = identity
        label = (path or "").rsplit("/", 1)[-1].replace("_", " ")
        task = recorded_task(rollout, home) or label or role or ""
        turn = history.execute("""
            SELECT turn_id,status,final_agent_item_id FROM thread_turns
            WHERE thread_id=? AND (? IS NULL OR turn_id=?) ORDER BY rollout_ordinal DESC LIMIT 1
        """, (child, turn_id, turn_id)).fetchone()
        if turn_id and not turn:
            return None
        status = child_status(turn[1] if turn else None, edge)
        text, final = assistant_message(history, child, turn[0], turn[2]) if turn else ("", False)
        limit = 64000
        return {"name": nick or label or "Subagent", "task": task[:limit], "status": status,
                "text": text[:limit], "final": final and status == "done",
                "resultId": f"{child}:{turn[0]}" if turn else None,
                "truncated": len(text) > limit or len(task) > limit}


def read_inbox(home, request):
    state_file = home / "state_5.sqlite"
    history_file = home / "thread_history_1.sqlite"
    tracked = dict(request.get("tracked") or {})
    if not state_file.is_file() or not history_file.is_file():
        return {"tracked": tracked, "groups": []}
    groups = {}
    with read_only(state_file) as state, read_only(history_file) as history:
        for target, root in roots_for(state, request.get("targets", [])):
            tracked[root] = {"address": target["address"], "space": target.get("space") or "",
                             "spaceId": target.get("spaceId") or "", "project": target.get("project") or "",
                             "cwd": target.get("cwd") or ""}
        for root, metadata in tracked.items():
            primary = state.execute("""
                SELECT coalesce(nullif(name,''), nullif(title,''), 'Codex') FROM threads
                WHERE id=? AND coalesce(thread_source,'')!='subagent'
            """, (root,)).fetchone()
            if not primary:
                continue
            title = primary[0]
            children = state.execute("""
                SELECT t.id,t.agent_nickname,t.agent_path FROM thread_spawn_edges edge
                JOIN threads t ON t.id=edge.child_thread_id WHERE edge.parent_thread_id=?
            """, (root,))
            for thread, nick, path in itertools.chain([(root, title, None)], children):
                name = nick or (path or "").rsplit("/", 1)[-1] or "Subagent"
                for turn, root_turn, completed, preview in history.execute("""
                    SELECT r.turn_id,r.root_turn_id,r.completed_at,substr(json_extract(i.item_json,'$.text'),1,180)
                    FROM thread_turns r JOIN thread_items i ON i.thread_id=r.thread_id AND i.turn_id=r.turn_id
                         AND i.item_id=r.final_agent_item_id AND i.item_type='agentMessage'
                    WHERE r.thread_id=? AND r.status='completed' AND r.completed_at IS NOT NULL
                """, (thread,)):
                    text = " ".join((preview or "").split())
                    if not text:
                        continue
                    group_id = f"{root}:{root_turn if thread != root and root_turn else turn}"
                    group = groups.setdefault(group_id, {"id": group_id, "root": root, "title": title,
                        "space": metadata.get("space") or "", "address": metadata.get("address") or root, "results": []})
                    group["results"].append({"id": f"{thread}:{turn}", "child": thread, "turn": turn,
                        "name": name, "at": completed, "preview": text})
    for group in groups.values():
        group["results"].sort(key=lambda row: (row["child"] != group["root"], -row["at"], row["id"]))
        group["at"] = max(row["at"] for row in group["results"])
    result = {"tracked": tracked, "groups": sorted(groups.values(), key=lambda group: (-group["at"], group["id"]))}
    if request.get("autoRecap"):
        # The inbox remains available even if the separate local archive is busy.
        try:
            from recap_store import sync
            with read_only(history_file) as history:
                result["recap"] = sync(history, tracked, result["groups"])
        except (ImportError, ValueError, OSError, sqlite3.Error) as error:
            result["recap"] = {"error": type(error).__name__}
    return result


if __name__ == "__main__":
    base = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").resolve()
    if sys.argv[1] == "recap-resume":
        result = recap_resume(base, json.loads(sys.argv[2]))
    elif sys.argv[1] == "recap-list":
        from recap_store import records
        result = records(json.loads(sys.argv[2]))
    elif sys.argv[1] == "recap-result":
        from recap_store import answer
        result = answer(sys.argv[2], sys.argv[3])
    elif sys.argv[1] == "result":
        turn = sys.argv[4] if len(sys.argv) > 4 else None
        result = read_result(base, sys.argv[2], sys.argv[3], turn)
    elif sys.argv[1] == "inbox":
        result = read_inbox(base, json.loads(sys.argv[2]))
    else:
        result = read_families(base, json.loads(sys.argv[1]))
    print(json.dumps(result))
