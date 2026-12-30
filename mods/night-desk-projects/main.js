import { View, div, svg } from "gpui-kit";
import { Handoff } from "./handoff.js";
import { archiveScope, openArchive, RecapOverview, RecapHistory, RecapControls } from "./auto-recap.js";
import { h_flex, v_flex, InputState, Input, TextView } from "gpui-base";
import { theme, props, run, layout, window, spaces, focused, shared, setShared, pickFolder, checking,
  appHome, readTextFile, writeTextFile, notify } from "herdr";
import { key, findBlock, catalog, matchSpace, activeProject, documents, appendNote, groupsFor, groupMatches, historyEntries, entries, sourceChanged, extract } from "./model.js";

const LIST = "night-desk.projects";
const PREVIEW = LIST + ".preview";
const PINS = LIST + ".pins";
const RECENT = LIST + ".recent";
const icon = (name, n = 14) => svg("mods/workspace-chrome/" + name + ".svg").size(n).flex_none();
const all = () => catalog(findBlock(layout(), "tabs")?.content?.props?.projectLaunchers, shared(LIST));
const active = () => spaces().find(s => s.active);
const path = (project, file) => (project.memoryFolder || project.folder) + "/" + file;
const snapshot = () => shared("night-desk.recap.auto");
const projectAt = (list, space) => {
  const linked = !space?.machine && snapshot()?.links?.[space?.id];
  return list.find(p => p.id === linked) || activeProject(list, space, focused()?.cwd);
};
const listKey = (name, fallback = []) => Array.isArray(shared(name)) ? shared(name) : fallback;

function button(id, label, action, graphic, emphasis = false, hint = "") {
  const t = theme();
  return h_flex().id(id).h(34).px(9).gap(6).rounded(7).items_center().flex_none()
    .text_size(14).text_color(emphasis ? t.accent : t.muted).bg(emphasis ? "#89b4fa1f" : t.chrome)
    .cursor_pointer().hover(s => s.bg(t.raised).text_color(t.foreground))
    .when(!!hint, el => el.tooltip(hint))
    .on_click((e, cx) => { cx.stop_propagation(); action(cx); })
    .when(!!graphic, el => el.child(icon(graphic, 15)))
    .when(!!label, el => el.child(label));
}

function field(input, t) {
  return Input.new(input).flex_1().min_w(0).h(40).px(11).rounded(7).border_1()
    .border_color(t.border).bg(t.background).text_size(15).text_color(t.foreground);
}

const mint = "#94e2d5", violet = "#cba6f7", amber = "#f9e2af";
const row = () => h_flex().flex_none().items_center().gap(8).min_w(0);
const gap = () => div().flex_1().min_w(0);
const caption = (s, color) => div().text_size(13.5).text_color(color || theme().muted).child(s);
const text = (s, color, size = 15) => div().min_w(0).w_full().flex_none().text_size(size)
  .line_height(Math.round(size * 1.55) + "px").text_color(color || theme().foreground).child(s || "");
const title = (s, size = 15) => div().min_w(0).truncate().font_semibold().text_size(size).child(s);
const surface = (t, name) => v_flex().id(name).size_full().min_w(0).min_h(0).p(16).gap(13)
  .bg(t.chrome).text_color(t.foreground).rounded(12).border_1().border_color(t.border);
const close = () => button("side-close", "", () => run("layout.hide", {id:"panel"}), "x", false, "닫기");
const scroll = id => v_flex().id(id).min_h(0).min_w(0).flex_1().gap(12).pr(3).overflow_y_scrollbar();
const rule = t => div().flex_none().h(1).bg(t.border);
function selectPanel(id) {
  run("layout.select", {stack:"panel-body", child:id});
  run("layout.show", {id:"panel"});
}
function togglePin(group, item) {
  const pins = listKey(PINS).filter(id => !group.members.some(m => m.id === id));
  setShared(PINS, group.pinned && group.primary.id === item.id ? pins : [item.id, ...pins]);
}
function tag(label, color) {
  return div().flex_none().text_size(12.5).font_semibold().px(7).py(3).rounded(5)
    .text_color(color).bg(color + "17").child(label);
}

