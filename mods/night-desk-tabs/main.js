import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, closeOverlay, props, theme, window, shared, setShared, layout, settings,
  appHome, exec, notify, readTextFile, writeTextFile, checking } from "herdr";

const PANE_DRAG = "night-desk.pane-drag";
const PANE_BOXES = "night-desk.pane-drag-boxes";
const PANE_FLOOR = "night-desk.pane-drag-floor";
const PANE_TARGET = "night-desk.pane-drag-target";
const PANE_NAMES = "night-desk.names";
const PREVIEW_LABEL = { center: "자리 교환", left: "왼쪽에 분할", right: "오른쪽에 분할", up: "위쪽에 분할", down: "아래쪽에 분할" };

function contains(bounds, point) {
  return bounds && point.x >= bounds.x && point.y >= bounds.y
    && point.x < bounds.x + bounds.width && point.y < bounds.y + bounds.height;
}

function paneTarget(point, request, frame, floor) {
  if (frame?.startedAt !== request.startedAt || floor?.startedAt !== request.startedAt) return null;
  const boxes = Object.entries(frame.boxes);
  const matches = boxes.filter(([, box]) => box.y <= point.y && point.x >= box.x && point.x < box.x + box.width);
  const [pane, box] = matches.sort((a, b) => b[1].y - a[1].y)[0] ?? [];
  if (!pane || pane === request.pane) return null;
  const lower = boxes.map(([, rect]) => rect).filter(rect => rect.y > box.y && rect.x < box.x + box.width && box.x < rect.x + rect.width);
  const bottom = Math.min(floor.y, ...lower.map(rect => rect.y));
  if (point.y >= bottom || bottom <= box.y) return null;
  const x = (point.x - box.x) / box.width;
  const y = (point.y - box.y) / (bottom - box.y);
  const edge = [[x, "left"], [1 - x, "right"], [y, "up"], [1 - y, "down"]]
    .sort((a, b) => a[0] - b[0])[0];
  return { pane, direction: edge[0] < 0.23 ? edge[1] : "center",
    bounds: { x: box.x, y: box.y, width: box.width, height: bottom - box.y } };
}

