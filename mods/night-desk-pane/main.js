// A desk nameplate as the pane header: the agent's pixel pet, its job title, status and folder.
import { View, div, svg } from "gpui-kit";
import { h_flex, InputState, Input } from "gpui-base";
import { agents, panes, props, run, theme, home, layout, shared, setShared, spaces, appHome, readTextFile, writeTextFile, checking } from "herdr";
import { portrait } from "./portrait.js";

const ROLES = [
  [/hermes/i, "Chief of Staff"], [/claude/i, "Staff Engineer"], [/codex/i, "Code Reviewer"],
  [/opencode/i, "Platform Engineer"], [/antigravity|^agy$/i, "Systems Architect"],
];
const ROLE = p => ROLES.find(([key]) => key.test(p.program?.key ?? ""))?.[1]
  ?? (p.program?.shell ? "Terminal" : p.program?.name ?? "Contractor");
const PANE_DRAG = "night-desk.pane-drag";
const PANE_BOXES = "night-desk.pane-drag-boxes";
const PANE_TARGET = "night-desk.pane-drag-target";
const DROP_LABEL = { center: "자리 교환", left: "왼쪽에 놓기", right: "오른쪽에 놓기", up: "위에 놓기", down: "아래에 놓기" };

function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) { const f = paneFrame(child); if (f) return f; }
  return null;
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

// A Codex title typically includes an animated prefix and a duplicate folder.
export function taskTitle(p, agent, custom) {
  if (custom?.name || p.name) return custom?.name || p.name;
  if (agent || p.program?.agent) {
    for (const raw of [agent?.title, p.title]) {
      const s = String(raw || "").replace(/^[\u2800-\u28ff✦✧⚡●◌\s]+/u, "")
        .replace(/^\[ [!.] \] /, "").replace(/\s+\|\s+[^|]+$/, "").trim();
      if (s && s !== p.terminal && !/^(?:\d+$|[~\/]|[a-z]:\\)/i.test(s) &&
          s.toLowerCase() !== p.program?.name?.toLowerCase() && s.toLowerCase() !== p.program?.key) return s;
    }
  }
  return ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
}

export default class NightDeskPane extends View {
  init(_props, cx) {
    this.hovered = false;
    this.editing = null;
    this.file = `${appHome()}/night-desk-names.json`;
    // Shared with the office list, so a new name shows there too; the file keeps it across restarts.
    if (!checking()) cx.spawn(async (cx) => {
      if (shared("night-desk.names")) return;
      const raw = await readTextFile(this.file).catch(() => null);
      try { const v = JSON.parse(raw ?? "{}"); if (v && typeof v === "object" && !shared("night-desk.names")) { setShared("night-desk.names", v); cx.notify(); } } catch {}
    });
    this.input = InputState.new({ placeholder: "" });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("blur", (_e, cx) => { if (this.editing) { this.editing = null; cx.notify(); } });
  }

  // Click the name or the job title to rename it; an empty name restores the default.
  start(field, pane, current, cx) {
    this.editing = { field, pane };
    this.input.set_value(current);
    cx.notify();
    cx.timer.after(40, () => this.input.focus());
  }

  commit(cx) {
    const e = this.editing;
    if (!e) return;
    const v = this.input.value().trim().slice(0, 40);
    const names = { ...(shared("night-desk.names") ?? {}) };
    const mine = { ...(names[e.pane] ?? {}) };
    if (v) mine[e.field] = v; else delete mine[e.field];
    if (Object.keys(mine).length) names[e.pane] = mine; else delete names[e.pane];
    setShared("night-desk.names", names);
    const text = JSON.stringify(names, null, 2);
    cx.spawn(async () => { const raw = await readTextFile(this.file).catch(() => null); await writeTextFile(this.file, text, raw).catch(() => {}); });
    this.editing = null;
    cx.notify();
  }

  me() { return panes().find((p) => p.pane === props()?.pane); }

