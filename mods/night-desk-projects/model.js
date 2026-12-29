// Folder identity, display names and remote profiles have different purposes.
// Never trust project text, or an identically named remote space, as a launch profile.
export function key(path) {
  const value = String(path || "").replace(/\\/g, "/").replace(/\/+$/, "");
  return /^(?:[A-Za-z]:|\/\/)/.test(value) ? value.toLowerCase() : value;
}

export function findBlock(tree, id) {
  if (tree?.id === id) return tree;
  for (const child of tree?.children ?? []) {
    const found = findBlock(child, id);
    if (found) return found;
  }
}

export function catalog(profiles, folders) {
  const unique = new Map();
  function add(item) {
    const id = key(item.folder);
    if (!id || !item.name || unique.has(id)) return;
    unique.set(id, { ...item, id });
  }
  (profiles ?? []).forEach((p, index) => {
    if (p.ssh && p.space) add({ ...p, name: p.space, index });
  });
  for (const p of folders ?? []) {
    if (typeof p.folder !== "string" || typeof p.name !== "string") continue;
    add({ folder: p.folder, name: p.name, detail: p.detail || "", archive: !!p.archive });
  }
  return [...unique.values()];
}

export function matchSpace(p, spaces) {
  return spaces.find(s => !s.machine && s.named && s.name === p.name &&
    (p.ssh || key(s.folder) === p.id));
}

export function activeProject(list, active, cwd) {
  if (!active || active.machine) return null;
  const exact = list.find(p => matchSpace(p, [active]));
  if (exact) return exact;
  for (const dir of [key(cwd), key(active.folder)]) {
    const found = list.filter(p => !p.ssh && (dir === p.id || dir.startsWith(p.id + "/")))
      .sort((a, b) => b.id.length - a.id.length);
    if (found.length) return found[0];
  }
  return null;
}

export function visibleProjects(list, search, pinned, recent) {
  const terms = search.toLowerCase().trim().split(/\s+/);
  const rank = p => pinned.includes(p.id) ? pinned.indexOf(p.id) :
    recent.includes(p.id) ? pinned.length + recent.indexOf(p.id) : 100000;
  return list.filter(p => {
    const text = [p.name, p.folder, p.ssh, p.detail].join(" ").toLowerCase();
    return terms.every(q => text.includes(q));
  }).sort((a, b) => rank(a) - rank(b));
}

