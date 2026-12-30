import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, notify, openOverlay, panes, props, run, shared, setShared, spaces } from "herdr";

const SNAPSHOT = "night-desk.recap.auto";
const PAGE = 24;
const row = () => h_flex().min_w(0).items_center().gap(7).flex_none();
const label = (s,c,size=12) => div().min_w(0).text_size(size).text_color(c).truncate().child(s);
function when(at) {
  const d=new Date(at*1000), pad=n=>String(n).padStart(2,"0");
  return pad(d.getMonth()+1)+"/"+pad(d.getDate())+" "+pad(d.getHours())+":"+pad(d.getMinutes());
}
function button(id, name, t, click) {
  return row().id("auto-"+id).px(8).h(26).text_color(t.accent).text_size(12).rounded(5)
    .cursor_pointer().hover(s=>s.bg(t.raised)).on_click((_event,cx)=>{cx.stop_propagation();click(cx);}).child(name);
}
function show(item, python) {
  openOverlay({mod:"night-desk-activity",kind:"dialog",width:590,height:510,props:{subagentResult:{
    recap:true,parent:item.thread,child:item.thread,turn:item.turn,address:item.address,name:item.title,
    parentTitle:item.space+"  ·  "+when(item.at),status:"done",python
  }}});
}

// One selected project controls both the cards and their source history.
export function archiveScope(snapshot, space, project) {
  const scope=project ? "project" : "space";
  const key=project?.id || space?.id;
  const matches=(snapshot?.heads || []).filter(h=>key && (project ? h.project : h.spaceId)===key);
  return {scope,key,name:project?.name || space?.name || "현재 작업공간",
    latest:matches[0],count:matches.reduce((n,h)=>n+h.total,0),
    signature:JSON.stringify([snapshot?.topicsVersion,matches.map(h=>[h.spaceId,h.project,h.thread,h.turn,h.total])])};
}
export function openArchive(target, topic) {
  const {scope,key,name}=target;
  openOverlay({mod:"night-desk-projects",kind:"dialog",width:540,height:540,
    props:{archive:{scope,key,name:topic?.name || name,topic:topic?.id}}});
}

function liveCodex() {
  return panes().filter(p=>p.terminal && !p.terminal.includes("/") &&
      /codex/i.test(p.app || p.program?.key || p.program?.name || ""))
    .map(p=>({address:p.terminal,pane:p.pane,title:p.title,cwd:p.cwd}));
}

function continueChat(owner, cx, source) {
  if(owner.resuming || checking())return;
  const overlay=props().overlay;
  const python=shared(SNAPSHOT)?.python || "python";
  const targets=liveCodex();
  const errors={
    missing:"이 답변의 Codex 대화를 이 PC에서 찾지 못했습니다.",
    archived:"Codex에서 보관한 대화입니다. 보관을 해제한 뒤 다시 시도하세요.",
    folder:"기존 대화의 작업 폴더를 찾지 못했습니다.",
    ambiguous:"같은 폴더에 같은 이름의 대화가 여러 개라 열려 있는 창을 구분할 수 없습니다."
  };
  owner.resuming=source.turn;
  cx.notify();
  cx.spawn(async cx=>{
    try {
      const result=await exec(python,["-B",appHome()+"/mods/night-desk-activity/codex-children.py",
        "recap-resume",JSON.stringify({...source,targets})],{timeout:5000});
      if(result.code!==0)throw Error();
      const dest=JSON.parse(result.stdout);
      if(dest.error)throw Error(errors[dest.error]);
      if(dest.thread!==source.thread || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(dest.thread))throw Error();
      // Recheck after the asynchronous lookup. A pane can close or be reused
      // while the menu is open, and Codex's spinner changes every frame.
      const current=liveCodex();
      const identity=p=>[p.address,p.pane,p.cwd,p.title?.replace(/^[\u2800-\u28ff✦✧⚡●◌\s]+/,"")];
      if(JSON.stringify(current.map(identity))!==JSON.stringify(targets.map(identity)))
        throw Error("열린 대화가 바뀌었습니다. 다시 시도하세요.");
      if(dest.address) {
        const live=current.find(p=>p.address===dest.address);
        if(!live?.pane)throw Error();
        closeOverlay(overlay);
        run("pane.focus",{pane:live.pane});
      } else {
        if(!dest.folder)throw Error();
        const space=spaces().find(s=>s.id===dest.space && !s.machine);
        const launch={folder:dest.folder,argv:["codex","--no-daemon","resume",dest.thread]};
        closeOverlay(overlay);
        if(space)run("tab.new",{space:space.id,...launch});
        else run("space.new",{machine:"",...launch});
      }
    } catch(error) {
      owner.resuming=null;
      notify({title:"대화를 이어갈 수 없습니다",body:error.message || "로컬 Codex 기록을 확인하세요.",level:"warning"});
      cx.notify();
    }
  });
}

