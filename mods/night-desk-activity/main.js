import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { agents, appHome, checking, exec, openOverlay, panes, props, run, setAgentOrder, setShared, settings, shared, spaces, terminals, theme, window } from "herdr";
import { scene, yHorizon } from "./scene.js";
import { shiftAt, deskStatus, showDesk, deskSeats, settleAction } from "./office.js";
import { assignAnimals, character } from "./characters.js";
import { SubagentResult } from "./subagent-result.js";

const DESK_HEIGHT = 136;
const FAMILY_HEIGHT = 116;
const POSITIONS_KEY = "desk-positions";
const ANIMALS_KEY = "night-desk.animals";
const STATUS = {
  failed: { label: "Error", color: "#f38ba8", order: 0 },
  blocked: { label: "입력 대기", color: "#ffcf83", order: 0 },
  coding: { label: "코드 작성 중", color: "#82f3ce", order: 1 },
  reading: { label: "파일 분석 중", color: "#ffda97", order: 1 },
  working: { label: "Working", color: "#89b4fa", order: 1 },
  done: { label: "Done", color: "#a6e3a1", order: 2 },
  idle: { label: "Idle", color: "#a6adc8", order: 3 },
};
const CHILD_STATUS = {
  ...STATUS,
  stopped: { label: "Stopped", color: "#e5bc8c" },
  failed: { label: "Failed", color: "#f38ba8" },
};
const STATUS_ERROR = {
  codex_missing: "Codex CLI was not found.",
  python_missing: "Python was not found.",
  chatgpt_login_required: "Sign in to Codex with ChatGPT.",
  timeout: "Codex did not reply. Try Refresh.",
  api_unavailable: "This Codex CLI does not expose quotas.",
  no_windows: "Codex returned no usage window.",
};

function windowLabel(limit) {
  const value = limit.minutes;
  if (!value) return limit.kind === "secondary" ? "Secondary" : "Primary";
  if (value % 1440 === 0) return (value / 1440) + "d";
  if (value % 60 === 0) return (value / 60) + "h";
  return value + "m";
}

function resetTime(timestamp) {
  if (!timestamp) return "";
  const date = new Date(timestamp * 1000);
  const two = value => String(value).padStart(2, "0");
  return two(date.getMonth() + 1) + "/" + two(date.getDate()) + " " + two(date.getHours()) + ":" + two(date.getMinutes());
}

function button(id, label, tip, onClick, t, selected = false) {
  return div().id(id).h(23).px(6).flex().items_center().justify_center().rounded(4)
    .border_1().border_color(selected ? t.accent : t.border)
    .text_size(10).text_color(selected ? t.accent : t.foreground)
    .bg(selected ? t.selected : t.surface).cursor_pointer()
    .hover(style => style.bg(t.hover)).tooltip(tip).on_click(onClick).child(label);
}

function agentName(agent, tab, terminal, customName) {
  if (customName || agent.pane_name) return customName || agent.pane_name;
  const title = String(agent.title || terminal?.title || "").replace(/^[\u2800-\u28ff✦✧⚡●◌\s]+/u, "")
    .replace(/\s+\|\s+[^|]+$/, "").trim();
  if (title && !/^(?:(?:\d+|codex|claude)$|[~\/]|[a-z]:\\)/i.test(title)) return title;
  if (tab?.named && tab.name) return tab.name;
  return terminal?.name || agent.program?.name || agent.app || agent.address;
}

function familyTarget(agent, pane, terminal) {
  const title = String(agent.title || terminal?.title || "").replace(/^[\u2800-\u28ff✦✧⚡●◌\s]+/u, "").trim();
  const cwd = pane?.cwd || terminal?.cwd;
  return title && cwd && { address: agent.address, title, cwd, working: agent.status === "working" };
}