export function documents(raw, history) {
  const text = (raw ?? "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim();
  const sections = text.split(/(?=^##\s+)/m);
  const next = sections.filter(s => /^##\s+.*(다음|이어갈|남은|재개|다시 시작|다시 확인|할 일|후속|미해결|보류|TODO|next steps)/i.test(s));
  const notes = sections.filter(s => /^##\s+작업 메모\s*$/m.test(s));
  const historyRows = [];
  for (const row of (history ?? "").split(/\r?\n/)) {
    const cells = row.trim().split("|").slice(1, -1).map(cell => cell.trim());
    if (!/^\d{4}-\d\d-\d\d/.test(cells[0]) || cells.length < 2) continue;
    historyRows.push("**" + cells[0] + "**  \n" + cells.slice(1, -1).join(" · ") + "  \n" + cells.at(-1));
  }
  return {
    overview: [...notes, ...sections.filter(s => !notes.includes(s))].join("\n\n").trim(),
    next: next.join("\n\n").trim(),
    history: historyRows.length ? historyRows.join("\n\n---\n\n") : (history || "").trim(),
    count: historyRows.length
  };
}

export function appendNote(previous, name, date, text, task = false) {
  const nl = previous?.includes("\r\n") ? "\r\n" : "\n";
  const base = previous || "# " + name + " 작업 기억";
  const title = task ? "## 다음 할 일" : "## 작업 메모";
  const last = base.match(/^## .+$/gm)?.at(-1)?.trim();
  const gap = base.endsWith(nl + nl) ? "" : base.endsWith(nl) ? nl : nl + nl;
  const heading = last === title ? "" : title + nl + nl;
  return base + gap + heading + "- " + date + " · " + name + " · " + text.trim().replace(/[\r\n]+/g, " ") + nl;
}

// A group changes navigation only. Every action retains its original profile and folder.
export function groupsFor(projects, work, pins, recent, current) {
  const topics = Object.entries(work?.groups || {});
  const groups = new Map();
  for (const p of projects) {
    const source = key(p.memoryFolder || p.folder);
    const [id, topic] = topics.find(([, g]) => g.members.includes(source)) || [source, null];
    if (!groups.has(id)) groups.set(id, { id, name: topic?.name || p.name, hint: topic?.hint || "",
      members: [], archived: true, order: topic ? topics.findIndex(([k]) => k === id) : 999 });
    const group = groups.get(id);
    const brief = work?.items?.[source];
    group.members.push({ ...p, brief, label: p.ssh ? p.name : brief?.label || p.name,
      order: topic?.members.indexOf(source) ?? 0 });
    if (!p.archive) group.archived = false;
  }
  const result = [...groups.values()];
  for (const g of result) {
    g.members.sort((a,b) => a.order - b.order || Number(!!b.ssh) - Number(!!a.ssh));
    const byId = id => g.members.find(p => p.id === id);
    const pinned = pins.find(byId), last = recent.find(byId);
    g.current = byId(current?.id);
    g.primary = g.current || byId(pinned) || byId(last) || g.members[0];
    g.pinned = !!pinned;
    g.rank = pinned ? pins.indexOf(pinned) : g.current ? 1000 :
      last ? 2000 + recent.indexOf(last) : 3000 + g.order;
  }
  return result.sort((a,b) => a.rank - b.rank);
}

export function groupMatches(groups, search) {
  const words = search.trim().toLowerCase().split(/\s+/);
  return groups.flatMap(g => {
    const members = g.members.filter(p => {
      const text = [g.name, g.hint, p.name, p.label, p.detail, p.folder, p.ssh,
        p.brief?.title, p.brief?.result, p.brief?.next].join(" ").toLowerCase();
      return words.every(word => text.includes(word));
    });
    return members.length ? [{...g, members}] : [];
  });
}

const plain = s => (s || "").replace(/!?\[([^\]]*)\]\([^)\n]*\)/g, "$1")
  .replace(/[*`]/g,"").replace(/^[-#\d. ]+\s+/,"").trim();

export function historyEntries(text) {
  const rows = [];
  for (const raw of (text || "").split(/\r?\n/)) {
    const cols = raw.trim().split("|").slice(1, -1).map(s => s.trim());
    if (!/^\d{4}-\d\d-\d\d/.test(cols[0]) || cols.length < 3) continue;
    rows.push({ date: cols[0], topic: plain(cols.slice(1,-1).join(" · ")), ref: plain(cols.at(-1)) });
  }
  return rows;
}

export function entries(text) {
  let task = null;
  const records = [];
  for (const line of (text || "").split(/\r?\n/)) {
    if (/^## /.test(line)) task = line.trim() === "## 다음 할 일" ? true : line.trim() === "## 작업 메모" ? false : null;
    const m = task === null ? null : /^- (\d{4}-\d\d-\d\d) · (.*?) · (.+)$/.exec(line);
    if (m) records.push({ date:m[1], source:m[2], text:m[3], task });
  }
  return records.reverse();
}

// Notes appended by this panel don't invalidate the recorded evidence. If any of
// the underlying text changes, show a fresh extract and label the old brief.
export function sourceChanged(raw, brief) {
  const body = (raw || "").replace(/\r\n/g,"\n").trim();
  const prefix = body.slice(0, brief.size);
  const rest = body.slice(brief.size).replace(/^# .+ 작업 기억$/gm,"").trim();
  return prefix.length !== brief.size ||
    [...prefix].reduce((n,c) => n + c.codePointAt(0), 0) !== brief.check ||
    rest.split("\n").some(s => s.trim() && !/^## (작업 메모|다음 할 일)$|^- \d{4}-\d\d-\d\d · .+ · .+$/.test(s));
}

export function extract(raw) {
  const text = (raw || "").replace(/\r\n/g,"\n").trim();
  const parts = text.split(/(?=^##\s+)/m);
  const info = parts.filter(s => !/^## (작업 메모|다음 할 일)\s*$/m.test(s)).join("\n");
  const latest = info.match(/^\*\*(?!기록 범위)([^*\n]+)\*\*[^\n]*(\d{4}-\d\d-\d\d)[^\n]*\n+(.*)/m);
  const lines = info.split("\n").filter(s => s.trim() && !/^(#|\||\*\*기록 범위|원격 작업 위치)/.test(s)).map(plain);
  const paragraph = latest ? plain(latest[3]) : lines[0] || "";
  const sentences = paragraph.split(/(?<=[.!?。])\s+/);
  const step = sentences.find(s => /^(다음에는|다음은|우선|다음 단계)/.test(s)) ||
    documents(text, "").next.split("\n").filter(s => !/^#|^- \d{4}-\d\d-\d\d ·/.test(s)).map(plain).find(Boolean);
  const clip = (text,n) => text?.length > n ? text.slice(0,n-1) + "…" : text;
  return {title:clip(latest?.[1] || sentences[0],85), date:latest?.[2],
    result:clip(latest ? sentences.slice(0,2).join(" ") : sentences.slice(1,3).join(" "),170),
    next:clip(step?.split(/(?<=[.!?。])\s+/)[0],155), basis:[]};
}
