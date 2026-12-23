import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, checking, closeOverlay, focused, nextCommand, openOverlay, panes, props, run, setShared, shared, spaces, theme } from "herdr";
import { InboxFeed, InboxWindow, inboxCount } from "./inbox.js";
import { captureSessions, DeskTools, openDeskTools } from "./tools.js";

function action(id, label, tip, click, t) {
  return div().id(id).flex_none().px(6).h(21).flex().items_center().rounded(4)
    .border_1().border_color(t.border).cursor_pointer().hover(style => style.bg(t.hover).text_color(t.foreground))
    .tooltip(tip).on_click(click).child(label);
}

function countChip(color, label) {
  return h_flex().flex_none().gap(5).items_center().text_color(color)
    .child(div().size(5).rounded(1).bg(color)).child(label);
}

export default class NightDeskStatus extends View {
  init(_props, cx) {
    if (props()?.tools) {
      this.tools = new DeskTools(props().tools, cx);
      return;
    }
    if (props()?.inbox) {
      this.inbox = new InboxWindow();
      return;
    }
    if (props()?.needsInput || checking()) return;
    this.feed = new InboxFeed();
    this.feed.refresh(cx);
    cx.timer.every(6000, cx => this.feed.refresh(cx));
    captureSessions(cx);
    cx.timer.every(8000, cx => captureSessions(cx));
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (["search", "recover", "machines"].includes(command)) openDeskTools(command);
      }
    });
  }

  openInbox() {
    const point = this.inboxPoint;
    const width = 440;
    const height = 460;
    const at = point ? { x: Math.max(6, point.x - 300), y: Math.max(6, point.y - height - 8) } : undefined;
    openOverlay({ mod: "night-desk-status", kind: "window", key: "night-desk-inbox", width, height, at,
      props: { inbox: true } });
  }

  needsInput(list, t) {
    const panel = v_flex().id("night-desk-needs-input").size_full().min_h(0).p(8).gap(4).bg(t.chrome)
      .overflow_y_scrollbar();
    panel.child(div().p(4).text_size(11).font_semibold().text_color(t.foreground).child("Needs input"));
    for (const agent of list) {
      const name = agent.title || agent.program?.name || "Agent";
      panel.child(v_flex().id("night-desk-blocked-" + agent.address).p(5).gap(2).min_w(0).flex_none()
        .rounded(4).cursor_pointer().hover(style => style.bg(t.hover))
        .on_click(() => {
          closeOverlay(props()?.overlay);
          if (agent.pane) run("pane.focus", { pane: agent.pane });
          else run("terminal.peek", { terminal: agent.address });
        })
        .child(div().truncate().text_size(11).text_color(t.foreground).child(name))
        .child(div().truncate().text_size(10).text_color(t.muted).child(agent.space_name ?? "")));
    }
    if (!list.length) panel.child(div().p(4).text_size(11).text_color(t.muted).child("No agents need input"));
    return panel;
  }

  render() {
    const t = theme();
    if (this.tools) return this.tools.render(t);
    if (this.inbox) return this.inbox.render(t);
    const list = agents();
    const blocked = list.filter(agent => agent.status === "blocked");
    if (props()?.needsInput) return this.needsInput(blocked, t);

    const space = spaces().find(item => item.active);
    const pane = panes().find(item => item.pane === focused()?.pane);
    const branch = space?.branch || pane?.branch;
    const working = list.filter(agent => agent.status === "working").length;
    const done = list.filter(agent => agent.status === "done").length;
    const idle = list.length - working - done - blocked.length;
    const unread = inboxCount();
    const location = (icon, label) => h_flex().gap(5).min_w(0).items_center()
      .child(svg("mods/workspace-chrome/" + icon + ".svg").size(12).flex_none())
      .child(div().min_w(0).max_w(180).truncate().tooltip(label).child(label));

    return h_flex().id("night-desk-status").size_full().px(10).gap(9).items_center().bg(t.chrome)
      .on_window_mouse_move(event => {
        const drag = shared("night-desk.pane-drag");
        if (!drag || !event.bounds) return;
        const floor = shared("night-desk.pane-drag-floor");
        if (floor?.startedAt !== drag.startedAt || floor.y !== event.bounds.y) {
          setShared("night-desk.pane-drag-floor", { startedAt: drag.startedAt, y: event.bounds.y });
        }
      })
      .border_t(1).border_color(t.border).text_size(10.5).text_color(t.muted)
      .child(location(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(branch), bar => bar.child(location("branch", branch)))
      .when(working > 0, bar => bar.child(countChip("#89b4fa", working + " Working")))
      .when(blocked.length > 0, bar => bar.child(action("night-desk-needs-input-button",
        blocked.length + " Needs input", "See agents waiting for input",
        () => openOverlay({ mod: "night-desk-status", kind: "popup", width: 340,
          height: Math.min(400, 46 + blocked.length * 43), props: { needsInput: true } }), t)))
      .when(done > 0, bar => bar.child(countChip("#a6e3a1", done + " Done")))
      .when(idle > 0, bar => bar.child(countChip(t.muted, idle + " Idle")))
      .child(div().flex_1())
      .child(action("night-desk-search", "검색", "프로젝트와 Codex 대화 검색 · Ctrl+Shift+G",
        () => openDeskTools("search"), t))
      .child(action("night-desk-recovery", "복구", "재부팅 시 복구할 대화 · Ctrl+Shift+R",
        () => openDeskTools("recover"), t))
      .child(action("night-desk-machines", "장비", "장비 상태 및 사용량 · Ctrl+Shift+M",
        () => openDeskTools("machines"), t))
      .child(action("night-desk-inbox-button", unread ? "완료함 " + unread : "완료함", "미확인 Codex 완료 결과",
        () => this.openInbox(), t).on_mouse_down("left", event => { this.inboxPoint = event.position; })
        .when(unread > 0, chip => chip.text_color(t.accent).border_color(t.accent)))
      .child(action("night-desk-switcher-button", "Switcher", "Search and switch workspaces",
        () => run("mod.open", { name: "night-desk-switcher" }), t))
      .child(action("night-desk-help", "Hotkeys", "Show Herdr keyboard shortcuts", () => run("app.help"), t))
      .child(action("night-desk-commands", "Commands", "Open the command palette", () => run("app.palette"), t));
  }
}