export default class PixelActivity extends View {
  init(_props, cx) {
    const request = props()?.subagentResult;
    if (request) {
      this.result = new SubagentResult(request);
      this.result.refresh(cx);
      if (!checking()) cx.timer.every(4000, cx => {
        if (this.result.shouldRefresh()) this.result.refresh(cx);
      });
      return;
    }
    this.cx = cx;
    this.scope = "all";
    this.size = { width: 268, height: 400 };
    this.bodyHeight = 300;
    this.drag = null;
    this.families = {};
    this.seats = new Map();
    this.activitySamples = new Map();
    this.expandedFamily = null;
    this.floorScroll = ScrollHandle.new();
    try {
      this.positions = new Map(Object.entries(JSON.parse(localStorage.getItem(POSITIONS_KEY) || "{}")));
    } catch {
      this.positions = new Map();
    }
    if (!checking()) {
      this.refreshQuota(cx);
      this.refreshFamilies(cx);
      // Repaint the clock and daylight on a minute boundary.
      const tick = () => cx.timer.after(60020 - Date.now() % 60000, cx => {
        if (window()?.visible) cx.notify();
        tick();
      });
      tick();
      cx.timer.every(300000, cx => this.refreshQuota(cx));
      cx.timer.every(3000, cx => { if (window()?.visible) this.refreshFamilies(cx); });
    }
  }

  refreshFamilies(cx) {
    if (checking() || this.familyLoading) return;
    this.familyLoading = true;
    cx.spawn(async cx => {
      try {
        const terminalByAddress = new Map(terminals().map(item => [item.address, item]));
        const paneById = new Map(panes().map(item => [item.pane, item]));
        const remoteSpaces = new Set(spaces().filter(item => item.machine).map(item => item.id));
        const targets = agents().filter(agent => !agent.address.includes("/") && !remoteSpaces.has(agent.space)
          && /codex/i.test(agent.app || agent.program?.name || ""))
          .map(agent => familyTarget(agent, paneById.get(agent.pane), terminalByAddress.get(agent.address))).filter(Boolean);
        let next = {};
        if (targets.length) {
          const script = appHome() + "/mods/night-desk-activity/codex-children.py";
          const python = this.familyPython ? [this.familyPython] : window()?.platform === "windows"
            ? [appHome() + "/data/night-desk/python/python.exe", "python", "py", "python3"] : ["python3", "python"];
          for (const executable of python) {
            const result = await exec(executable, [script, JSON.stringify(targets)], { timeout: 4500 }).catch(() => null);
            if (result?.code === 0 && result.stdout) {
              next = JSON.parse(result.stdout);
              this.familyPython = executable;
              break;
            }
          }
        }
        const samples = new Map();
        for (const [address, item] of Object.entries(next)) {
          if (!targets.some(target => target.address === address && target.working)) continue;
          const state = settleAction(this.activitySamples.get(item.root), item.action, Date.now());
          samples.set(item.root, state);
          item.action = state.shown;
        }
        this.activitySamples = samples;
        const signature = JSON.stringify(next);
        if (signature !== this.familySignature) {
          this.familySignature = signature;
          this.families = next;
          cx.notify();
        }
      } catch {
        // Preserve the family, but don't animate a stale action after a read failure.
        if (Object.values(this.families).some(item => item.action)) {
          for (const item of Object.values(this.families)) item.action = null;
          this.familySignature = null;
          cx.notify();
        }
      } finally { this.familyLoading = false; }
    });
  }

