import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, closeOverlay, props, theme, window, shared, setShared, layout, settings,
  appHome, exec, notify, readTextFile, writeTextFile, checking, nextCommand } from "herdr";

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
  if (!lead?.program?.agent || tab.named) return base;
  const manual = shared(PANE_NAMES)?.[lead.pane]?.name || lead.name;
  if (manual) return manual;
  const live = clean(lead.title).replace(/\s+\|\s+[^|]+$/, "").trim();
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return telling ? live : base;
}

// A launcher belongs to an explicitly named, local space. Only the personal
// layout supplies profiles. A tab title or a remote workspace cannot opt in.
const sshProgram = () => window()?.platform === "windows" ? "C:\\Windows\\System32\\OpenSSH\\ssh.exe" : "ssh";
function projectFor(space) {
  if (!space?.named || space.machine) return null;
  const profile = props()?.projectLaunchers?.find(p => p.space === space.name);
  if (profile) return profile;
  const dir = path => {
    const value = String(path || "").replace(/\\/g, "/").replace(/\/+$/, "");
    return /^(?:[A-Za-z]:|\/\/)/.test(value) ? value.toLowerCase() : value;
  };
  const local = (shared("night-desk.projects") ?? []).find(p => p.name === space.name && dir(p.folder) === dir(space.folder));
  return local ? { folder: local.folder, space: local.name } : null;
}

// install.cmd leaves customized layouts in place. Add only missing pages on
// the first request, retaining the existing stack, sizes, profiles and menu.
function togglePanel(id) {
  const root = layout(), panel = find(root, "panel"), stack = find(panel, "panel-body");
  if (!panel || stack?.type !== "stack") return;
  if (!panel.hidden && stack.active === id) {
    run("layout.hide", { id: "panel" });
    return;
  }
  if ((id === "projects" || id === "memory") && (!find(stack,"projects") || !find(stack,"memory"))) {
    const next = JSON.parse(JSON.stringify(root));
    const pages = find(next,"panel-body");
    for (const page of ["projects","memory"]) {
      if (!find(pages,page)) pages.children.push({ id: page, type: "block", content: {
        mod: "night-desk-projects", props: page === "memory" ? { memoryPanel:true } : { launcherPanel:true }
      } });
    }
    pages.active = id;
    find(next,"panel").hidden = false;
    run("layout.set", { layout: next });
    return;
  }
  run("layout.select", { stack: "panel-body", child: id });
  run("layout.show", { id: "panel" });
}

