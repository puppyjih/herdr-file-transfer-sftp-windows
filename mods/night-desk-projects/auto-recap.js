import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, openOverlay, props, shared } from "herdr";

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

const FIELDS = [
  ["progress","진행","#94e2d5"], ["issue","문제","#f9c796"], ["next","다음","#91baff"]
];

function topicCard(t, target, item) {
  const card=v_flex().id("topic-"+item.id).min_w(0).flex_none().gap(7).p(11).rounded(9)
    .border_1().border_color(t.border).bg(t.surface)
    .cursor_pointer().hover(s=>s.border_color("#5b6989"))
    .on_click(()=>openArchive(target,item));
  card.child(row().gap(5).mb(2)
    .child(label(item.name,t.foreground,14).font_semibold().flex_1()
      .tooltip(item.name+" · 원문 "+item.count+"건 보기"))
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
    const limit=4;
    for (const item of this.items.slice(0,this.more?undefined:limit)) body.child(topicCard(t,target,item));
    if(this.items.length>limit)body.child(row().justify_center().child(button("more",
      this.more?"최근 "+limit+"개만 보기":"다른 작업 "+(this.items.length-limit)+"개 보기",t,cx=>{this.more=!this.more;cx.notify();})));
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
          .child(label(when(item.at),t.accent).flex_none()))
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