  button(t, id, icon, command, args) {
    return div().id(id).p(3).rounded(5).text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (command === "pane.split" && spaces().some(s => s.active && !s.machine)) {
          run("pane.focus", { pane: args.pane });
          run("night-desk-tabs." + args.direction);
        } else run(command, args);
      })
      .child(svg(`mods/night-desk-pane/${icon}.svg`).size(14));
  }

  trackPaneDrag(p, event) {
    if (event.pressed_button !== "left") {
      this.press = null;
      return;
    }
    if (this.press && !this.dragged && Math.hypot(event.position.x - this.press.origin.x,
                                                 event.position.y - this.press.origin.y) >= 8) {
      this.dragged = true;
      setShared(PANE_DRAG, this.press);
    }
    const drag = shared(PANE_DRAG);
    if (!drag || drag.fromTab !== p.tab || !event.bounds) return;
    const frame = shared(PANE_BOXES);
    const boxes = frame?.startedAt === drag.startedAt ? frame.boxes : {};
    const old = boxes[p.pane];
    const bounds = event.bounds;
    if (old && old.x === bounds.x && old.y === bounds.y && old.width === bounds.width && old.height === bounds.height) return;
    setShared(PANE_BOXES, { startedAt: drag.startedAt, boxes: { ...boxes, [p.pane]: bounds } });
  }

  render(cx) {
    const t = theme();
    const p = this.me();
    if (!p) return div();
    const pane = p.pane;
    const agent = agents().find(item => item.pane === pane);
    const address = agent?.address ?? (p.program?.agent ? p.terminal : null);
    const st = agent?.status ?? p.status;
    const space = spaces().find(item => item.active);
    const canDrag = p.terminal && !p.terminal.includes("/") && space && !space.machine && space.tabs.some(tab => tab.id === p.tab)
      && (space.tabs.length > 1 || panes().filter(item => item.tab === p.tab && item.terminal).length > 1);
    const target = shared(PANE_DRAG) && shared(PANE_TARGET);
    const targetLabel = target?.pane === pane ? DROP_LABEL[target.direction] : null;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    const fileBrowser = p.mod === "files-transfer-windows";
    const avatar = fileBrowser ? svg("mods/workspace-chrome/folder.svg").size(18).text_color(t.accent) : address
      ? portrait(address, 30)
      : div().flex_none().size(24).rounded(6).bg(t.raised).flex().items_center().justify_center().text_size(12).text_color(t.muted).child(">_");
    const custom = (shared("night-desk.names") ?? {})[pane] ?? {};
    const title = fileBrowser ? (custom.name ?? "파일 탐색기") : taskTitle(p, agent, custom);
    const chip = (text, color, spin) => h_flex().flex_none().gap(5).px(8).h(20).items_center().rounded(10).bg(color + "26").text_size(10.5).font_semibold().text_color(color)
      .when(Boolean(spin), el => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(color).spin(900)))
      .child(text);
    const status = st === "working" ? chip("typing", "#89b4fa", true)
      : st === "blocked" ? chip("needs you", t.blocked ?? "#e8744f")
      : st === "done" ? chip("shipped", t.done ?? "#8ec07c")
      : address ? chip("on break", t.dim ?? "#9a8f86") : null;
    const edit = (field, el, width) => this.editing?.pane === pane && this.editing.field === field
      ? div().id(`pe-${pane}-${field}`).flex_none().w(width).h(22).px(7).flex().items_center().rounded(5).border_1().border_color(t.accent)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.input).h_full().text_size(11.5).text_color(t.foreground))
      : el.cursor_text().hover((s) => s.bg(t.hover)).tooltip((field === "name" ? title : (custom.role ?? ROLE(p))) + " · 클릭해서 수정, 비우면 자동 표시")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            if (!this.dragged) this.start(field, pane, field === "role" ? (custom.role ?? ROLE(p)) : title, cx);
          });
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(9)
      .items_center()
      .bg(t.background)
      .when(Boolean(targetLabel), el => el.bg(t.selected))
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => { if (!this.dragged) run("pane.focus", { pane }); })
      .when(Boolean(canDrag), el => el.cursor_grab()
        .on_mouse_down("left", event => {
          this.dragged = false;
          this.press = this.editing ? null : { pane, terminal: p.terminal, fromTab: p.tab, space: space.id,
            origin: event.position, startedAt: Date.now() };
        })
        .on_window_mouse_up("left", () => { this.press = null; }))
      .when(!bottom, el => el.on_window_mouse_move((event) => this.trackPaneDrag(p, event)))
      .child(avatar)
      .child(h_flex().min_w(0).gap(7).items_center()
        .child(edit("name", div().id(`pn-${pane}`).min_w(0).truncate().max_w(320).px(3).rounded(4).font_semibold().text_color(t.foreground).child(title), 170))
        .when(!fileBrowser, group=>group.child(edit("role", div().id(`pr-${pane}`).flex_none().px(7).h(19).flex().items_center().rounded(5).bg("#89b4fa1f").text_size(10.5).text_color("#b4befe").child(custom.role ?? ROLE(p)), 120))))
      .child(div().flex_1().truncate().text_color(t.dim).child(folder(p.cwd)))
      .when(Boolean(targetLabel), el => el.child(div().flex_none().text_size(10).text_color(t.accent).child(targetLabel)))
      .when(Boolean(status), el => el.child(status))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }
}