const FIELDS = [
  ["progress","진행","#94e2d5"], ["issue","문제","#f9c796"], ["next","다음","#91baff"]
];

// Filter the overview only. The source history, topic mapping and counts stay intact.
const viewKey = target => "night-desk.recap.view." + JSON.stringify([target.scope,target.key]);
const icon = name => svg("mods/workspace-chrome/"+name+".svg").size(14).flex_none();

function topicView(key, items) {
  const saved=shared(key);
  const hidden=new Set(Array.isArray(saved?.hidden) ? saved.hidden : []);
  const selected=new Set(Array.isArray(saved?.selected) ? saved.selected : []);
  const available=items.filter(item=>!hidden.has(item.id));
  const picked=available.filter(item=>selected.has(item.id));
  return {hidden,available,picked,visible:picked.length ? picked : available,
    removed:items.filter(item=>hidden.has(item.id))};
}

function saveView(key, hidden, selected) {
  setShared(key,{hidden:[...hidden],selected:[...selected].filter(id=>!hidden.has(id))});
}

function openTopicControls(key, items, id, initial, source) {
  // A menu opens at the pointer. Its chooser gets titles and stable IDs, never answers.
  const popup=id!=null;
  openOverlay({mod:"night-desk-projects",
    ...(popup ? {kind:"popup",width:190,at:"pointer"} :
      {kind:"dialog",width:380,height:Math.min(472,138+items.length*39)}),
    props:{recapView:{key,id,initial,source,items:items.map(({id,name})=>({id,name}))}}});
}

export class RecapControls {
  constructor(request, cx) {
    this.request=request;
    this.focus=cx.focus_handle();
    this.focus.focus();
    this.at=0;
    const {key,items}=request;
    const {picked}=topicView(key,items);
    this.checked=new Set(picked.map(item=>item.id));
    if(!this.checked.size && request.initial!=null)this.checked.add(request.initial);
  }

  render(t) {
    const {key,id,items,source}=this.request;
    const {hidden,picked,available}=topicView(key,items);
    const close=()=>closeOverlay(props().overlay);
    const apply=selection=>{saveView(key,hidden,selection);close();};
    const selected=picked.map(item=>item.id);
    const root=v_flex().id("recap-controls").track_focus(this.focus).min_h(0).w_full().bg(t.popover);
    if(id!=null) {
      const single=selected.length===1 && selected[0]===id;
      const actions=[
        ...(source ? [[this.resuming?"대화 확인 중…":source.multiple?"최근 대화 이어가기":"대화 이어가기",
          "terminal",cx=>continueChat(this,cx,source)]] : []),
        [single?"전체 보기":"이 작업만 보기",single?"layers":"circle-check",()=>apply(single?[]:[id])],
        [picked.length?"선택 변경…":"여러 작업 선택…","square",()=>{
          close();
          openTopicControls(key,items,null,id);
        }],
        ["요약에서 숨기기","minus",()=>{hidden.add(id);apply(selected);}]
      ];
      return root.p(5).on_key_down((e,cx)=>{
        if(this.resuming)return;
        if(e.key==="down" || e.key==="up")this.at=(this.at+(e.key==="down"?1:actions.length-1))%actions.length;
        else if(e.key==="enter")actions[this.at][2](cx);
        else if(e.key==="escape")close();
        else return;
        cx.stop_propagation();cx.notify();
      }).children(actions.map(([name,glyph,run],i)=>row().id("recap-action-"+i).h(32).px(9).rounded(6)
        .when(i===this.at,el=>el.bg(t.selected)).hover(s=>s.bg(t.raised)).cursor_pointer()
        .on_click((_e,cx)=>{cx.stop_propagation();if(!this.resuming)run(cx);})
        .child(icon(glyph).text_color(glyph==="minus"?"#f9c796":glyph==="terminal"?t.accent:t.muted))
        .child(label(name,t.foreground,13))));
    }
    const choices=available.filter(item=>this.checked.has(item.id));
    const list=v_flex().id("recap-choices").min_h(0).flex_1().gap(4).overflow_y_scrollbar();
    for(const item of available) {
      const checked=this.checked.has(item.id);
      list.child(row().id("choose-"+item.id).h(35).px(9).rounded(6)
        .when(checked,el=>el.bg(t.selected)).hover(s=>s.bg(t.raised)).cursor_pointer()
        .on_click((_e,cx)=>{
          if(checked)this.checked.delete(item.id);else this.checked.add(item.id);
          cx.notify();
        })
        .child(icon(checked?"circle-check":"square").text_color(checked?t.accent:t.muted))
        .child(label(item.name,t.foreground,13).flex_1().tooltip(item.name)));
    }
    return root.h_full().p(15).gap(10)
      .child(label("요약에 표시할 작업",t.foreground,15).font_semibold().flex_none())
      .child(list)
      .child(row().child(button("cancel","취소",t,close)).child(div().flex_1())
        .when(!!choices.length,el=>el.child(button("apply",choices.length+"개만 보기",t,
          ()=>apply(choices.map(item=>item.id))).bg(t.selected)))
        .when(!choices.length,el=>el.child(label("작업을 선택하세요",t.muted))));
  }
}

