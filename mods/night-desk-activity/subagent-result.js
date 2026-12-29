import { div } from "gpui-kit";
import { h_flex, v_flex, TextView } from "gpui-base";
import { appHome, checking, closeOverlay, exec, openOverlay, props, setShared, shared, window } from "herdr";
import { character } from "./characters.js";

function action(id, label, onClick, t) {
  return div().id(id).h(24).px(8).flex_none().flex().items_center().rounded(4)
    .border_1().border_color(t.border).bg(t.surface).text_color(t.foreground).text_size(11)
    .cursor_pointer().hover(style => style.bg(t.hover)).on_click(onClick).child(label);
}

function textSection(id, heading, text, t, select) {
  const escaped = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const view = TextView.html(id, "<p>" + escaped.replace(/\r?\n/g, "<br>") + "</p>").selectable(true);
  if (select) view.on_selection_change(select);
  return v_flex().flex_none().gap(5).min_w(0)
    .child(div().text_color(t.muted).text_size(11).font_semibold().child(heading))
    .child(view.w_full());
}

export class SubagentResult {
  constructor(target) {
    this.target = target;
    this.data = null;
    this.error = null;
    this.loading = false;
    this.copied = false;
  }

  get status() { return this.data?.status ?? this.target.status; }

  shouldRefresh() { return !this.error && (this.status === "working" || this.status === "idle"); }

  markDisplayed() {
    const id = this.data?.resultId;
    if (!id || id === this.displayed || !this.data.final || !this.data.text || checking()) return;
    this.displayed = id;
    const receipts = shared("night-desk.inbox.receipts") ?? {};
    if (receipts[id] !== true) setShared("night-desk.inbox.receipts", { ...receipts, [id]: true });
  }

  refresh(cx) {
    if (this.loading || checking()) return;
    this.loading = true;
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const script = appHome() + "/mods/night-desk-activity/codex-children.py";
        const candidates = this.target.python ? [this.target.python] : window()?.platform === "windows"
          ? [appHome() + "/data/night-desk/python/python.exe", "python", "py", "python3"] : ["python3", "python"];
        for (const python of candidates) {
          const args = this.target.recap ? ["-B",script,"recap-result",this.target.parent,this.target.turn] :
            [script, "result", this.target.parent, this.target.child];
          if (!this.target.recap && this.target.turn) args.push(this.target.turn);
          const result = await exec(python, args, { timeout: 6500 }).catch(() => null);
          if (result?.code !== 0 || !result.stdout) continue;
          const data = JSON.parse(result.stdout);
          if (data?.text !== this.data?.text) { this.copied = false; this.selection = ""; }
          this.data = data;
          if (!this.data) this.error = "This Codex result is unavailable.";
          return;
        }
        this.error = "Could not read the Codex result. Try Refresh.";
      } catch {
        this.error = "Could not read the Codex result. Try Refresh.";
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  render(t, statuses) {
    this.markDisplayed();
    const state = statuses[this.status] || statuses.idle;
    const answer = this.data?.text;
    const task = this.data?.task || this.target.task;
    const body = v_flex().id("night-desk-result-scroll").w_full().flex_1().min_h(0)
      .overflow_y_scrollbar().px(15).py(12).gap(16);
    if (task) body.child(textSection("night-desk-result-task", "Task", task, t));
    const heading = this.data?.final ? "Final response" : "Latest message";
    if (answer) body.child(textSection("night-desk-result-response", heading, answer, t, (selection, cx) => {
      const next = selection?.text?.trim() || "";
      if (next !== this.selection) { this.selection = next; cx.notify(); }
    }));
    if (this.error || !answer) {
      const message = this.error || (this.loading ? "Loading result…" : this.shouldRefresh()
        ? "Waiting for the subagent's first message." : "No response was recorded for this turn.");
      body.child(div().text_size(12).text_color(this.error ? "#f38ba8" : t.muted).child(message));
    }
    if (this.data?.truncated) body.child(div().text_size(10).text_color(t.muted).child("Long text was shortened to 64,000 characters."));

    return v_flex().id("night-desk-subagent-result").size_full().min_h(0).bg(t.background).text_color(t.foreground)
      .child(h_flex().h(58).px(14).gap(8).flex_none().items_center().border_b(1).border_color(t.border).bg(t.chrome)
        .child(character(this.target.address, { scale: 1.05, baby: this.target.variant,
          index: shared("night-desk.animals")?.[this.target.address] }))
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().font_semibold().text_size(15).truncate().child(this.data?.name || this.target.name))
          .child(div().text_color(t.muted).text_size(11).truncate().child(this.target.parentTitle)))
        .child(div().px(6).py(3).rounded(4).flex_none().bg(t.surface).text_color(state.color).text_size(10).child(state.label))
        .child(action("night-desk-result-refresh", "↻", (_event, cx) => this.refresh(cx), t).tooltip("Refresh result"))
        .child(action("night-desk-result-close", "×", () => closeOverlay(props()?.overlay), t).tooltip("Close")))
      .child(body)
      .when(Boolean(answer), panel => panel.child(h_flex().h(44).gap(8).flex_none().px(14).justify_end().items_center()
        .border_t(1).border_color(t.border)
        .when(!!this.data?.final, bar => {
          const selected = this.selection;
          return bar.child(action("result-handoff", selected ? "선택 영역 인수인계" : "작업 인수인계", () => {
            openOverlay({ mod:"night-desk-projects", kind:"dialog", modal:true, width:610, height:548,
              props:{ handoff:{ text:selected || answer, address:this.target.address,
                source:this.data.name || this.target.name, truncated:!selected && this.data.truncated } } });
          }, t).text_color(t.accent).border_color(t.accent).tooltip("다른 에이전트로 전달하거나 Recap에 저장"))
            .child(div().flex_1());
        })
        .child(action("night-desk-result-copy", this.copied ? "Copied" : "Copy response", (_event, cx) => {
          cx.write_to_clipboard(answer);
          this.copied = true;
          cx.notify();
        }, t))));
  }
}