  refreshQuota(cx) {
    if (checking() || this.loading) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const script = appHome() + "/mods/night-desk-activity/codex-usage.py";
        const candidates = window()?.platform === "windows"
          ? [appHome() + "/data/night-desk/python/python.exe", "python", "py", "python3"] : ["python3", "python"];
        let error = "python_missing";
        for (const python of candidates) {
          const result = await exec(python, [script], { timeout: 17000 }).catch(() => null);
          if (result?.code !== 0 || !result.stdout) continue;
          const usage = JSON.parse(result.stdout.trim());
          if (usage.windows?.length) {
            this.quota = usage;
            error = null;
          } else error = usage.error || "query_failed";
          break;
        }
        this.quotaError = error;
      } catch {
        this.quotaError = "query_failed";
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  quotaCard(t) {
    const error = this.quotaError && (STATUS_ERROR[this.quotaError] || "Could not refresh usage.");
    const card = v_flex().id("activity-quota").flex_none().mx(9).mt(8).p(9).gap(6)
      .rounded(7).border_1().border_color("#434861").bg("#151925")
      .child(h_flex().items_center().gap(6)
        .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(t.foreground).child("Codex quota"))
        .child(button("activity-quota-refresh", this.loading ? "…" : "↻", "Refresh local Codex quota",
          (_event, cx) => this.refreshQuota(cx), t)));
    for (const limit of this.quota?.windows ?? []) {
      const color = error ? t.muted : limit.remaining < 15 ? "#f38ba8" : limit.remaining < 35 ? "#f9e2af" : "#89b4fa";
      const reset = resetTime(limit.reset);
      card.child(v_flex().gap(3)
        .child(h_flex().items_center().gap(4)
          .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.muted)
            .tooltip(reset ? "Resets " + reset : windowLabel(limit))
            .child(windowLabel(limit) + (reset ? " · resets " + reset : "")))
          .child(div().flex_none().text_size(13).font_bold().text_color(color).child(limit.remaining + "% left")))
        .child(div().h(4).w_full().rounded(2).overflow_hidden().bg("#32384f")
          .child(div().h_full().w(Math.max(0, Math.min(100, limit.remaining)) + "%").bg(color))));
    }
    if (error || !this.quota) {
      const message = error ? (this.quota ? "Last reading · " + error : error)
        : this.loading ? "Checking account usage…" : "Waiting for account usage";
      card.child(div().truncate().text_size(10).text_color(error ? "#f9e2af" : t.muted).tooltip(message).child(message));
    }
    return card;
  }

  focusAgent(agent) {
    if (agent.pane) run("pane.focus", { pane: agent.pane });
    else run("terminal.peek", { terminal: agent.address });
  }

  finishDrag(cx, clickedAddress) {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    if (drag.moved) {
      localStorage.setItem(POSITIONS_KEY, JSON.stringify(Object.fromEntries(this.positions)));
    } else if (clickedAddress === drag.agent.address) {
      this.focusAgent(drag.agent);
    }
    cx.notify();
  }

  moveDesk(event, cx, floorWidth, floorHeight, tileWidth) {
    const drag = this.drag;
    if (!drag || !event.bounds.width || !event.bounds.height) return;
    if (!drag.moved && Math.hypot(event.position.x - drag.start.x, event.position.y - drag.start.y) < 4) return;
    drag.moved = true;
    const maxX = Math.max(0, floorWidth - tileWidth);
    const maxY = Math.max(0, floorHeight - DESK_HEIGHT);
    const x = event.local_position.x * floorWidth / event.bounds.width - drag.grabX * tileWidth;
    const y = event.local_position.y * floorHeight / event.bounds.height - drag.grabY * DESK_HEIGHT;
    this.positions.set(drag.agent.address, {
      roster: this.roster,
      x: maxX ? Math.min(maxX, Math.max(0, x)) / maxX : 0,
      y: Math.min(maxY, Math.max(0, y)),
    });
    cx.notify();
  }

  pinButton(agent) {
    return div().id("activity-pin-" + agent.address)
      .size(21).flex_none().flex().items_center().justify_center().rounded(4)
      .border_1().border_color(agent.pinned ? "#b58f50" : "#434861")
      .bg(agent.pinned ? "#463622" : "#20263b").text_color(agent.pinned ? "#ffdc91" : "#a7abc5")
      .cursor_pointer().hover(style => style.bg("#5b4933").text_color("#ffdc91"))
      .tooltip(agent.pinned ? "Unpin from All" : "Pin to keep visible in All")
      .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
      .on_click((_event, cx) => {
        cx.stop_propagation();
        run("terminal.pin", { terminal: agent.address, pinned: !agent.pinned });
      })
      .child(svg("mods/workspace-chrome/pin.svg").size(12));
  }

  familyButton(item) {
    const { agent, family } = item;
    const active = family.filter(child => child.status === "working").length;
    const open = this.expandedFamily === agent.address;
    return div().id("activity-family-toggle-" + agent.address)
      .h(21).px(4).flex_none().flex().items_center().justify_center().rounded(4).border_1()
      .border_color(open || active ? "#678bb5" : "#434861").bg(open ? "#294562" : "#20263b")
      .text_color(active ? "#92dcff" : "#bdcae6").text_size(10).cursor_pointer()
      .hover(style => style.bg("#294562"))
      .tooltip(family.length + " subagents" + (active ? " | " + active + " working" : ""))
      .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
      .on_click((_event, cx) => {
        cx.stop_propagation();
        this.expandedFamily = open ? null : agent.address;
        if (!open && this.size.width >= 130) this.floorScroll.scroll_to_item(1);
        cx.notify();
      }).child((open ? "−" : "+") + family.length);
  }

  familyPanel(item, t) {
    const row = h_flex().id("activity-babies-" + item.agent.address).w_full().flex_1().min_h(0)
      .overflow_x_scrollbar().gap(4).items_start().px(5);
    row.children(item.family.map((child, index) => {
      const status = CHILD_STATUS[child.status] || STATUS.idle;
      return v_flex().id("activity-baby-" + child.id).w(79).flex_none().items_center()
        .rounded(4).cursor_pointer().hover(style => style.bg(t.hover))
        .tooltip([child.name, status.label, child.task, "Click to read result"].filter(Boolean).join(" | "))
        .on_click((_event, cx) => {
          cx.stop_propagation();
          if (!item.familyRoot) return;
          openOverlay({ mod: "night-desk-activity", kind: "dialog", width: 570, height: 480,
            props: { subagentResult: { parent: item.familyRoot, child: child.id, name: child.name,
              task: child.task, status: child.status, parentTitle: item.title, address: item.agent.address,
              variant: index, python: this.familyPython ?? null } } });
        })
        .child(character(item.agent.address, { scale: 1.4, baby: index, index: item.animal }))
        .child(div().w_full().truncate().text_center().text_size(10).font_semibold().text_color(t.foreground).child(child.name))
        .child(div().text_size(9).text_color(status.color).child(status.label))
        .child(div().w_full().truncate().text_center().text_color(t.muted).text_size(9).child(child.task));
    }));
    return v_flex().h(FAMILY_HEIGHT).min_w(0).rounded(6).border_1().border_color("#505a79").bg("#1b2035")
      .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
      .child(h_flex().h(19).flex_none().px(7).gap(4).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(9).text_color(t.muted).child(item.title))
        .child(div().id("activity-family-close").size(17).flex().items_center().justify_center().rounded(4)
          .cursor_pointer().text_color(t.muted).hover(style => style.bg(t.hover)).tooltip("Hide subagents")
          .on_click((_event, cx) => { this.expandedFamily = null; cx.notify(); }).child("×")))
      .child(row);
  }

  agentTile(item, t, width, compact) {
    const { agent, title, provider, state, branch, model } = item;
    const details = [title, state.label, provider, model && model !== provider ? model : null, agent.space_name, branch];
    if (!compact) details.push("Drag to move");
    const tip = details.filter(Boolean).join(" | ");
    const tile = v_flex().id("activity-character-" + agent.address)
      .w(width).flex_none().items_center().px(2).py(3).rounded(6)
      .hover(style => style.bg("#363953a8")).tooltip(tip)
      .child(character(agent.address, { scale: compact ? 1.25 : 3, action: item.status, index: item.animal }));
    const pin = this.pinButton(agent);
    const family = item.family.length ? this.familyButton(item) : null;
    if (compact) {
      if (family) tile.child(family);
      return tile.cursor_pointer().on_click(() => this.focusAgent(agent)).child(pin);
    }
    if (this.drag?.agent.address === agent.address && this.drag.moved) tile.cursor_grabbing();
    else tile.cursor_grab();
    return tile.h(DESK_HEIGHT)
      .on_mouse_down("left", (event, cx) => {
        cx.stop_propagation();
        this.finishDrag(cx);
        this.drag = {
          agent,
          start: event.position,
          grabX: (event.local_position?.x ?? 0) / (event.bounds?.width || width),
          grabY: (event.local_position?.y ?? 0) / (event.bounds?.height || DESK_HEIGHT),
          moved: false,
        };
      })
      .on_mouse_up("left", (_event, cx) => {
        if (!this.drag) return;
        cx.stop_propagation();
        this.finishDrag(cx, agent.address);
      })
      .child(pin.absolute().top(4).right(4))
      .when(Boolean(family), element => element.child(family.absolute().top(4).left(4)))
      .child(div().max_w_full().truncate().px(6).py(2).rounded(4).border_1()
        .border_color(agent.focused ? "#8dafeb" : "#535672").bg(agent.focused ? "#283957" : "#1b2035")
        .text_size(10).font_semibold().text_color(t.foreground).child(title))
      .child(div().px(5).rounded(3).bg("#14132acb").text_size(10).font_medium().text_color(state.color).child(state.label));
  }

  officeFloor(entries, t, width, height, top) {
    const columns = width >= 396 ? 3 : width >= 210 ? 2 : 1;
    const gap = 6;
    const tileWidth = Math.max(90, Math.min(125, Math.floor((width - 14 - (columns - 1) * gap) / columns)));
    const slots = [...entries].sort((a, b) => a.agent.address.localeCompare(b.agent.address, undefined, { numeric: true }));
    const availableWidth = width - tileWidth;
    this.seats = deskSeats(this.seats,slots.map(item => item.agent.address));
    // Manual coordinates belong to one arrangement. They must not leave a
    // hole when a completed agent disappears or a different space opens.
    this.roster = JSON.stringify([...this.seats.keys()]);
    const desks = slots.map(item => {
      const address = item.agent.address;
      const index = this.seats.get(address);
      const position = this.positions.get(address);
      const saved = position?.roster === this.roster ? position : null;
      const row = Math.floor(index / columns);
      const left = (width - columns * tileWidth - (columns - 1) * gap) / 2;
      const x = saved ? saved.x * availableWidth : left + (index % columns) * (tileWidth + gap);
      const y = saved ? saved.y : row * (DESK_HEIGHT + gap);
      return { item, address, x, y, tile: this.agentTile(item, t, tileWidth, false).absolute().left(x).top(y) };
    });
    const expanded = desks.find(desk => desk.address === this.expandedFamily && desk.item.family.length);
    const bottom = Math.max(0, ...desks.map(desk => desk.y + DESK_HEIGHT + (desk === expanded ? FAMILY_HEIGHT : 0)));
    const canvasHeight = Math.max(height, bottom + gap);
    const canvas = div().id("activity-desk-canvas").relative().w_full().h(canvasHeight).flex_none()
      .on_mouse_move((event, cx) => this.moveDesk(event, cx, width, canvasHeight, tileWidth));
    const draggedAddress = this.drag?.moved ? this.drag.agent.address : null;
    const dragged = desks.find(desk => desk.address === draggedAddress);
    canvas.children(desks.filter(desk => desk !== dragged).map(desk => desk.tile));
    if (expanded) {
      const panelWidth = Math.min(width - 14, Math.max(174, expanded.item.family.length * 83 + 10));
      const panelX = Math.max(7, Math.min(width - panelWidth - 7, expanded.x + (tileWidth - panelWidth) / 2));
      canvas.child(this.familyPanel(expanded.item, t).absolute().left(panelX).top(expanded.y + DESK_HEIGHT).w(panelWidth));
    }
    if (dragged) canvas.child(dragged.tile);
    if (!entries.length) {
      canvas.child(div().mx(10).p(6).rounded(5).bg("#151925df").text_size(10).text_color(t.muted)
        .child(this.scope === "space" ? "No agents in this space" : "진행 중이거나 대기·완료·고정된 작업이 없습니다"));
    }
    const floor = v_flex().id("activity-floor").absolute().top(top).bottom(0).left(0).right(0)
      .overflow_y_scrollbar().track_scroll(this.floorScroll).child(canvas);
    // A direct child marks the end of the expanded row for the scroll handle.
    if (expanded) floor.child(div().absolute().top(expanded.y + DESK_HEIGHT + FAMILY_HEIGHT).left(0).size(1));
    return floor;
  }

  syncAnimals(live, entries) {
    const addresses = live.map(agent => agent.address);
    const visible = new Set(entries.map(item => item.agent.address));
    const previous = shared(ANIMALS_KEY) ?? {};
    const next = assignAnimals(previous, addresses, visible, this.lastVisible);
    this.lastVisible = visible;
    for (const item of entries) item.animal = next[item.agent.address];
    // Only this panel publishes. A shared write invalidates every view.
    if (!checking() && (Object.keys(previous).length !== Object.keys(next).length ||
        addresses.some(id => previous[id] !== next[id]))) setShared(ANIMALS_KEY, next);
  }

  visibleAgents(live) {
    const allSpaces = spaces();
    const active = allSpaces.find(space => space.active);
    const tabs = new Map(allSpaces.flatMap(space => space.tabs || []).map(tab => [tab.id, tab]));
    const term = new Map(terminals().map(item => [item.address, item]));
    const paneById = new Map(panes().map(pane => [pane.pane, pane]));
    const names = shared("night-desk.names") || {};
    return live.map(agent => {
      const terminal = term.get(agent.address);
      const pane = paneById.get(agent.pane);
      const target = familyTarget(agent, pane, terminal);
      const stored = this.families[agent.address];
      const sameTarget = stored && target && stored.title === target.title && stored.cwd === target.cwd;
      const family = sameTarget ? stored.children : [];
      const labels = terminal?.labels || {};
      const provider = agent.program?.name || agent.app || "Agent";
      const status = deskStatus(agent, sameTarget ? stored : null);
      const state = STATUS[status] || STATUS.idle;
      const title = agentName(agent, tabs.get(agent.tab), terminal, names[agent.pane]?.name);
      const model = labels["agent.model"] || "";
      return { agent, title, provider, status, state, model, branch: pane?.branch, family, familyRoot: sameTarget ? stored.root : null };
    }).filter(item => showDesk(item, this.scope, active?.id))
      .sort((a, b) => a.state.order - b.state.order || Number(b.agent.pinned) - Number(a.agent.pinned)
      || (b.agent.seq || 0) - (a.agent.seq || 0));
  }

  render() {
    const t = theme();
    if (this.result) return this.result.render(t, CHILD_STATUS);
    const width = this.size.width;
    const compact = width < 130;
    const root = v_flex().id("night-desk-activity").size_full().min_h(0).overflow_hidden().bg(t.chrome)
      .border_t(1).border_color(t.border).on_size_change((size, cx) => {
        const zoom = settings().zoom || 1;
        const width = Math.floor(size.width / zoom);
        const height = Math.floor(size.height / zoom);
        if (width !== this.size.width || height !== this.size.height) {
          this.size = { width, height };
          cx.notify();
        }
      });
    root.on_mouse_up("left", (_event, cx) => this.finishDrag(cx))
      .on_hover((hovered, cx) => { if (!hovered) this.finishDrag(cx); });
    if (!compact) root.child(this.quotaCard(t));
    const controls = compact && width < 76
      ? v_flex().items_center().py(4)
      : h_flex().h(32).px(8).items_center().justify_end();
    root.child(controls.flex_none().gap(5)
      .child(button("activity-scope-all", compact && width < 76 ? "A" : "All", "전체 작업공간의 진행·입력 대기·완료·고정 작업",
        (_event, cx) => { this.scope = "all"; cx.notify(); }, t, this.scope === "all"))
      .child(button("activity-scope-space", compact && width < 76 ? "S" : "Space", "Every agent in the current space, including idle",
        (_event, cx) => { this.scope = "space"; cx.notify(); }, t, this.scope === "space")));

    const body = v_flex().id("activity-background").relative().w_full().flex_1().min_h(0).overflow_hidden()
      .on_size_change((size, cx) => {
        const height = Math.floor(size.height / (settings().zoom || 1));
        if (height !== this.bodyHeight) {
          this.bodyHeight = height;
          cx.notify();
        }
      });
    const roomHeight = Math.max(280, this.bodyHeight);
    const floorTop = compact ? 0 : Math.min(yHorizon(roomHeight) + 14, Math.max(0, this.bodyHeight - 124));
    const now = new Date(), live = agents();
    if (!compact) {
      body.child(scene(width, roomHeight, shiftAt(now.getHours()), now));
    }
    const entries = this.visibleAgents(live);
    this.syncAnimals(live, entries);
    if (!checking()) {
      const addresses = entries.map(item => item.agent.address);
      const signature = addresses.join("\0");
      if (this.orderSignature !== signature) {
        setAgentOrder(addresses);
        this.orderSignature = signature;
      }
    }
    if (compact) {
      const strip = v_flex().id("activity-character-strip").flex_1().min_h(0).items_center().gap(4).overflow_y_scrollbar();
      for (const item of entries) {
        strip.child(this.agentTile(item, t, 42, true));
        if (item.agent.address === this.expandedFamily && item.family.length) strip.child(this.familyPanel(item, t).w_full().flex_none());
      }
      return root.child(strip);
    }
    return root.child(body.child(this.officeFloor(entries, t, width, this.bodyHeight - floorTop, floorTop)));
  }
}
