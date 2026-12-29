import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Textarea, TextareaState } from "gpui-base";
import { agents, shared, props, closeOverlay, checking, hc, notify, readTextFile, writeTextFile } from "herdr";
import { appendNote } from "./model.js";

const row = () => h_flex().items_center().min_w(0).flex_none().gap(8);
const line = (txt, color, size=12) => div().min_w(0).truncate().text_color(color).text_size(size).child(txt);
const clean = s => String(s || "").replace(/^[\u2800-\u28ff✦✧⚡●◌\s]+/u, "")
  .replace(/\s+\|\s+[^|]+$/, "").replace(/[\x00-\x1f]/g, " ").trim();
const day = d => [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
const kinds = [["agent","다른 에이전트"],["note","Recap 메모"],["task","다음 할 일"]];
const stateLabels = {idle:"전달 가능",working:"작업 중",blocked:"입력 대기",done:"결과 미확인"};

function button(id, label, t, click, active=false, disabled=false) {
  const b = row().id("handoff-"+id).h(31).px(11).rounded(6).border_1().justify_center()
    .bg(active ? "#89b4fa20" : t.surface).border_color(active ? t.accent : t.border)
    .text_size(12).font_medium().text_color(disabled ? t.dim : active ? t.accent : t.foreground).child(label);
  return disabled ? b : b.cursor_pointer().hover(s=>s.bg(t.raised)).on_click((_e,cx)=>click(cx));
}

// A draft lives only for the lifetime of this dialog. Targets are never inferred
// from the currently focused pane, which may have changed since the answer.
export class Handoff {
  constructor(source, projects) {
    this.source = source;
    this.projects = projects;
    this.mode = "agent";
    this.draft = TextareaState.new({ value:source.text, rows:6, placeholder:"전달할 결과나 다음 작업을 입력하세요" });
    this.search = InputState.new({ placeholder:"작업명 또는 프로젝트 검색" });
    for (const field of [this.draft, this.search]) field.on("change", (_e,cx)=>{
      this.confirm = null;
      this.error = "";
      if (field === this.search) this.selected = null;
      cx.notify();
    });
  }

  options() {
    if (this.mode !== "agent") return this.projects().map(p=>{
      const file = (p.memoryFolder || p.folder) + "/PROJECT_MEMORY.md";
      return { id:p.id, key:JSON.stringify([p.id,p.name,file]), name:p.name, detail:file, file, ready:true };
    });
    const aliases = shared("night-desk.names") || {};
    return agents().filter(a=>a.address !== this.source.address && a.pane && a.program?.agent)
      .map(a=>{
        const title = clean(a.title);
        const name = aliases[a.pane]?.name || a.pane_name || title || a.program.name;
        return { id:a.address, key:JSON.stringify([a.address,a.pane,a.space,a.app,title,name,a.since]),
          name, detail:[a.space_name,a.program.name,a.address].filter(Boolean).join("  ·  "),
          ready:a.status==="idle", status:stateLabels[a.status] || "확인 필요" };
      }).sort((a,b)=>Number(b.ready)-Number(a.ready));
  }

  reset(mode,cx) {
    if (this.busy) return;
    this.mode = mode;
    this.selected = this.confirm = null;
    this.search.set_value("");
    this.error = "";
    cx.notify();
  }

  proceed(cx) {
    if (checking() || this.busy) return;
    const target = this.options().find(o=>o.key===this.selected);
    const text = this.draft.value().trim();
    const mode = this.mode;
    const send = mode === "agent";
    if (!target?.ready || !text || (send && text.length>12000)) {
      this.confirm = null;
      this.error = "내용과 대상을 다시 확인하세요.";
      cx.notify();
      return;
    }
    if (this.confirm?.key !== target.key || this.confirm.text !== text || this.confirm.mode !== mode) {
      this.confirm = {key:target.key, text, mode};
      this.error = "";
      cx.notify();
      return;
    }
    const source = clean(this.source.source).slice(0,120) || "Codex";
    this.busy = true;
    this.confirm = null;
    cx.notify();
    cx.spawn(async cx=>{
      try {
        if (send) {
          const current = this.options().find(o=>o.key===target.key);
          if (!current?.ready) throw new Error("changed");
          const message = "[작업 인수인계 · " + source + "]\n" + text;
          const result = await hc(["send","--if","idle",target.id,"--",message]);
          if (result.code !== 0) throw new Error("delivery");
        } else {
          const raw = await readTextFile(target.file);
          const next = appendNote(raw, target.name, day(new Date()), "["+source+"] "+text, mode==="task");
          if (next.length > 1048576 || encodeURIComponent(next).replace(/%[0-9A-F]{2}/g,"x").length > 1048576)
            throw new Error("size");
          await writeTextFile(target.file, next, raw);
        }
        notify({title:send ? "작업을 전달했습니다" : mode==="task" ? "다음 할 일을 저장했습니다" : "Recap 메모를 저장했습니다",
          body:target.name, level:"success"});
        closeOverlay(props().overlay);
      } catch (err) {
        this.busy = false;
        this.error = send ? "전달을 확인하지 못했습니다. 재시도 전에 대상 창을 확인하세요." :
          err.message==="size" ? "기록이 1 MiB를 넘습니다. 내용을 줄여 주세요." : "저장하지 못했습니다. 폴더 권한과 파일 변경 여부를 확인하세요.";
        cx.notify();
      }
    });
  }

  render(t) {
    const send = this.mode === "agent";
    const q = this.search.value().trim().toLowerCase();
    const options = this.options().filter(o=>(o.name+" "+o.detail).toLowerCase().includes(q));
    const target = options.find(o=>o.key===this.selected && o.ready);
    const count = this.draft.value().trim().length;
    const long = send && count>12000;
    const arm = this.confirm && target && this.confirm.key===target.key;
    const list = v_flex().id("handoff-options-"+this.mode+"-"+q).w_full().min_h(0).flex_1().gap(4).overflow_y_scrollbar();
    for (const o of options) {
      const active = o.key === target?.key;
      const item = row().id("handoff-to-"+o.id).px(10).h(43).rounded(6).border_1().tooltip(o.name+" · "+o.detail)
        .border_color(active?t.accent:t.border).bg(active?"#89b4fa19":t.surface)
        .child(v_flex().min_w(0).flex_1().gap(2).child(line(o.name,active?t.accent:t.foreground,13).font_medium())
          .child(line(o.detail,t.muted,11)))
        .child(line(active?"✓ 선택됨":o.status || "선택", active?t.accent:o.ready?"#9bdac8":t.muted,11).flex_none());
      if (o.ready && !this.busy) item.cursor_pointer().hover(s=>s.bg(t.raised)).on_click((_e,cx)=>{
        this.selected = o.key; this.confirm = null; this.error = ""; cx.notify();
      });
      list.child(item);
    }
    if (!options.length) list.child(line(q ? "검색 결과가 없습니다." : send ?
      "다른 에이전트 창을 열거나 Recap에 저장하세요." : "Projects에서 폴더를 먼저 추가하세요.",t.muted));
    const hint = this.error || (long ? "전달할 내용을 12,000자 이내로 줄여 주세요." :
      this.selected && !target ? "대상 상태가 바뀌었습니다. 다시 선택하세요." :
      arm ? (send ? "전달 즉시 실행됩니다  ·  " : "저장 위치  ·  ")+(send?target.name+"  /  "+target.detail:target.file) :
      send ? "대기 중인 다른 에이전트에 전달합니다. 실행할 요청을 본문에 적어 주세요." :
        "선택한 프로젝트의 PROJECT_MEMORY.md에 한 줄로 추가합니다.");
    return v_flex().size_full().min_h(0).p(18).gap(10).bg(t.background).text_color(t.foreground)
      .child(row().child(line("작업 인수인계",t.foreground,16).font_semibold().flex_none())
        .child(line(this.source.source,t.muted,12).flex_1())
        .child(button("close","닫기",t,()=>closeOverlay(props().overlay),false,this.busy)))
      .child(row().children(kinds.map(([id,label])=>button(id,label,t,cx=>this.reset(id,cx),this.mode===id,this.busy))))
      .child(row().child(line(this.source.truncated?"긴 답변의 앞부분입니다. 내용을 확인하세요.":"인수인계 내용",this.source.truncated?"#f9cf93":t.muted).flex_1())
        .child(line(count+"자",long?"#ff9aaf":t.muted,11)))
      .child(Textarea.new(this.draft).w_full().flex_none().h(145).p(10).rounded(6).border_1().border_color(t.border)
        .bg(t.chrome).text_color(t.foreground).text_size(13))
      .child(Input.new(this.search).w_full().flex_none().h(32).px(9).rounded(5).border_1().border_color(t.border)
        .bg(t.chrome).text_color(t.foreground).text_size(12))
      .child(list)
      .child(line(hint,this.error || long ? "#ff9aaf":arm?"#ffda97":t.muted,11.5).tooltip(hint).flex_none())
      .child(row().child(button("copy","내용 복사",t,cx=>cx.write_to_clipboard(this.draft.value())))
        .child(div().flex_1())
        .when(!!arm,el=>el.child(button("cancel","취소",t,cx=>{this.confirm=null;cx.notify();})))
        .child(button("go",this.busy?"처리 중…":arm?(send?"전달 및 실행":"저장 확정"):(send?"전달 확인":"저장 확인"),
          t,cx=>this.proceed(cx),true,!!this.busy || !target || !count || long)));
  }
}