function topicCard(t, target, item, menu) {
  const card=v_flex().id("topic-"+item.id).min_w(0).flex_none().gap(7).p(11).rounded(9)
    .border_1().border_color(t.border).bg(t.surface)
    .cursor_pointer().hover(s=>s.border_color("#5b6989"))
    .on_mouse_down("right",(_e,cx)=>{cx.stop_propagation();menu();})
    .on_click(()=>openArchive(target,item));
  card.child(row().gap(5).mb(2)
    .child(label(item.name,t.foreground,14).font_semibold().flex_1()
      .tooltip(item.name+" · 원문 "+item.count+"건 보기 · 우클릭으로 대화 이어가기 및 표시 설정"))
    .child(label(when(item.at),t.muted,10.5).flex_none()));
  for(const [key,name,color] of FIELDS) {
    const field=item.lines[key];
    if(!field)continue;
    const hint=when(field.at)+"  "+field.detail;
    card.child(row().gap(7)
      .child(label(name,color,11.5).font_semibold().w(24).flex_none())
      .child(label(field.text,t.foreground,12.5).flex_1().tooltip(hint)));
  }
  if(!FIELDS.some(([key])=>item.lines[key]))card.child(label("요약할 내용이 부족합니다. 원문 보기",t.muted));
  return card;
}

export class RecapOverview {
  constructor(cx) {
    this.cx=cx;
    this.version=0;
    this.items=[];
  }

  load(target, snapshot, force=false) {
    const scopeKey=JSON.stringify([target.scope,target.key]);
    const signature=scopeKey+target.signature;
    if(!force && this.signature===signature)return;
    if(this.scopeKey!==scopeKey || !target.count) {
      this.items=[];
      this.more=false;
      this.showHidden=false;
      this.scopeKey=scopeKey;
    }
    this.signature=signature;
    const generation=++this.version;
    this.failed=false;
    this.loading=false;
    if(checking() || !target.count)return;
    this.loading=true;
    const request=JSON.stringify({scope:target.scope,key:target.key});
    this.cx.spawn(async cx=>{
      try {
        const result=await exec(snapshot?.python || "python",
          ["-B",appHome()+"/mods/night-desk-activity/recap_topics.py",request],{timeout:7000});
        if(generation!==this.version)return;
        if(result.code!==0)throw Error("recap");
        const data=JSON.parse(result.stdout);
        if(!Array.isArray(data))throw Error("invalid topics");
        this.items=data;
      } catch {
        if(generation===this.version)this.failed=true;
      } finally {
        if(generation===this.version){this.loading=false;cx.notify();}
      }
    });
  }

  render(t, body, target, snapshot, reference) {
    this.load(target,snapshot);
    if(snapshot?.error || this.failed)body.child(row().child(
      label(this.failed?"요약을 읽지 못했습니다.":"자동 기록을 다시 확인하고 있습니다.", "#f9c796").flex_1())
      .child(button("retry","다시 읽기",t,()=>this.load(target,snapshot,true))));
    if(!this.items.length && this.loading)body.child(label("작업을 정리하고 있습니다…",t.muted));
    if(!target.count && !snapshot?.error)body.child(label("새 답변이 끝나면 작업별로 정리됩니다.",t.muted));
    const key=viewKey(target);
    const {hidden,available,picked,visible,removed}=topicView(key,this.items);
    if(picked.length || removed.length)body.child(row().gap(2)
      .when(!!picked.length,el=>el
        .child(button("pick","선택 "+picked.length+"개",t,()=>openTopicControls(key,available)).bg(t.selected))
        .child(button("reset","전체 보기",t,()=>saveView(key,hidden,[]))))
      .child(div().flex_1())
      .when(!!removed.length,el=>el.child(button("hidden",this.showHidden?"숨김 접기":"숨김 "+removed.length+"개",
        t,cx=>{this.showHidden=!this.showHidden;cx.notify();}))));
    if(this.showHidden && removed.length) {
      const list=v_flex().flex_none().gap(4).p(8).rounded(8).bg(t.surface);
      for(const item of removed)list.child(row()
        .child(label(item.name,t.muted).flex_1().tooltip(item.name))
        .child(button("restore-"+item.id,"복원",t,cx=>{
          hidden.delete(item.id);
          if(removed.length===1)this.showHidden=false;
          saveView(key,hidden,picked.map(p=>p.id));
          cx.notify();
        })));
      body.child(list);
    }
    if(!visible.length && removed.length && !this.showHidden)
      body.child(label("모두 숨겼습니다. 숨김 목록에서 복원할 수 있습니다.",t.muted));
    const limit=4;
    for(const item of visible.slice(0,this.more || picked.length?undefined:limit)) {
      const source=item.latest && {scope:target.scope,key:target.key,thread:item.latest.thread,
        turn:item.latest.turn,multiple:item.threads.length>1};
      body.child(topicCard(t,target,item,()=>openTopicControls(key,available,item.id,null,source)));
    }
    if(!picked.length && visible.length>limit)body.child(row().justify_center().child(button("more",
      this.more?"최근 "+limit+"개만 보기":"다른 작업 "+(visible.length-limit)+"개 보기",t,cx=>{this.more=!this.more;cx.notify();})));
    body.child(row().gap(3)
      .when(!!target.count,el=>el.child(button("all","답변 원문 "+target.count+"건",t,()=>openArchive(target))))
      .child(div().flex_1())
      .when(!!reference,el=>el.child(button("doc","문서 요약",t,reference))));
  }
}

