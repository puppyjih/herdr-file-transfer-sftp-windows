// Local civil time also handles days that aren't exactly 24 hours long.
export function shiftAt(hour) {
  if (hour < 6 || hour >= 20) return "Night";
  if (hour < 10) return "Morning";
  return hour < 17 ? "Day" : "Sunset";
}

export function officeReport(snapshot, receipts, agents, now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000;
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() / 1000;
  const completed = new Set(), pending = new Set(), latest = new Map();
  const active = new Set(agents.filter(a => a.status === "working").map(a => a.address));
  for (const group of snapshot?.groups || []) {
    for (const row of group.results) {
      const read = receipts?.[row.id];
      if (read === false || (read === undefined && row.at >= snapshot.start)) pending.add(group.id);
      // One task per main answer, even when a child reports before or after it.
      if (row.child !== group.root) continue;
      if (row.at >= start && row.at < end) completed.add(group.id);
      const age = now.getTime() - row.at * 1000;
      if (age >= 0 && age < 12000) latest.set(group.address, group.root);
    }
  }
  return { shift: shiftAt(now.getHours()), clock: [now.getHours(), now.getMinutes()].map(n => String(n).padStart(2,"0")).join(":"),
    finished: snapshot && !snapshot.error ? completed.size : null, working: active.size, unread: pending.size, latest };
}

export function deskStatus(agent, family, report) {
  if (agent.status === "blocked" || agent.status === "working") return agent.status;
  if (agent.status === "failed" || agent.status === "error" || family?.failed) return "failed";
  const delivery = report.latest.get(agent.address);
  if (delivery && (!family?.root || delivery === family.root)) return "filing";
  return agent.status === "done" ? "done" : "idle";
}
