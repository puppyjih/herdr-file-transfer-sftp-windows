import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, appHome, checking, closeOverlay, exec, openOverlay, panes, props, setShared, shared, spaces, terminals, window } from "herdr";

const SNAPSHOT = "night-desk.inbox.snapshot";
const RECEIPTS = "night-desk.inbox.receipts";
const TRACKED = "inbox-tracked-v1";
const START = "inbox-start-v1";
const PAGE_SIZE = 40;
const RECAP = "night-desk.recap.auto";

const folderKey = path => String(path || "").replace(/\\/g,"/").replace(/^\/\/\?\//,"").replace(/\/+$/,"").toLowerCase();
// A preview panel can show a different project. Only use the source
// terminal's own working directory and registered local project roots.
export function sourceProject(cwd, projects) {
  const dir = folderKey(cwd);
  return projects.filter(p=>!p.ssh && !p.archive).map(p=>folderKey(p.folder))
    .filter(base => base && (dir === base || dir.startsWith(base+"/")))
    .sort((a,b)=>b.length-a.length)[0] || "";
}

function listState() {
  const snapshot = shared(SNAPSHOT);
  const receipts = shared(RECEIPTS) ?? {};
  const groups = snapshot?.groups ?? [];
  const unread = row => receipts[row.id] === undefined ? row.at >= snapshot?.start : receipts[row.id] === false;
  return { snapshot, groups, unread };
}

export function inboxCount() {
  const { groups, unread } = listState();
  return groups.filter(group => group.results.some(unread)).length;
}

function mark(rows, read) {
  const receipts = { ...(shared(RECEIPTS) ?? {}) };
  for (const row of rows) receipts[row.id] = read;
  setShared(RECEIPTS, receipts);
}

function action(id, label, click, t, selected = false) {
  return div().id(id).h(23).px(6).rounded(4).flex_none().flex().items_center().cursor_pointer()
    .border_1().border_color(selected ? t.accent : t.border).text_color(selected ? t.accent : t.muted)
    .text_size(10.5).hover(style => style.bg(t.hover)).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((event, cx) => { cx.stop_propagation(); click(event, cx); }).child(label);
}

function dateTime(seconds) {
  const d = new Date(seconds * 1000);
  const pad = n => String(n).padStart(2, "0");
  const time = pad(d.getHours()) + ":" + pad(d.getMinutes());
  return d.toDateString() === new Date().toDateString() ? time : (d.getMonth() + 1) + "/" + d.getDate() + " " + time;
}

export class InboxFeed {
  constructor() {
    this.start = Number(localStorage.getItem(START));
    if (!(this.start > 0) && !checking()) {
      this.start = Math.floor(Date.now() / 1000);
      localStorage.setItem(START, String(this.start));
    }
    this.trackedText = localStorage.getItem(TRACKED) || "{}";
    try { this.tracked = JSON.parse(this.trackedText) ?? {}; }
    catch { this.tracked = {}; }
  }

  refresh(cx) {
    if (checking() || this.loading) return;
    this.loading = true;
    cx.spawn(async cx => {
      try {
        const byPane = new Map(panes().map(pane => [pane.pane, pane]));
        const byAddress = new Map(terminals().map(terminal => [terminal.address, terminal]));
        const remoteSpaces = new Set(spaces().filter(space => space.machine).map(space => space.id));
        const projects = shared("night-desk.projects") || [];
        const targets = agents().filter(agent => !agent.address.includes("/") && !remoteSpaces.has(agent.space)
          && /codex/i.test(agent.app || agent.program?.name || ""))
          .map(agent => {
            const cwd = byPane.get(agent.pane)?.cwd || byAddress.get(agent.address)?.cwd;
            return { address:agent.address, title:agent.title || byAddress.get(agent.address)?.title,
              space:agent.space_name, spaceId:agent.space, cwd, project:sourceProject(cwd,projects) };
          })
          .filter(target => target.title && target.cwd);
        const request = JSON.stringify({ targets, tracked: this.tracked, autoRecap:true });
        const script = appHome() + "/mods/night-desk-activity/codex-children.py";
        const candidates = this.python ? [this.python] : window()?.platform === "windows"
          ? [appHome() + "/data/night-desk/python/python.exe", "python", "py", "python3"] : ["python3", "python"];
        for (const python of candidates) {
          const result = await exec(python, ["-B", script, "inbox", request], { timeout: 9000 }).catch(() => null);
          if (result?.code !== 0 || !result.stdout) continue;
          const data = JSON.parse(result.stdout);
          this.python = python;
          const recap = data.recap || {error:"unavailable"};
          this.publishRecap(recap.error ? {...shared(RECAP),error:recap.error} : {...recap,python});
          const tracked = JSON.stringify(data.tracked);
          if (this.trackedText !== tracked) {
            this.tracked = data.tracked;
            this.trackedText = tracked;
            localStorage.setItem(TRACKED, tracked);
          }
          const next = { start: this.start, groups: data.groups, python };
          const signature = JSON.stringify(next);
          if (signature !== this.signature || shared(SNAPSHOT)?.error) {
            this.signature = signature;
            setShared(SNAPSHOT, next);
          }
          return;
        }
        this.reportError();
      } catch { this.reportError(); }
      finally { this.loading = false; }
    });
  }

  publishRecap(value) {
    const signature = JSON.stringify(value);
    if (this.recapSignature === signature) return;
    this.recapSignature = signature;
    setShared(RECAP,value);
  }

  reportError() {
    this.publishRecap({...shared(RECAP),error:"unavailable"});
    const current = shared(SNAPSHOT) ?? { start: this.start, groups: [] };
    if (!current.error) setShared(SNAPSHOT, { ...current, error: true });
  }
}

export class InboxWindow {
  constructor() {
    this.all = false;
    this.limit = PAGE_SIZE;
    this.expanded = new Set();
  }

  openResult(group, result, python, variant) {
    openOverlay({ mod: "night-desk-activity", kind: "dialog", width: 570, height: 480,
      props: { subagentResult: { parent: group.root, child: result.child, turn: result.turn,
        name: result.name, status: "done", parentTitle: group.space || group.title, address: group.address,
        variant: result.child === group.root ? null : variant, python } } });
  }

  resultRow(result, group, index, t, unread, python) {
    const pending = unread(result);
    return h_flex().id("inbox-result-" + result.id).min_w(0).px(5).py(5).gap(7).items_center().rounded(4)
      .cursor_pointer().hover(style => style.bg(t.hover))
      .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
      .on_click(() => this.openResult(group, result, python, index))
      .child(div().size(5).rounded_full().flex_none().bg(pending ? t.accent : t.border))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().truncate().text_size(11).text_color(t.foreground).child(result.child === group.root ? "메인 답변" : result.name))
        .child(div().truncate().text_size(10).text_color(t.muted).child(result.preview)))
      .child(action("inbox-mark-" + result.id, pending ? "읽음" : "다시 미확인", () => mark([result], pending), t));
  }

  groupCard(group, unread, t, python) {
    const pending = group.results.filter(unread);
    const opened = this.expanded.has(group.id);
    const summary = (pending[0] ?? group.results[0]).preview;
    const single = group.results.length === 1;
    const subtitle = group.space && group.space !== group.title ? group.space + " · " + summary : summary;
    const preview = h_flex().id("inbox-group-" + group.id).gap(8).min_w(0).px(7).py(6).items_start()
      .cursor_pointer().rounded(5).hover(style => style.bg(t.hover))
      .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        if (single) { this.openResult(group, group.results[0], python, 0); return; }
        if (opened) this.expanded.delete(group.id); else this.expanded.add(group.id);
        cx.notify();
      })
      .child(div().size(6).mt(4).rounded_full().flex_none().bg(pending.length ? t.accent : t.border))
      .child(v_flex().flex_1().min_w(0).gap(3)
        .child(div().font_semibold().text_size(12).text_color(t.foreground).truncate().child(group.title))
        .child(div().text_size(10.5).text_color(t.muted).truncate().child(subtitle)))
      .child(v_flex().flex_none().items_end().gap(3).text_size(10).text_color(t.muted)
        .child(div().child(dateTime(group.at)))
        .when(single && this.all, col => col.child(action("inbox-mark-" + group.results[0].id,
          pending.length ? "읽음" : "다시 미확인", () => mark(group.results, pending.length > 0), t)))
        .when(!single, col => col.child(div().child((pending.length ? pending.length + " 미확인 " : group.results.length + "개 ") + (opened ? "▾" : "▸")))));
    const card = v_flex().w_full().flex_none().min_w(0).rounded(5).border_1().border_color(t.border).bg(t.surface).child(preview);
    if (opened) {
      card.child(v_flex().px(7).pb(5).gap(2)
        .children(group.results.map((row, i) => this.resultRow(row, group, i, t, unread, python))));
    }
    return card;
  }

  render(t) {
    const { snapshot, groups, unread } = listState();
    const pending = groups.filter(group => group.results.some(unread));
    const listed = this.all ? groups : pending;
    const list = v_flex().id("night-desk-inbox-list").flex_1().min_h(0).w_full().px(10).py(8).gap(5).overflow_y_scrollbar();
    if (snapshot?.error) list.child(div().text_color("#f38ba8").text_size(11).child("Codex 완료 기록을 불러오지 못했습니다."));
    if (!listed.length && !snapshot?.error) list.child(div().px(4).py(8).text_color(t.muted).text_size(12)
      .child(snapshot ? this.all ? "완료 기록이 없습니다." : "미확인 결과가 없습니다." : "완료 기록을 불러오는 중…"));
    list.children(listed.slice(0, this.limit).map(group => this.groupCard(group, unread, t, snapshot?.python)));
    if (listed.length > this.limit) list.child(action("inbox-more", "더 보기", (_e, cx) => { this.limit += PAGE_SIZE; cx.notify(); }, t));
    return v_flex().id("night-desk-inbox").size_full().min_h(0).bg(t.background)
      .child(h_flex().h(38).flex_none().px(10).gap(5).items_center().border_b(1).border_color(t.border).bg(t.chrome)
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child("완료함"))
        .child(action("inbox-unread-tab", "미확인 " + pending.length, (_e, cx) => { this.all = false; this.limit = PAGE_SIZE; cx.notify(); }, t, !this.all))
        .child(action("inbox-all-tab", "전체", (_e, cx) => { this.all = true; this.limit = PAGE_SIZE; cx.notify(); }, t, this.all))
        .child(action("inbox-close", "×", () => closeOverlay(props()?.overlay), t)))
      .child(list)
      .when(pending.length > 0, el => el.child(h_flex().h(36).flex_none().px(10).items_center().justify_end()
        .border_t(1).border_color(t.border)
        .child(action("inbox-mark-all", "모두 읽음", () => mark(pending.flatMap(group => group.results.filter(unread)), true), t))));
  }
}