function remember(project) {
  setShared(RECENT, [project.id, ...listKey(RECENT).filter(id => id !== project.id)].slice(0, 10));
}

function openProject(p, codex) {
  const existing = matchSpace(p, spaces());
  if (codex && p.ssh) {
    // The persistent tabs mod owns the SSH check, even when the panel changes.
    run("night-desk-tabs.projectAt" + p.index);
  } else if (existing) {
    if (!existing.active) run("space.select", { id: existing.id });
    if (codex) run("tab.new", { space: existing.id, folder: p.folder, argv: ["codex", "--no-daemon"] });
  } else {
    const launch = codex ? { argv: ["codex", "--no-daemon"] } :
      p.ssh ? { argv: [window()?.platform === "windows" ? "C:\\Windows\\System32\\OpenSSH\\ssh.exe" : "ssh", p.ssh] } : {};
    run("space.new", { machine: "", name: p.name, folder: p.folder, ...launch });
  }
  setShared(PREVIEW, null);
  remember(p);
}

function showMemory(p) {
  setShared(PREVIEW, { space: active()?.id, id: p.id });
  run("layout.select", { stack: "panel-body", child: "memory" });
  run("layout.show", { id: "panel" });
}

export default class Projects extends View {
  init(_props, cx) {
    if (props()?.recapView) {
      this.recapControls = new RecapControls(props().recapView,cx);
      return;
    }
    if (props()?.archive) {
      this.historyWindow = new RecapHistory(props().archive,cx);
      return;
    }
    if (props()?.handoff) {
      this.handoff = new Handoff(props().handoff, all);
      return;
    }
    this.panel = !!props()?.memoryPanel;
    this.cx = cx;
    this.query = "";
    this.section = "overview";
    this.work = {};
    if (!checking()) cx.spawn(async cx => {
      try {
        const raw = await readTextFile(appHome() + "/data/night-desk-work.json");
        if (raw) this.work = JSON.parse(raw);
      } catch { notify({ title:"작업 분류를 읽지 못했습니다", level:"warning" }); }
      cx.notify();
    });
    this.version = 0;
    this.search = InputState.new({ placeholder: this.panel ? "작업 기록 검색" : "작업 이름이나 폴더 검색" });
    this.search.on("change", (_, cx) => { this.query = this.search.value().trim(); cx.notify(); });
    if (this.panel) {
      this.overview = new RecapOverview(cx);
      this.note = InputState.new({ placeholder: "결정이나 다음 할 일을 한 줄로 기록" });
      this.note.on("submit", (_, cx) => this.save(cx));
      if (!checking()) cx.timer.every(5000, cx => {
        const root = layout();
        if (!findBlock(root, "panel")?.hidden && findBlock(root, "panel-body")?.active === "memory"
          && this.project && !this.loading && !this.saving && !this.editing) this.load(this.project, cx, true);
      });
    } else {
      this.search.on("submit", () => {
        if (!this.query) return;
        const result = groupMatches(this.groups(),this.query);
        if (result.length === 1 && result[0].members.length === 1) showMemory(result[0].members[0]);
      });
    }
  }

  add(cx) {
    cx.spawn(async cx => {
      try {
        const folder = await pickFolder({ prompt: "프로젝트 추가" });
        if (!folder) return;
        const id = key(folder);
        const current = all();
        const found = current.find(p => p.id === id);
        let name = found?.name || folder.split(/[\\/]/).filter(Boolean).pop() || folder;
        if (!found) {
          const base = name;
          for (let i = 2; current.some(p => p.name.toLowerCase() === name.toLowerCase()); i++) name = base + " (" + i + ")";
          setShared(LIST, [{ name, folder }, ...listKey(LIST)]);
        }
        setShared(PINS,[id,...listKey(PINS).filter(x=>x!==id)]);
        this.search.set_value(name);
        this.query = name;
        cx.notify();
      } catch { notify({ title: "폴더를 추가할 수 없습니다", level: "error" }); }
    });
  }

