// Run with node --experimental-default-type=module tests/night_desk_projects.mjs
import assert from "node:assert/strict";
import { catalog, activeProject, matchSpace, visibleProjects, documents, appendNote, groupsFor, groupMatches,
  historyEntries, entries, extract, sourceChanged }
  from "../mods/night-desk-projects/model.js";

const [device, a, b] = catalog([{space: "DEVICE", ssh: "device", folder: "C:\\Work\\Device"}], [
  { name: "lab", folder: "C:\\Work\\Lab", detail: "형상 비교", archive: true, ssh: "ignored" },
  { name: "lab", folder: "C:/Work/Lab/old" },
  { name: "duplicate", folder: "c:/work/lab/" }
]);
const list = [device, a, b];
assert.equal(a.ssh, undefined);
const unix = catalog([], [{name:"A", folder:"/work/A"}, {name:"a", folder:"/work/a"}]);
assert.equal(unix.length, 2);
assert.equal(activeProject(unix, {}, "/work/A/tests").name, "A");
assert.equal(catalog([], [a, { ...a, folder: "c:/work/lab/" }]).length, 1);
assert.equal(matchSpace(device, [{ named: true, name: "DEVICE", machine: "other" }]), undefined);
assert.equal(matchSpace(device, [{ named: false, name: "DEVICE" }]), undefined);
assert.equal(activeProject(list, { named: true, name: "DEVICE" }, a.folder), device);
assert.equal(activeProject(list, { machine: "server" }, a.folder), null);
assert.equal(activeProject(list, {}, "C:/Work/LabX"), null);
assert.equal(activeProject(list, {}, "C:/Work/Lab/old/src"), b);
assert.equal(activeProject(list, { named: true, name: "lab", folder: a.folder }, b.folder), a);
assert.deepEqual(visibleProjects(list, "Lab 비교", [], []), [a]);
assert.deepEqual(visibleProjects(list, "", [a.id], [b.id]), [a, b, device]);

const base = "# 기록\r\n\r\n## 다시 확인할 순서\r\n\r\n기준값 점검\r\n";
const entry = appendNote(base, "lab", "2026-01-01", "결정 1");
const extra = appendNote(entry, "lab", "2026-01-02", "결정 2");
const final = appendNote(extra, "lab", "2026-01-02", "새 시편 비교", true);
assert.ok(final.startsWith(base));
assert.equal(final.match(/## 작업 메모/g).length, 1);
assert.doesNotMatch(final, /(?<!\r)\n/);
const docs = documents(final, "| 날짜 | 설명 | ID |\n|---|---|---|\n| 2026-01-03 | 요약 | abc-1 |\n");
assert.ok(docs.overview.includes("결정 1"));
assert.ok(docs.next.includes("새 시편 비교"));
assert.ok(docs.next.includes("기준값 점검"));
assert.ok(!docs.next.includes("결정 2"));
assert.equal(docs.count, 1);
assert.ok(docs.history.includes("abc-1"));
assert.equal(documents(null, null).count, 0);
assert.ok(appendNote(null, "lab", "2026-01-03", "처음").startsWith("# lab 작업 기억"));

const linked = { ...device, memoryFolder: a.folder };
const work = {
  groups: { bench: { name: "분석", hint: "형상", members: [a.id, b.id] } },
  items: { [a.id]: { title: "기준 결과" }, [b.id]: { label: "이전 판본", title: "과거 결과" } }
};
const groups = groupsFor([a, linked, b], work, [device.id, a.id], [], null);
assert.equal(groups.length, 1);
assert.equal(groups[0].members.length, 3);
assert.equal(groups[0].primary.ssh, "device");
assert.equal(groups[0].members[0].brief, work.items[a.id]);
assert.equal(groupMatches(groups,"과거 판본")[0].members[0].id, b.id);
assert.equal(groupsFor([linked, a, b], {}, [], [], null).length, 2);
assert.equal(groupsFor([linked, a, b], work, [], [], b)[0].primary.folder, b.folder);
assert.equal(historyEntries("| 2026-01-03 | 요약 | abc-1 |")[0].topic, "요약");
assert.equal(entries(final).length, 3);
assert.equal(entries(final)[0].task, true);
const body = base.replace(/\r\n/g,"\n").trim();
const brief = { size: body.length, check: [...body].reduce((n,c)=>n+c.codePointAt(0),0) };
assert.equal(sourceChanged(final,brief),false);
assert.equal(sourceChanged(final.replace("기준값","수정값"),brief),true);
assert.equal(extract("## 바로 이어갈 일\n\n**최신 결과** · 2026-12-23\n\n실험을 마쳤다. 다음에는 조건을 바꾼다.").next, "다음에는 조건을 바꾼다.");
export const passed = true;
