"""Night Desk's local archive. The two Codex databases stay read-only."""
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path

DATA = Path(__file__).resolve().parents[2] / "data"
DB = DATA / "night-desk-recap.sqlite3"
CONFIG = DATA / "night-desk-recap.json"


def connect():
    return closing(sqlite3.connect(DB, timeout=1.5))


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS answers(
        thread TEXT NOT NULL, turn TEXT NOT NULL, completed INTEGER NOT NULL,
        space_id TEXT NOT NULL, space TEXT NOT NULL, project TEXT NOT NULL,
        address TEXT NOT NULL, cwd TEXT NOT NULL, title TEXT NOT NULL,
        preview TEXT NOT NULL, response TEXT NOT NULL,
        PRIMARY KEY(thread,turn))""")
    db.execute("CREATE INDEX IF NOT EXISTS recap_space ON answers(space_id,completed DESC)")
    db.execute("CREATE INDEX IF NOT EXISTS recap_project ON answers(project,completed DESC)")


def excerpt(text):
    value = re.sub(r"!?\[([^\]\n]*)\]\([^\n)]*\)", r"\1", text)
    value = re.sub(r"(?m)^\s*(?:#{1,6}|[-*>])\s+", "", value)
    value = " ".join(value.replace("**", "").replace(chr(96), "").split())
    return value[:179]+"…" if len(value)>180 else value


def sync(history, tracked, groups):
    # Always retry missing rows, even after a lock, an app restart or two
    # answers completing in the same second. Don't use a moving timestamp.
    # A new installation without a local archive configuration keeps the
    # document view. Never opt another machine into saving full replies.
    if not CONFIG.is_file():
        return {"heads":[],"links":{},"disabled":True}
    config = json.loads(CONFIG.read_text(encoding="utf-8-sig"))
    if not isinstance(config,dict) or not isinstance(config.get("links",{}),dict):
        raise ValueError("invalid recap settings")
    since = config.get("start")
    if type(since) is not int or since <= 0:
        raise ValueError("missing start time")
    pending = {}
    for group in groups:
        root = group["root"]
        source = tracked.get(root) or {}
        if not source.get("spaceId") or "/" in source.get("address", ""):
            continue
        for item in group["results"]:
            if item["child"] == root and item["at"] >= since:
                pending[root, item["turn"]] = (group, source)
    with connect() as db, db:
        initialize(db)
        # One indexed scan instead of a query for every historical response.
        for key in db.execute("SELECT thread,turn FROM answers"):
            pending.pop(key,None)
        for (root, turn), (group, source) in pending.items():
            row = history.execute("""
                SELECT t.completed_at, json_extract(i.item_json,'$.text')
                FROM thread_turns t JOIN thread_items i
                  ON i.thread_id=t.thread_id AND i.turn_id=t.turn_id AND i.item_id=t.final_agent_item_id
                WHERE t.thread_id=? AND t.turn_id=? AND t.status='completed' AND t.completed_at>=?
                  AND i.item_type='agentMessage'
                  AND coalesce(json_extract(i.item_json,'$.phase'),'final_answer')='final_answer'
                """, (root, turn, since)).fetchone()
            if not row or not isinstance(row[1],str) or not row[1].strip():
                continue
            at, text = row
            space_id = source["spaceId"]
            project = (config.get("links") or {}).get(space_id) or source.get("project") or ""
            if not isinstance(project,str):
                raise ValueError("invalid project link")
            db.execute("""INSERT INTO answers
                (thread,turn,completed,space_id,space,project,address,cwd,title,preview,response)
                VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(thread,turn) DO NOTHING""",
                (root,turn,at,space_id,source.get("space") or "",project,source["address"],
                 source.get("cwd") or "",group["title"],excerpt(text),text))
        # Only compact headers cross the shared-state boundary. No full
        # replies are copied into shared.json or sent through command lines.
        db.row_factory = sqlite3.Row
        heads = db.execute("""
            SELECT space_id AS spaceId,space,project,address,thread,turn,completed AS at,title,preview,total
            FROM (SELECT space_id,space,project,address,thread,turn,completed,title,preview,
                  count(*) OVER (PARTITION BY space_id,project) AS total,
                  row_number() OVER (PARTITION BY space_id,project ORDER BY completed DESC,rowid DESC) AS n
                  FROM answers) WHERE n=1 ORDER BY completed DESC,thread,turn""")
        catalog = CONFIG.with_name("night-desk-topics.json")
        # Refresh an already open overview after updating the installed summarizer.
        version = "/".join(str(path.stat().st_mtime_ns) for path in
                           (catalog, Path(__file__).with_name("recap_topics.py")) if path.is_file())
        return {"start":since,"heads":[dict(r) for r in heads],"links":config.get("links",{}),
                "topicsVersion":version}


def records(request):
    field = {"space":"space_id", "project":"project"}.get(request.get("scope"))
    value = request.get("key")
    if not field or not value:
        return []
    limit = max(1,min(int(request.get("limit",40)),500))
    offset = max(0,int(request.get("offset",0)))
    with connect() as db:
        db.row_factory = sqlite3.Row
        clause, params = "", [value]
        if request.get("topic"):
            from recap_topics import topic_rows
            match = next((t for t in topic_rows(db, request, index_only=True) if t["id"] == request["topic"]), None)
            if not match:
                return []
            clause = " AND thread IN (SELECT value FROM json_each(?))"
            params.append(json.dumps(match["threads"]))
        rows = db.execute(f"""SELECT thread,turn,completed AS at,title,preview,space,address
          FROM answers WHERE {field}=?{clause} ORDER BY completed DESC,rowid DESC LIMIT ? OFFSET ?""",
          (*params,limit,offset))
        return [dict(r) for r in rows]


def answer(thread, turn):
    with connect() as db:
        row = db.execute("SELECT title,response FROM answers WHERE thread=? AND turn=?",(thread,turn)).fetchone()
        if not row:
            return None
        return {"name":row[0],"text":row[1][:64000],"truncated":len(row[1])>64000,
                "final":True,"status":"done","task":"","resultId":f"{thread}:{turn}"}