  remove(p, cx) {
    if (this.confirm !== p.id) { this.confirm = p.id; cx.notify(); return; }
    setShared(LIST, listKey(LIST).filter(item => key(item.folder) !== p.id));
    for (const id of [PINS, RECENT]) setShared(id, listKey(id).filter(x => x !== p.id));
    if (shared(PREVIEW)?.id === p.id) setShared(PREVIEW, null);
    this.confirm = null;
    cx.notify();
  }

  groups() {
    const list = all();
    return groupsFor(list, this.work, listKey(PINS), listKey(RECENT), projectAt(list, active()));
  }

  card(t, group) {
    const p = group.primary;
    const existing = matchSpace(p, spaces());
    const tone = p.ssh ? mint : p.archive ? violet : t.accent;
    const more = group.members.length - 1;
    const expanded = this.expanded === group.id;
    const showTarget = p.archive && group.name !== p.name;
    const label = showTarget ? p.label : group.name;
    const node = v_flex().flex_none().min_w(0).gap(10).p(13).rounded(10).border_1()
      .border_color(group.current ? tone : t.border).bg(t.surface);
    node.child(row().child(h_flex().size(30).flex_none().items_center().justify_center().rounded(8)
      .bg(tone + "18").text_color(tone).child(icon(p.ssh ? "server" : "folder", 17)))
      .child(title(label,17).id("title-"+p.id).cursor_pointer().tooltip("Recap").on_click(() => showMemory(p))).child(gap())
      .when(!!existing, el => el.child(tag(existing?.active ? "현재" : "열림", mint)))
      .child(button("pin-" + p.id, "", () => togglePin(group,p), group.pinned ? "pin" : "pin-off",
        group.pinned, group.pinned ? "고정 해제" : "고정")));
    node.child(text((showTarget && p.brief?.title) || group.hint || p.brief?.title || p.folder, t.muted, 14.5))
      .child(row().gap(5)
        .child(button("go-" + p.id, existing ? "이동" : "열기", () => openProject(p,false), null, false, p.folder))
        .child(button("read-" + p.id, "Recap", () => showMemory(p), null, false, "작업 요약과 다음 할 일 보기"))
        .child(gap()).child(button("ask-" + p.id, "새 대화", () => openProject(p,true), "plus", true, "노트북 Codex에서 시작")));
    if (more) {
      node.child(rule(t)).child(row().id("related-" + group.id).cursor_pointer().h(24).text_color(t.muted)
        .hover(s => s.text_color(t.foreground))
        .on_click((_e,cx) => { this.expanded = expanded ? null : group.id; cx.notify(); })
        .child(icon(expanded ? "chevron-down" : "chevron-right", 13))
        .child(div().text_size(14).child("관련 작업 " + more))
        .child(gap()).when(!!p.ssh, e => e.child(caption("SSH · " + p.ssh,mint))));
      if (expanded) for (const m of group.members.filter(m => m.id !== p.id)) node.child(this.item(t,m));
    }
    return node;
  }

  item(t,p) {
    return row().id("work-" + p.id).py(8).px(7).rounded(7).cursor_pointer().text_color(t.foreground)
      .hover(s => s.bg(t.hover)).tooltip(p.folder).on_click(() => showMemory(p))
      .child(v_flex().min_w(0).flex_1().gap(5)
        .child(title(p.label,15)).child(div().truncate().text_size(13.5).text_color(t.muted)
          .child(p.label !== p.name ? p.name : p.brief?.title || p.folder)))
      .child(icon("chevron-right",14));
  }