function previewRect(target) {
  const { direction } = target;
  let { x, y, width, height } = target.bounds;
  if (direction === "left" || direction === "right") {
    width /= 2;
    if (direction === "right") x += width;
  } else if (direction === "up" || direction === "down") {
    height /= 2;
    if (direction === "down") y += height;
  }
  return { x: Math.round(x + 3), y: Math.round(y + 3), width: Math.round(width - 6), height: Math.round(height - 6) };
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export default class Tabs extends View {
  init() {
    if (props()?.dockPreview) return;
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now || checking()) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  trackDrop(event, cx) {
    const request = shared(PANE_DRAG);
    if (!request) return;
    if (event.pressed_button !== "left") { this.clearDrag(); return; }
    if (this.dropTab && !contains(this.dropTab.bounds, event.position)) {
      this.dropTab = null;
      cx.notify();
    }
    let next = contains(event.bounds, event.position) ? null
      : paneTarget(event.position, request, shared(PANE_BOXES), shared(PANE_FLOOR));
    if (next && next.direction !== "center" && !panes().some(item => item.pane === next.pane && item.terminal)) next = null;
    const previous = shared(PANE_TARGET);
    if (next?.pane !== previous?.pane || next?.direction !== previous?.direction) {
      setShared(PANE_TARGET, next && { pane: next.pane, direction: next.direction });
    }
    this.preview(next);
  }

  preview(target) {
    const rect = target && previewRect(target);
    const valid = rect && rect.width >= 16 && rect.height >= 16;
    const key = valid ? JSON.stringify([target.pane, target.direction, rect]) : null;
    if (key === this.previewKey) return;
    if (this.previewOverlay) closeOverlay(this.previewOverlay);
    this.previewOverlay = null;
    this.previewKey = key;
    if (!key) return;
    const zoom = settings().zoom || 1;
    this.previewOverlay = openOverlay({ mod: "night-desk-tabs", kind: "window", frame: "none",
      at: { x: rect.x, y: rect.y }, width: rect.width / zoom, height: rect.height / zoom,
      props: { dockPreview: target.direction } });
  }

  clearDrag() {
    this.preview(null);
    this.dropTab = null;
    setShared(PANE_DRAG, null);
    setShared(PANE_BOXES, null);
    setShared(PANE_FLOOR, null);
    setShared(PANE_TARGET, null);
  }

  releaseDrop(event, cx) {
    const request = shared(PANE_DRAG);
    if (!request) return;
    const onTabs = contains(event.bounds, event.position);
    const toTab = onTabs && contains(this.dropTab?.bounds, event.position) ? this.dropTab.id : null;
    const peer = onTabs ? null : paneTarget(event.position, request, shared(PANE_BOXES), shared(PANE_FLOOR));
    if (this.moving || (!onTabs && !peer) || toTab === request.fromTab
        || Date.now() - request.startedAt > 20000
        || Math.hypot(request.origin.x - event.position.x, request.origin.y - event.position.y) < 8) {
      this.clearDrag();
      return;
    }
    const target = peer && panes().find(pane => pane.tab === request.fromTab && pane.pane === peer.pane);
    if (peer && !target) { this.clearDrag(); return; }
    if (peer?.direction === "center") {
      this.clearDrag();
      run("pane.swap", { pane: request.pane, target: peer.pane });
      run("pane.focus", { pane: request.pane });
      return;
    }
    if (peer && !target.terminal) { this.clearDrag(); return; }
    this.moving = true;
    this.clearDrag();
    cx.notify();
    cx.spawn(async cx => {
      try {
        const script = appHome() + "/mods/night-desk-tabs/move-pane.py";
        const spec = { terminal: request.terminal, pane: request.pane, fromTab: request.fromTab, space: request.space,
          toTab: peer ? request.fromTab : toTab, toPane: peer?.pane, direction: peer?.direction };
        const candidates = window()?.platform === "windows" ? ["python", "py", "python3"] : ["python3", "python"];
        let outcome = null;
        for (const command of candidates) {
          const result = await exec(command, [script, JSON.stringify(spec)], { timeout: 45000 }).catch(() => null);
          if (result?.code !== 0 || !result.stdout) continue;
          outcome = JSON.parse(result.stdout);
          break;
        }
        if (outcome?.pane && outcome.pane !== request.pane) await this.moveName(request.pane, outcome.pane);
        if (outcome?.result === "restored") notify({ title: "창을 원래 탭으로 돌렸습니다", level: "warning" });
        else if (!["moved", "skipped"].includes(outcome?.result)) {
          notify({ title: "탭 이동을 확인하지 못했습니다", body: "터미널 " + request.terminal, level: "warning" });
        }
      } catch { notify({ title: "탭 이동을 확인하지 못했습니다", body: "터미널 " + request.terminal, level: "warning" }); }
      finally { this.moving = false; cx.notify(); }
    });
  }

  async moveName(from, to) {
    const names = shared(PANE_NAMES) ?? {};
    if (!names[from]) return;
    const file = appHome() + "/night-desk-names.json";
    const current = await readTextFile(file).catch(() => null);
    const latest = { ...(shared(PANE_NAMES) ?? {}) };
    if (!latest[from]) return;
    latest[to] ??= latest[from];
    delete latest[from];
    setShared(PANE_NAMES, latest);
    await writeTextFile(file, JSON.stringify(latest, null, 2), current).catch(() => {});
  }

  render() {
    const t = theme();
    const preview = props()?.dockPreview;
    if (preview) return div().size_full().flex().items_center().justify_center().rounded(6)
      .border(2).border_color("#a7ceff").bg("#89b4fa4a")
      .child(div().px(11).py(5).rounded(5).bg("#192a44").text_color("#e3efff").text_size(12)
        .font_semibold().child(PREVIEW_LABEL[preview] || "여기에 놓기"));
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const dragging = shared(PANE_DRAG);
    const dropTab = dragging && shown.find(tab => tab.id === this.dropTab?.id);
    const dropHint = dropTab?.id === dragging?.fromTab && dropTab ? "현재 탭"
      : dropTab ? "탭에 붙이기 · " + dropTab.name : "+ 새 탭에 놓기";
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const lead = panes().find(p => p.tab === c.id && p.program?.agent) ?? panes().find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .when(dragging && this.dropTab?.id === c.id && c.id !== dragging.fromTab,
          el => el.bg(t.selected).border_color(t.accent))
        .on_mouse_move((event, cx) => {
          if (!shared(PANE_DRAG) || event.pressed_button !== "left") return;
          const changed = this.dropTab?.id !== c.id;
          this.dropTab = { id: c.id, bounds: event.bounds };
          if (changed) cx.notify();
        })
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (this.moving || shared(PANE_DRAG)) return;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    this.syncPanel(space, panel, body, enabled);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14)).child(label);
    };
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_window_mouse_move((event, cx) => this.trackDrop(event, cx))
      .on_window_mouse_up("left", (event, cx) => this.releaseDrop(event, cx))
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      .when(Boolean(dragging) || this.moving, bar => bar.child(div().h(24).w(160).px(7).rounded(4).flex_none().flex().items_center().justify_center()
        .bg(t.selected).text_color(t.accent).text_size(10).child(div().min_w(0).truncate().child(this.moving ? "창 이동 중…" : dropHint))))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
