import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, ScrollHandle } from "gpui-base";
import { appHome, checking, closeOverlay, exec, notify, openOverlay,
  panes, props, readTextFile, run, setShared, shared, spaces, terminals, window } from "herdr";
import { connections, readMetrics } from "./monitor.js";

const RECOVERY = "night-desk.recovery";
const sections = { search: "검색", recover: "복구", machines: "장비" };
const normalize = value => String(value ?? "").replace(/\\/g, "/").replace(/^\/\/\?\//, "").replace(/\/+$/, "").toLowerCase();
const helper = () => appHome() + "/mods/night-desk-status/sessions.py";
const local = name => name || "이 PC";
const gigabytes = bytes => (bytes / 1073741824).toFixed(1);

export function openDeskTools(section) {
  openOverlay({ mod: "night-desk-status", kind: "dialog", width: 688, height: 508, props: { tools: section } });
}

function button(id, label, click, t, active = false) {
  return div().id(id).h(27).px(10).flex_none().rounded(6).flex().items_center().justify_center()
    .text_size(12).text_color(active ? t.accent_foreground : t.foreground)
    .bg(active ? t.accent : t.surface).cursor_pointer().hover(s => s.opacity(.8)).on_click(click).child(label);
}

function icon(name, color) {
  return svg("mods/workspace-chrome/" + name + ".svg").size(15).flex_none().text_color(color);
}

function when(seconds) {
  const date = new Date(seconds * 1000);
  const pad = value => String(value).padStart(2, "0");
  return (date.getMonth()+1) + "/" + date.getDate() + " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

export function captureSessions(cx, attach = null, enable = undefined) {
  if (checking() || window()?.platform !== "windows") return;
  const byAddress = new Map(terminals().map(term => [term.address, term]));
  const localPanes = panes().filter(pane => pane.terminal && !pane.terminal.includes("/"));
  const targets = localPanes.filter(pane => /codex/i.test(pane.app || pane.program?.key || ""))
    .map(pane => {
      const term = byAddress.get(pane.terminal);
      return { address: pane.terminal, title: term?.title || pane.title, cwd: pane.cwd || term?.cwd,
        process: term?.foreground?.pid, tab: pane.tab };
    }).filter(row => row.title && row.cwd);
  const shells = localPanes.filter(pane => pane.program?.shell && !pane.app).map(pane => pane.terminal);
  const request = JSON.stringify({ targets, shells, attach: attach ?? {}, enable });
  if (captureSessions.busy && Date.now() - captureSessions.busy.at < 8500 && !attach && enable === undefined) return;
  const ticket = captureSessions.busy = {at:Date.now()};
  cx.spawn(async cx => {
    try {
      const r = await exec("python", ["-I", helper(), "track", request], { timeout: 7000 });
      if (r.code !== 0) throw new Error("대화 기록을 확인할 수 없습니다.");
      if (captureSessions.busy !== ticket) return;
      const data = JSON.parse(r.stdout);
      if (JSON.stringify(shared(RECOVERY)) !== JSON.stringify(data)) setShared(RECOVERY, data);
      if (attach) notify({title: "복구할 대화를 저장했습니다.", level: "success"});
    } catch (error) {
      if (attach || enable !== undefined) notify({title: "복구 설정을 저장하지 못했습니다.", body: String(error.message ?? error), level: "error"});
      else if (captureSessions.busy === ticket) setShared(RECOVERY, {error:true});
    }
    if (captureSessions.busy === ticket) captureSessions.busy = null;
    cx.notify();
  });
}

function visibleWorkspace(row) {
  if (row.kind === "space") return row;
  if (row.pane) return row;
  const record = (shared(RECOVERY)?.saved ?? []).find(item => item.id === row.id && !row.machine);
  const pane = record && panes().find(p => p.terminal === record.address && /codex/i.test(p.app || p.program?.key || ""));
  if (pane) return { pane: pane.pane, tab: pane.tab };
  return null;
}

function projectPanes(space, allPanes) {
  const ids = new Set(space.tabs.map(tab => tab.id));
  return allPanes.filter(pane => ids.has(pane.tab) && pane.terminal);
}

function openResult(row) {
  if (!row) return;
  const live = visibleWorkspace(row);
  closeOverlay(props().overlay);
  if (live) {
    if (live.kind === "space") run("space.select", { id: live.id });
    else run("pane.focus", { pane: live.pane });
    return;
  }
  if (row.kind !== "chat" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(row.id)) return;
  const matching = spaces().filter(space => (space.machine || null) === (row.machine || null));
  const current = panes();
  const project = matching.find(space => space.id === row.space) ??
    matching.find(space => projectPanes(space, current).some(pane => normalize(pane.cwd) === normalize(row.cwd))) ??
    matching.find(space => normalize(space.folder) === normalize(row.cwd));
  const launch = { folder: row.cwd, argv: ["codex", "--no-daemon", "resume", row.id] };
  if (project) run("tab.new", { ...launch, space: project.id });
  else run("space.new", { ...launch, machine: row.machine || "" });
}

function metric(label, used, total, t) {
  const percent = Math.round(Math.min(1, Math.max(0, used / total)) * 100);
  const value = label === "CPU" ? percent + "%" : gigabytes(used) + " / " + gigabytes(total) + " GiB";
  return v_flex().flex_1().min_w(0).gap(5)
    .child(h_flex().gap(5).items_center().justify_between().text_size(11)
      .child(div().text_color(t.muted).truncate().child(label))
      .child(div().flex_none().text_color(t.foreground).child(value)))
    .child(div().h(4).rounded(2).bg(t.raised)
      .child(div().h_full().w(percent + "%").rounded(2).bg(percent >= 90 ? t.ansi3 : t.accent)));
}

export class DeskTools {
  constructor(section, cx) {
    this.mode = section;
    this.query = "";
    this.results = [];
    this.selected = 0;
    this.machine = null;
    this.machines = [];
    this.samples = new Map();
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.input = InputState.new({placeholder:"프로젝트, 탭, 대화 제목 또는 본문 검색"});
    this.input.on("change", (_e, cx) => {
      this.query = this.input.value().trim();
      this.search(cx);
    });
    this.input.on("submit", () => this.activate());
    if (section !== "machines") this.refreshMachines(cx);
    this.switchTo(section, cx);
    cx.timer.every(6500, cx => {
      if (this.mode === "machines" && window()?.visible) this.refreshMachines(cx);
    });
  }

  switchTo(section, cx) {
    this.mode = section;
    this.selected = 0;
    if (section === "search") {
      this.input.focus();
      cx.timer.after(120, () => { if (this.mode === "search") this.input.focus(); });
      this.search(cx);
    } else {
      this.handle.focus();
      if (section === "recover") captureSessions(cx);
      if (section === "machines") this.refreshMachines(cx);
    }
    cx.notify();
  }

  refreshMachines(cx) {
    if (this.reading || checking()) return;
    this.reading = true;
    cx.spawn(async cx => {
      try {
        this.machines = await connections();
        this.machineError = null;
        cx.notify();
        if (this.mode !== "machines") return;
        await Promise.all(this.machines.map(async device => {
          if (device.state !== "connected") { this.samples.delete(device.name); return; }
          const platform = device.name ? this.samples.get(device.name)?.platform : window()?.platform;
          try { this.samples.set(device.name, await readMetrics(device.name, platform)); }
          catch { this.samples.set(device.name, { error: true }); }
          cx.notify();
        }));
      } catch (error) { this.machineError = String(error.message ?? error); }
      finally { this.reading = false; cx.notify(); }
    });
  }

  search(cx) {
    const ticket = this.ticket = {};
    this.selected = 0;
    this.results = [];
    this.problem = null;
    this.loading = true;
    this.scroll.scroll_to_item(0);
    cx.notify();
    if (checking()) return;
    cx.spawn(async cx => {
      await cx.sleep(220);
      if (ticket !== this.ticket || this.mode !== "search") return;
      const machine = this.machine, query = this.query;
      try {
        const args = machine ? ["-I", "-c", await readTextFile(helper()), "search", query] : ["-I", helper(), "search", query];
        const programs = machine ? ["python3", "python"] : ["python", "python3"];
        let result;
        for (const python of programs) {
          result = await exec(python, args, { on: machine, timeout: 10000 }).catch(() => null);
          if (result?.code === 0) break;
        }
        if (ticket !== this.ticket) return;
        if (result?.code !== 0) throw new Error("이 장비에서 Codex 기록을 읽을 수 없습니다. Python과 대화 저장소를 확인하세요.");
        this.results = JSON.parse(result.stdout).map(row => ({ ...row, kind: "chat", machine }));
      } catch (error) {
        if (ticket === this.ticket) this.problem = String(error.message ?? error);
      } finally {
        if (ticket === this.ticket) { this.loading = false; cx.notify(); }
      }
    });
  }

  rows() {
    const query = this.query.toLowerCase();
    const includes = fields => fields.join(" ").toLowerCase().includes(query);
    const rows = [], allPanes = panes();
    for (const space of spaces()) {
      const members = projectPanes(space, allPanes);
      const activeTab = space.tabs.find(tab => tab.active)?.id;
      const showing = members.find(p => p.focused && p.cwd) ?? members.find(p => p.tab === activeTab && p.cwd) ??
        members.find(p => p.cwd);
      const folder = showing?.cwd || space.folder || "";
      if (includes([space.name, folder, space.branch, space.machine])) {
        rows.push({ kind:"space", id:space.id, name:space.name, detail:local(space.machine) + " · " + folder });
      }
      for (const tab of space.tabs) {
        for (const pane of members.filter(pane => pane.tab === tab.id)) {
          const title = pane.name || pane.title || pane.program?.name || tab.name;
          if (query && includes([space.name,tab.name,title,pane.cwd,pane.terminal])) {
            rows.push({kind:"pane",id:pane.pane,pane:pane.pane,name:title,
              detail:space.name + " · " + tab.name + " · " + pane.terminal});
          }
        }
      }
    }
    return rows.concat(this.results);
  }

  activate() {
    const row = this.rows()[this.selected];
    if (row) openResult(row);
  }

  searchPanel(t) {
    const available = this.machines.filter(item => item.state === "connected");
    const rows = this.rows();
    const running = new Set((shared(RECOVERY)?.saved ?? []).map(record => record.id));
    const list = v_flex().id("nd-search-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll);
    for (const [index, row] of rows.entries()) {
      const chat = row.kind === "chat";
      const subtitle = chat ? row.cwd + "  ·  " + when(row.at) + "  ·  " + row.id.slice(0,8) : row.detail;
      const verb = chat ? (running.has(row.id) && !row.machine ? "열린 창" : "이어서 열기") : row.kind === "space" ? "프로젝트" : "탭";
      list.child(h_flex().id("nd-found-"+row.kind+"-"+row.id).flex_none().min_w(0).gap(10).px(10).py(7).items_center()
        .rounded(6).when(this.selected === index, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
        .on_click(() => openResult(row))
        .child(icon(chat ? "clock" : row.kind === "space" ? "folder" : "terminal", chat ? t.accent : t.muted))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().truncate().font_semibold().text_size(12.5).tooltip(row.name).child(row.name))
          .when(!!row.excerpt,el => el.child(div().truncate().text_size(11.5).text_color(t.foreground).child(row.excerpt)))
          .child(div().truncate().tooltip(subtitle).text_color(t.muted).text_size(11).child(subtitle)))
        .child(div().flex_none().text_color(t.muted).text_size(11).child(verb)));
    }
    if (!rows.length && !this.loading && !this.problem) list.child(div().p(14).text_color(t.muted).child("검색 결과가 없습니다."));
    const head = h_flex().gap(7).items_center().flex_none()
      .child(Input.new(this.input).flex_1().min_w(0).h(35).px(10).rounded(7).border_1().border_color(t.accent).bg(t.canvas));
    if (available.length > 1) {
      const index = available.findIndex(m => m.name === this.machine);
      head.child(button("nd-search-host","기록 · " + local(this.machine),(_e,cx)=>{
        this.machine = available[(index+1) % available.length].name;
        this.search(cx);
      },t).tooltip("클릭하면 대화 기록을 검색할 장비가 바뀝니다."));
    }
    return v_flex().flex_1().min_h(0).gap(8).child(head)
      .child(div().flex_none().text_color(t.muted).text_size(11).child(this.problem ||
        (this.loading ? "대화 검색 중…" : "전체 프로젝트와 탭  ·  " + local(this.machine) + "의 Codex 기록  ·  " + rows.length + "개")))
      .child(list);
  }

  recoveryPanel(t) {
    const data = shared(RECOVERY), saved = data?.saved ?? [], pending = data?.ambiguous ?? [];
    const list = v_flex().id("nd-recovery-list").flex_1().min_h(0).gap(7).overflow_y_scrollbar();
    const line = (item, address, verified, missed = false) => {
      const caption = address + "  ·  " + item.cwd + "  ·  " + when(item.at) + "  ·  " + item.id.slice(0,8);
      return h_flex().id("nd-session-"+address+"-"+item.id).flex_none().px(10).py(9).gap(9).items_center()
        .bg(t.surface).rounded(7)
        .child(icon("terminal", verified ? t.ansi2 : t.ansi3))
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().font_semibold().truncate().tooltip(item.name).child(item.name))
          .child(div().truncate().tooltip(caption).text_size(11).text_color(t.muted).child(caption)))
        .child(button("nd-bind-"+address+"-"+item.id, missed ? "이어서 열기" : verified ? "창으로 이동" : "이 대화로 지정", (_e,cx) => {
          if (verified || missed) openResult({kind:"chat",...item});
          else captureSessions(cx, { [address]:item.id });
        },t));
    };
    const info = data?.error ? "로컬 Codex 기록을 읽지 못했습니다." :
      !data ? "열린 대화를 확인하고 있습니다…" : (data.enabled ? "재부팅 시 자동 복구 " : "자동 복구 꺼짐  ·  연결된 대화 ") + saved.length + "개  ·  확인 필요 " + pending.length + "개";
    list.child(h_flex().flex_none().gap(8).items_center()
      .child(div().flex_1().text_color(t.muted).text_size(12).py(3).child(info))
      .when(!!data?.installed, el=>el.child(button("nd-auto", data.enabled ? "자동 복구 끄기" : "자동 복구 켜기",
        (_e,cx)=>captureSessions(cx,null,!data.enabled),t))));
    if (data?.missed?.length) {
      list.child(div().text_color(t.ansi3).text_size(12).child("이전 부팅에서 이어 열지 못한 대화"));
      for (const row of data.missed) list.child(line(row,row.address,false,true));
    }
    for (const row of saved) list.child(line(row,row.address,true));
    for (const group of pending) {
      list.child(div().flex_none().truncate().text_size(12).text_color(t.ansi3).child(group.address + "  ·  " +
        (group.choices.length ? "이 창의 대화를 선택해 주세요" : "대화 ID 확인 대기 중")));
      for (const row of group.choices) list.child(line(row,group.address,false));
    }
    return v_flex().flex_1().min_h(0).gap(7).child(list)
      .child(div().text_size(11).text_color(t.muted).child(data && !data.error && !data.installed
        ? "자동 복구를 사용하려면 설치할 때 -EnableRecovery 옵션을 지정하세요."
        : "로컬 Herdr PowerShell에서 복구합니다. 이전 대화는 검색에서 다시 열 수 있습니다."));
  }

  machinesPanel(t) {
    const list = v_flex().id("nd-machines-list").flex_1().min_h(0).gap(8).overflow_y_scrollbar();
    if (this.machineError || !this.machines.length) list.child(div().p(8).child(this.machineError || "장비 확인 중…"));
    for (const device of this.machines) {
      const online = device.state === "connected";
      const sample = online ? this.samples.get(device.name) : null;
      const text = ({connected:"연결됨",connecting:"연결 중",unreachable:"연결 끊김",needs_login:"로그인 필요"})[device.state] || device.state;
      const body = v_flex().flex_none().gap(9).rounded(7).bg(t.surface).px(12).py(10)
        .child(h_flex().gap(8).items_center()
          .child(icon(device.name ? "server" : "monitor", online ? t.accent : t.muted))
          .child(div().flex_1().min_w(0).font_semibold().truncate().child(local(device.name)))
          .child(div().text_size(11).text_color(t.muted).child(sample?.system || ""))
          .child(div().size(6).rounded_full().bg(online ? t.ansi2 : t.dim))
          .child(div().text_size(11.5).text_color(online ? t.ansi2 : t.muted).child(text)));
      if (sample && !sample.error) {
        body.child(h_flex().gap(15)
          .child(metric("CPU",sample.cpu,100,t)).child(metric("RAM",sample.ram,sample.ramTotal,t))
          .child(metric("디스크",sample.disk,sample.diskTotal,t).tooltip(sample.volume)));
      } else if (online || device.why) {
        const reason = online ? sample?.error ? "장비의 사용량을 읽지 못했습니다." : "사용량 확인 중…" : device.why;
        body.child(div().text_size(11).text_color(t.muted).truncate().tooltip(reason).child(reason));
      }
      list.child(body);
    }
    return list;
  }

  render(t) {
    const header = h_flex().items_center().gap(5).flex_none();
    for (const [mode,label] of Object.entries(sections)) {
      header.child(button("nd-mode-"+mode,label,(_e,cx)=>this.switchTo(mode,cx),t,this.mode===mode));
    }
    header.child(div().flex_1());
    if (this.mode === "machines") header.child(button("nd-refresh-hosts",this.reading ? "조회 중…" : "새로고침",(_e,cx)=>this.refreshMachines(cx),t));
    header.child(button("nd-close","Esc",()=>closeOverlay(props().overlay),t));
    return v_flex().id("nd-tools").size_full().min_h(0).track_focus(this.handle).p(16).gap(12)
      .bg(t.chrome).text_color(t.foreground).text_size(13)
      .on_key_down((event,cx)=>{
        if(event.key === "escape") closeOverlay(props().overlay);
        else if (this.mode === "search" && ["up","down"].includes(event.key)) {
          const count = this.rows().length;
          if (count) {
            this.selected = (this.selected + (event.key === "down" ? 1 : -1) + count) % count;
            this.scroll.scroll_to_item(this.selected);
          }
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(header)
      .child(this.mode === "search" ? this.searchPanel(t) : this.mode === "recover" ? this.recoveryPanel(t) : this.machinesPanel(t));
  }
}