  launcher(t) {
    const groups = this.groups();
    const top = groups.filter(g => g.pinned || g.current);
    const stored = groups.filter(g => !top.includes(g));
    const root = surface(t,"project-launcher");
    root.child(row().child(title("Projects",18)).child(gap())
      .child(button("add-project","폴더 추가",cx => this.add(cx),"folder-plus")).child(close()))
      .child(row().child(field(this.search,t)));
    const body = scroll("work-list-" + this.query);
    if (this.query) {
      const results = groupMatches(groups,this.query);
      if (!results.length) body.child(text("일치하는 작업이 없습니다.",t.muted));
      for (const g of results) {
        body.child(caption(g.name + "   " + g.members.length,t.accent));
        for (const p of g.members) body.child(this.item(t,p));
      }
    } else {
      for (const g of top) body.child(this.card(t,g));
      const workspace=archiveScope(snapshot(),active(),null);
      if (workspace.count && !active()?.machine && !projectAt(all(),active())) body.child(
        row().child(button("space-archive",workspace.name+" · 답변 원문 "+workspace.count+"건",()=>openArchive(workspace),"archive")));
      if (!groups.length) body.child(text("폴더를 추가하면 이곳에서 프로젝트를 열고 작업 기록을 확인할 수 있습니다.",t.muted));
      if (stored.length) {
        body.child(row().id("archive-fold").h(41).px(9).rounded(8).cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e,cx) => {this.archive = !this.archive;cx.notify();})
          .child(icon("archive",16)).child(title("이전 작업",14)).child(gap())
          .child(caption(stored.length + "개 주제")).child(icon(this.archive ? "chevron-down" : "chevron-right")));
        if (this.archive) for (const g of stored) {
          const expanded = this.expanded === g.id;
          body.child(row().id("topic-" + g.id).p(9).rounded(8).bg(expanded ? t.selected : t.chrome).cursor_pointer()
            .hover(s => s.bg(t.hover)).on_click((_e,cx) => {
              this.expanded = expanded ? null : g.id; cx.notify();
            })
            .child(v_flex().min_w(0).flex_1().gap(5).child(title(g.name,15))
              .child(div().text_size(13.5).truncate().text_color(t.muted).child(g.hint || g.primary.folder)))
            .child(caption(String(g.members.length),t.accent)).child(icon(expanded ? "chevron-down" : "chevron-right",14)));
          if (expanded) for (const p of g.members) body.child(this.item(t,p));
        }
      }
    }
    return root.child(body);
  }

  load(project, cx, quiet = false) {
    if (checking() || !project || this.saving) return;
    const version = ++this.version;
    this.loading = true;
    cx.spawn(async cx => {
      try {
        const [raw, history] = await Promise.all(["PROJECT_MEMORY.md", "HISTORY_INDEX.md"].map(f => readTextFile(path(project, f))));
        if (version !== this.version) return;
        if (quiet && this.docs && !this.problem && this.raw === raw && this.history === history) return;
        this.raw = raw;
        this.history = history;
        this.problem = null;
        this.docs = documents(raw, history);
        cx.notify();
      } catch {
        if (version !== this.version) return;
        this.problem = "작업 기록을 읽지 못했습니다. 폴더와 파일 권한을 확인하세요.";
        cx.notify();
      } finally { if (version === this.version) this.loading = false; }
    });
  }

  save(cx) {
    const project = this.project;
    const note = this.note.value().trim();
    if (this.saving || !this.editing || this.problem || !this.docs || !project || !note) return;
    const original = this.raw;
    const date = new Date();
    const today = [date.getFullYear(), String(date.getMonth()+1).padStart(2,"0"), String(date.getDate()).padStart(2,"0")].join("-");
    const value = appendNote(original, project.name, today, note, this.task);
    this.saving = true;
    const version = ++this.version;
    cx.notify();
    cx.spawn(async cx => {
      try {
        // The host checks the prior content atomically, including creation of a new file.
        await writeTextFile(path(project, "PROJECT_MEMORY.md"), value, original);
        if (version !== this.version) return;
        this.raw = value;
        this.docs = documents(value, this.history);
        this.section = "notes";
        this.note.set_value("");
        this.search.set_value("");
        this.query = "";
        this.editing = false;
        notify({ title: project.name + " · 작업 메모를 저장했습니다", level: "success" });
      } catch {
        notify({ title: "메모를 저장하지 못했습니다", body: "파일이 변경됐거나 쓰기 권한이 없습니다. 새로고침 후 다시 시도하세요.", level: "error" });
      } finally {
        this.saving = false;
        this.loading = false;
        if (version !== this.version && this.project) this.load(this.project, cx);
        cx.notify();
      }
    });
  }

  summary(t,p,body,logs) {
    const curated = p.brief;
    const changed = curated && sourceChanged(this.raw,curated);
    const brief = curated && !changed ? curated : extract(this.raw);
    const latest = logs[0], todo = logs.find(n => n.task);
    if (changed) body.child(caption("새 기록 반영 · 문서에서 발췌",amber));
    if (latest && !latest.task) body.child(v_flex().flex_none().gap(4)
      .child(caption("최근 메모   " + latest.date, violet)).child(text(latest.text)));
    if (brief.title) {
      body.child(v_flex().flex_none().gap(7).child(row().child(caption("확인한 내용",t.accent))
        .child(gap()).when(!!brief.date, el => el.child(caption(brief.date))))
        .child(text(brief.title,t.foreground,18).font_semibold())
        .when(!!brief.result && !brief.chart, el => el.child(text(brief.result,t.muted))));
    }
    if (brief.chart) {
      const chart=v_flex().flex_none().gap(10).p(13).rounded(9).bg(t.surface);
      chart.child(caption("가장 긴 교선의 길이"));
      const max = Math.max(...brief.chart.map(b => b.n),1);
      brief.chart.forEach((b,i) => {
        const c=i ? amber : mint;
        chart.child(v_flex().gap(5).flex_none()
          .child(row().child(caption(b.name,t.foreground)).child(gap()).child(title(b.value,13.5).text_color(c)))
          .child(h_flex().h(7).rounded(4).bg(t.raised).overflow_hidden()
            .child(div().h(7).rounded(4).bg(c).w((100*b.n/max).toFixed(1)+"%"))));
      });
      body.child(chart);
      if (brief.insight) body.child(text(brief.insight,t.foreground,15));
    }
    const step = todo?.text || brief.next;
    if (step) body.child(v_flex().flex_none().gap(6).rounded(9).bg("#89b4fa14").border_1().border_color("#89b4fa38").p(13)
      .child(row().text_color(t.accent).child(icon("circle-check",15)).child(title("다음에 할 일",13.5))
        .when(!!todo, el => el.child(gap()).child(caption(todo?.date))))
      .child(text(step,t.foreground,15.5)));
    if (brief.caution) body.child(v_flex().flex_none().gap(5).child(caption("확인할 점",amber))
      .child(text(brief.caution,t.muted,14.5)));
    if (!brief.title && !logs.length) body.child(text("저장된 요약이 없습니다. 메모나 다음 할 일을 추가해 주세요.",t.muted));
    if (brief.basis?.length) {
      const expanded = this.evidence;
      body.child(rule(t)).child(row().id("brief-evidence").h(32).cursor_pointer().text_color(t.muted)
        .hover(s => s.text_color(t.foreground)).on_click((_e,cx) => { this.evidence = !expanded;cx.notify(); })
        .child(icon(expanded ? "chevron-down" : "chevron-right",14)).child(title("판단 근거",14))
        .child(caption(String(brief.basis.length),t.accent)));
      if (expanded) {
        for (const s of brief.basis) body.child(text(s,t.muted,13.5));
        if (brief.reference) body.child(text(brief.reference,t.accent,12.5));
      }
    }
    if (changed && curated.title) body.child(v_flex().gap(4).flex_none()
      .child(caption(curated.date + " 기록")).child(text(curated.title,t.muted)));
    if (this.raw) body.child(row().child(button("view-source","기록 원문",cx=>this.sectionTo("source",cx),"file-text")));
  }

  sectionTo(id,cx) {
    this.section=id; this.search.set_value(""); this.query=""; this.ref=null; this.confirm=null;
    cx.notify();
  }

  detail(t,body,logs,history) {
    const q=this.query.toLowerCase();
    if (this.section === "history") {
      const matches=history.filter(h=>[h.topic,h.date,h.ref].join(" ").toLowerCase().includes(q));
      if (!matches.length) body.child(text(q ? "검색 결과가 없습니다." : "저장된 대화 색인이 없습니다.",t.muted));
      matches.forEach((h,i)=>body.child(v_flex().id("conversation-"+i).flex_none().p(11).gap(5).rounded(9)
        .bg(t.surface).cursor_pointer().hover(s=>s.bg(t.hover)).on_click((_e,cx)=>{
          this.ref = this.ref===h.ref ? null : h.ref; cx.notify();
        }).child(row().child(caption(h.date,t.accent)).child(gap()).child(caption(this.ref===h.ref ? "ID 닫기" : "ID 보기")))
        .child(text(h.topic))
        .when(this.ref===h.ref, el=>el.child(TextView.markdown("id-"+i,h.ref).raw_html(false).selectable(true)))));
    } else if (this.section === "notes") {
      if (!logs.length) body.child(text("추가한 메모와 할 일이 여기에 모입니다.",t.muted));
      logs.forEach(n=>body.child(v_flex().flex_none().gap(6).rounded(9).bg(t.surface).p(12)
        .child(row().child(tag(n.task?"할 일":"메모",n.task?t.accent:violet)).child(caption(n.date)))
        .child(text(n.text)).child(caption(n.source))));
    } else {
      const original = this.raw || "";
      const sub = q ? original.split(/\n\s*\n/).filter(part=>part.toLowerCase().includes(q)).join("\n\n") : original;
      body.child(button("return-summary","요약으로",cx=>this.sectionTo("overview",cx),"chevron-left"));
      if (sub) body.child(div().text_size(14).child(TextView.markdown("original-"+this.project.id,
        sub.replace(/!?\[([^\]]*)\]\([^)\n]*\)/g,"$1")).raw_html(false).selectable(true)));
      else body.child(text("표시할 내용이 없습니다.",t.muted));
    }
  }
  memory(t) {
    const list = all(), space = active(), request = shared(PREVIEW);
    const current = projectAt(list,space);
    const groups = this.groups();
    const members = groups.flatMap(g => g.members);
    const selected = request && request.space === space?.id && members.find(m => m.id === request.id);
    const p = selected || members.find(m => m.id === current?.id) || groups.find(g => g.pinned)?.primary || groups[0]?.primary;
    const group = groups.find(g => g.members.includes(p));
    if (this.project?.id !== p?.id || this.project?.memoryFolder !== p?.memoryFolder) {
      this.version++;
      this.docs=this.problem=this.raw=this.history=null;
      this.query="";this.search.set_value("");this.note.set_value("");
      this.section="overview";this.editing=false;this.evidence=false;this.confirm=null;
      if (p) this.load(p,this.cx);
    }
    this.project=p;
    const panel=surface(t,"project-memory");
    panel.child(row().child(button("back-projects","Projects",()=>selectPanel("projects"),"chevron-left"))
      .child(gap())
      .when(!!p && p.id !== current?.id, el => el.child(current ?
        button("follow","현재 작업",()=>setShared(PREVIEW,null),"layers") : caption("미리보기",violet)))
      .child(close()));
    const live=snapshot(), target=archiveScope(live,space,p);
    if (!p) {
      if (!space?.machine && target.count) {
        const body=scroll("recap-space-"+target.key);
        this.overview.render(t,body,target,live);
        return panel.child(title(target.name,18)).child(body);
      }
      return panel.child(text("Projects에서 폴더를 추가하세요.",t.muted));
    }
    const sharedName=p.memoryFolder?.replace(/\\/g,"/").split("/").pop();
    const history=historyEntries(this.history), logs=entries(this.raw);
    const source=p.ssh ? "SSH · " + p.ssh + (sharedName ? "    /    " + sharedName + " 기록" : "") :
      p.archive ? "기록 폴더 · " + p.name : p.folder;
    panel.child(row().child(title(p.label,18).tooltip(source)).child(gap())
        .child(button("memory-pin","",()=>togglePin(group,p),group.pinned && group.primary.id===p.id?"pin":"pin-off",group.pinned && group.primary.id===p.id,
          group.pinned && group.primary.id===p.id?"주제 고정 해제":"이 작업을 주제 대표로 고정")));
    panel.child(row().gap(5)
      .children([["overview","요약"],["notes","메모" + (logs.length?" "+logs.length:"")],["history","이전 대화" + (history.length?" "+history.length:"")]]
        .map(([id,label])=>button("section-"+id,label,cx=>this.sectionTo(id,cx),null,this.section===id)))
      .child(gap()).child(button("reload","",cx=>{this.load(p,cx);this.overview.load(target,live,true);},"clock",false,"다시 읽기")));
    if (this.section==="history" || this.section==="source") panel.child(row().child(field(this.search,t)));
    const body=scroll("brief-"+p.id+"-"+this.section+"-"+this.query);
    if (this.section==="overview" && !live?.disabled && (target.count || live?.error || (!this.raw && !p.brief && !this.problem))) {
      this.overview.render(t,body,target,live,(this.raw || p.brief) ? cx=>this.sectionTo("document",cx) : null);
    } else if (this.problem || !this.docs) body.child(text(this.problem || "작업 기록을 읽고 있습니다…",t.muted));
    else if (this.section==="document" || this.section==="overview") {
      if(this.section==="document")body.child(button("return-topics","작업 요약",cx=>this.sectionTo("overview",cx),"chevron-left"));
      this.summary(t,p,body,logs);
    }
    else this.detail(t,body,logs,history);
    if (this.section==="notes" && !p.ssh) body.child(row().child(button("remove",this.confirm===p.id?"목록에서만 제외할게요":"목록에서 제외",
      cx=>this.remove(p,cx),"minus",false,"원본 폴더는 유지됩니다")));
    panel.child(body).child(rule(t));
    if (this.editing) panel.child(v_flex().gap(7).flex_none()
      .child(div().truncate().text_size(12).text_color(t.muted).tooltip(path(p,"PROJECT_MEMORY.md")).child(path(p,"PROJECT_MEMORY.md")))
      .child(row().child(field(this.note,t)))
      .child(row().gap(4)
        .child(button("as-note","메모",cx=>{this.task=false;cx.notify();},null,!this.task))
        .child(button("as-task","할 일",cx=>{this.task=true;cx.notify();},null,this.task))
        .child(gap()).child(button("cancel","취소",cx=>{if(!this.saving){this.note.set_value("");this.editing=false;cx.notify();}}))
        .child(button("save",this.saving?"저장 중":"저장",cx=>this.save(cx),"check",true))));
    else panel.child(row().gap(6)
      .when(!!this.docs && !this.problem,el=>el.child(button("add-note","기록",cx=>{
        this.task=false;this.editing=true;cx.notify();cx.timer.after(40,()=>this.note.focus());
      },"square-pen",false,"메모 또는 다음 할 일 추가")))
      .child(gap()).child(button("open-work",matchSpace(p,spaces())?"이동":"열기",()=>openProject(p,false),null,false,p.folder))
      .child(button("new-chat","새 대화",()=>openProject(p,true),"plus",true,"노트북 Codex에서 시작")));
    return panel;
  }

  render() {
    if (this.recapControls) return this.recapControls.render(theme());
    if (this.historyWindow) return this.historyWindow.render(theme());
    if (this.handoff) return this.handoff.render(theme());
    return this.panel ? this.memory(theme()) : this.launcher(theme());
  }
}