export default class Tabs extends View {
  launchCodex(cx, space, project, place, fromLauncher = false) {
    if (!project || this.connecting) return;
    const launch = { folder: project.folder, argv: ["codex", "--no-daemon"] };
    if (!project.ssh) {
      if (place) run("terminal.open", { place, ...launch });
      else run("tab.new", { space: space.id, ...launch });
      return;
    }
    const tab = space?.tabs.find(t => t.active)?.id;
    const pane = panes().find(p => p.focused)?.pane;
    this.connecting = space?.id || project.space;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const { folder, ssh, user, host, remoteFolder } = project;
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(ssh) || !/^\/[A-Za-z0-9_./-]+$/.test(remoteFolder))
          throw new Error("프로젝트의 SSH 별칭과 경로를 확인하세요.");
        const guide = await readTextFile(folder + "/AGENTS.md");
        if (!guide || ![ssh, user + "@" + host, remoteFolder].every(value => guide.includes(value)))
          throw new Error("노트북 프로젝트의 AGENTS.md와 SSH 설정이 일치하지 않습니다.");
        const check = await exec(sshProgram(), ["-n", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
          "-o", "ConnectTimeout=8", ssh, "id -un && hostname && cd " + remoteFolder + " && pwd"],
          { cwd: folder, timeout: 16000 });
        if (check.code !== 0) throw new Error("SSH 연결 또는 원격 경로를 확인하세요.");
        if (check.stdout.trim().split(/\r?\n/).slice(-3).join("\n") !== [user, host, remoteFolder].join("\n"))
          throw new Error("SSH 계정, 장비 이름 또는 작업 경로가 설정과 다릅니다.");
        const current = spaces().find(s => s.active);
        if (fromLauncher) {
          if (current?.id !== space?.id) {
            notify({ title: "작업 화면이 바뀌어 Codex 실행을 취소했습니다", level: "info" });
            return;
          }
          const target = spaces().find(s => !s.machine && s.named && s.name === project.space);
          if (target) run("tab.new", { space: target.id, ...launch });
          else run("space.new", { machine: "", name: project.space, ...launch });
          return;
        }
        if (current?.id !== space.id || projectFor(current)?.ssh !== ssh ||
          (place && (!current.tabs.some(t => t.active && t.id === tab) || panes().find(p => p.focused)?.pane !== pane))) {
          notify({ title: "작업 화면이 바뀌어 Codex 실행을 취소했습니다", level: "info" });
          return;
        }
        // Start the normal local agent so Herdr still tracks its status and history.
        if (place) run("terminal.open", { place, ...launch });
        else run("tab.new", { space: current.id, ...launch });
      } catch (error) {
        notify({ title: project.space + " · Codex를 열지 못했습니다",
          body: String(error?.message || "SSH 연결과 노트북의 프로젝트 폴더를 확인하세요.").slice(0, 200), level: "error" });
      } finally { this.connecting = null; cx.notify(); }
    });
  }

  init(_props, cx) {
    if (props()?.dockPreview) return;
    // A private seed is imported once. After that only explicit UI changes affect the list.
    if (!checking() && shared("night-desk.projects") == null) cx.spawn(async () => {
      try {
        const raw = await readTextFile(appHome() + "/data/night-desk-projects.json");
        if (!raw || shared("night-desk.projects") != null) return;
        const seed = JSON.parse(raw);
        if (!Array.isArray(seed.projects)) return;
        setShared("night-desk.projects", seed.projects);
        if (Array.isArray(seed.pinned)) setShared("night-desk.projects.pins", seed.pinned);
      } catch { notify({ title: "프로젝트 목록을 읽지 못했습니다", level: "warning" }); }
    });
    // The personal layout specifies a local default. Remote sessions inherit their own cwd.
    if (!checking()) cx.spawn(async () => {
      for (;;) {
        const action = await nextCommand();
        const active = spaces().find(s => s.active);
        const machine = action === "localSpace" ? "" : active?.machine ?? "";
        const folder = props()?.startFolder;
        const start = machine || !folder ? {} : { folder };
        const project = projectFor(active);
        const shell = project?.ssh ? { folder: project.folder, argv: [sshProgram(), project.ssh] } :
          project ? { folder: project.folder } : start;
        if (action === "projects" || action === "memory") {
          togglePanel(action);
        } else if (/^projectAt\d+$/.test(action)) {
          const profile = props()?.projectLaunchers?.[Number(action.slice("projectAt".length))];
          if (profile?.ssh) this.launchCodex(cx, active, profile, null, true);
        } else if (action === "newTab") run("tab.new", { space: active?.id, ...shell });
        else if (["projectCodex", "projectCodexRight", "projectCodexDown"].includes(action))
          this.launchCodex(cx, active, project, action === "projectCodexRight" ? "right" : action === "projectCodexDown" ? "down" : null);
        else if (action === "newSpace" || action === "localSpace") run("space.new", { machine, ...start });
        else if (action === "right" || action === "down") {
          if (shell.folder) run("terminal.open", { place: action, ...shell });
          else run("pane.split", { direction: action });
        }
      }
    });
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
        const candidates = window()?.platform === "windows"
          ? [appHome() + "/data/night-desk/python/python.exe", "python", "py", "python3"] : ["python3", "python"];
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
    const project = projectFor(space);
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
    const allPanes = panes();
    const item = (c, i) => {
      const inTab = allPanes.filter(p => p.tab === c.id);
      const lead = inTab.find(p => p.focused && p.program?.agent) ?? inTab.find(p => p.program?.agent) ?? inTab[0];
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
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: layout()?.terminal_menu === "night-desk-menu" ? "night-desk-menu" : "menu", kind: "popup", width: 200, props: { tab: "tab", startFolder: props()?.startFolder, target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(195).truncate().tooltip(name).child(c.zoomed ? `${name} Z` : name))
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
    const enabled = [...(shared("workspace.panels") ?? ["files", "changes"]), "projects", "memory"];
    this.syncPanel(space, panel, body, enabled);
    const panelButton = (id, label, icon, hint) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(13).bg(on ? t.selected : t.chrome).text_color(on ? t.accent : t.muted).when(!!hint, el => el.tooltip(hint))
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => togglePanel(id)).child(svg(icon).size(14)).child(label);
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
      .when(Boolean(project), bar => bar.child(h_flex().id("project-codex").h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).text_color(t.accent).hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => run("night-desk-tabs.projectCodex"))
        .child(image("icons/codex.svg").size(14)).child(this.connecting === space?.id ? "SSH 확인 중…" : "Codex")))
      .child(button("tab-new", "+", () => openOverlay({ mod: layout()?.terminal_menu === "night-desk-menu" ? "night-desk-new-menu" : "new-menu", kind: "popup", width: project ? 278 : 250, height: 512,
        props: { startFolder: props()?.startFolder, project: project ? { id: space.id, ssh: project.ssh } : null } })))
      .child(panelButton("projects", "Projects", "mods/workspace-chrome/layers.svg", "프로젝트를 열거나 새 Codex 대화 시작"))
      .child(panelButton("memory", "Recap", "mods/workspace-chrome/file-text.svg", "프로젝트별 작업 요약과 다음 할 일 보기"))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