export class RecapHistory {
  constructor(target,cx) {
    this.target=target;
    this.offset=0;
    this.rows=[];
    this.version=0;
    this.cx=cx;
  }
  load(cx,offset) {
    if(checking())return;
    const generation=++this.version;
    this.loading=true;
    this.offset=offset;
    this.failed=false;
    const python=shared(SNAPSHOT)?.python || "python";
    const request=JSON.stringify({scope:this.target.scope,key:this.target.key,topic:this.target.topic,offset,limit:PAGE+1});
    cx.spawn(async cx=>{
      try {
        const result=await exec(python,["-B",appHome()+"/mods/night-desk-activity/codex-children.py","recap-list",request],{timeout:6500});
        if(this.version!==generation)return;
        if(result.code!==0)throw Error("recap");
        this.rows=JSON.parse(result.stdout);
      } catch {
        if(this.version===generation)this.failed=true;
      } finally {
        if(this.version===generation){this.loading=false;cx.notify();}
      }
    });
  }
  render(t) {
    const snapshot=shared(SNAPSHOT);
    const signature=JSON.stringify(snapshot?.heads?.filter(h=>
      (this.target.scope==="project"?h.project:h.spaceId)===this.target.key) || []);
    if(signature!==this.signature) {
      this.signature=signature;
      this.load(this.cx,this.offset);
    }
    const list=v_flex().id("recap-page-"+this.offset).flex_1().min_h(0).gap(7).overflow_y_scrollbar();
    if(this.failed)list.child(label("기록을 열지 못했습니다. 다시 읽기를 눌러 주세요.","#f9e2af"));
    else if(!this.rows.length)list.child(label(this.loading?"기록을 읽고 있습니다…":"아직 저장된 답변이 없습니다.",t.muted));
    else for(const item of this.rows.slice(0,PAGE)){
      list.child(v_flex().id("auto-row-"+item.thread+"-"+item.turn).p(12).gap(7).min_w(0).flex_none().rounded(7)
        .bg(t.surface).cursor_pointer().hover(s=>s.bg(t.raised)).on_click(()=>show(item,snapshot?.python))
        .child(row().child(label(item.title,t.foreground,14).font_semibold().flex_1())
          .child(label(when(item.at),t.muted).flex_none())
          .child(button("resume-"+item.thread+"-"+item.turn,this.resuming===item.turn?"확인 중…":"대화 이어가기",t,
            cx=>continueChat(this,cx,{scope:this.target.scope,key:this.target.key,thread:item.thread,turn:item.turn}))
            .tooltip("이 답변이 속한 대화의 최신 상태에서 계속합니다")))
        .child(div().text_size(13).line_height("19px").text_color(t.muted).child(item.preview)));
    }
    return v_flex().size_full().min_h(0).gap(12).p(16).bg(t.chrome)
      .child(row().child(label(this.target.name+" · 답변 원문",t.foreground,16).font_semibold().flex_1())
        .child(button("reload","다시 읽기",t,cx=>this.load(cx,0)))
        .child(button("close","닫기",t,()=>closeOverlay(props().overlay))))
      .child(list)
      .child(row().child(label("Codex 최종 답변 · 최신순",t.muted).flex_1())
        .when(this.offset>0,el=>el.child(button("prev","이전",t,cx=>this.load(cx,this.offset-PAGE))))
        .when(this.rows.length>PAGE,el=>el.child(button("next","다음",t,cx=>this.load(cx,this.offset+PAGE)))));
  }
}
