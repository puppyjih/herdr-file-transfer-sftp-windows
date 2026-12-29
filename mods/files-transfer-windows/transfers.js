// Files: choose the destination first, then plan the complete drop/paste/selection.
// No job in a batch may start until all its name conflicts have been resolved.
import {div,svg} from "gpui-kit";
import {v_flex,h_flex} from "gpui-base";
import {checking,closeOverlay,notify,openOverlay,pickFolder,props,setShared,window} from "herdr";
import {win,windowsMessage,encodedCommand,psQuote,isWindowsPath,jobPath} from "./windows.js";
import {exec,machineLabel} from "./ssh.js";
import {browserPath,joinPath} from "./browser.js";
import {Explorer,apple} from "./explorer.js";

const mod="files-transfer-windows";
const uid=()=>Date.now().toString(36)+"-"+Math.random().toString(36).slice(2);
const windows=()=>window()?.platform==="windows";
const isWin=(on,path)=>on?isWindowsPath(path):windows();
const destination=job=>job.kind==="download"?job.destination:job.dir;
const receiver=job=>job.kind==="download"?null:job.on;
const terminalStates=new Set(["done","skipped","cancelled","failed"]);
const done=j=>terminalStates.has(j.state);
const kindLabel={upload:"업로드",download:"다운로드",move:"이동",copy:"복사"};
const labels={checking:"확인 중",conflict:"이름 중복",queued:"대기",starting:"준비 중",running:"전송 중",finalizing:"저장 중",
  cancelling:"취소 중",cancelled:"취소",skipped:"건너뜀",done:"완료",failed:"실패"};
const machine=on=>machineLabel(on)||"내 컴퓨터";
const live=j=>["starting","running","finalizing","cancelling"].includes(j.state);
export const transferMessage=err=>windowsMessage(err).slice(0,550);
const clock=ms=>{const d=new Date(ms);return [d.getHours(),d.getMinutes(),d.getSeconds()].map(x=>String(x).padStart(2,"0")).join(":");};
const normalized=(path,fold)=>fold?browserPath(path).normalize("NFC").toLowerCase():browserPath(path);
const regular=info=>info?.kind==="file";
const PS_INFO=`param([string]$request)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$data=$request|ConvertFrom-Json
$rows=foreach($p in $data.paths){
  $item=Get-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue
  if(!$item){@{kind='absent'};continue}
  if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){@{kind='link'};continue}
  if($item.PSIsContainer){@{kind='dir'};continue}
  $running=$null
  if($data.destination -and $item.Extension -ieq '.exe'){
    $running=Get-Process -Name ([WildcardPattern]::Escape($item.BaseName)) -ErrorAction SilentlyContinue |
      Where-Object {$_.Path -eq $item.FullName} | Select-Object -First 1 -ExpandProperty Id
  }
  @{kind='file';running=$running;readOnly=$item.IsReadOnly;bytes=$item.Length;stamp="$($item.Length):$($item.LastWriteTimeUtc.Ticks):$($item.CreationTimeUtc.Ticks)"}
}
ConvertTo-Json -Compress -InputObject @($rows)`;
const SH_INFO=`for p do
 if [ -L "$p" ]; then echo link
 elif [ -d "$p" ]; then echo dir
 elif [ -f "$p" ]; then
   stat -c 'file %s %d:%i:%s:%y' -- "$p" 2>/dev/null || stat -f 'file %z %d:%i:%z:%m' "$p" || exit 1
 elif [ -e "$p" ]; then echo link
 else echo absent; fi
done`;

async function probe(paths,on,destination=false){
  if(!paths.length)return [];
  const winTarget=isWin(on,paths[0]);
  const result=[];
  for(let i=0;i<paths.length;){
    const chunk=[];
    let chars=0;
    while(i<paths.length && chars<5500 && chunk.length<120){
      const p=paths[i++];chars+=JSON.stringify(p).length+4;chunk.push(p);
    }
    const opts={on,timeout:30000};
    const r=winTarget?
      await exec("powershell.exe",["-NoProfile","-NonInteractive","-EncodedCommand",
        encodedCommand("& {"+PS_INFO+"\n} "+psQuote(JSON.stringify({paths:chunk,destination})))],opts):
      await exec("sh",["-c",SH_INFO,"files-stat",...chunk],opts);
    if(r.code!==0)throw Error(r.stderr||"저장 위치를 확인할 수 없습니다.");
    const rows=winTarget?JSON.parse(r.stdout):r.stdout.trim().split(/\r?\n/).map(line=>{
      const [,bytes,stamp]=line.match(/^file (\d+) (.+)$/)||[];
      return stamp?{kind:"file",bytes:Number(bytes),stamp}:{kind:line};
    });
    if(!Array.isArray(rows)||rows.length!==chunk.length)throw Error("대상 파일 목록이 바뀌었습니다. 다시 시도하세요.");
    result.push(...rows);
  }
  return result;
}

export function planConflicts(jobs,targets,fold){
  const planned=new Set(),conflicts=[];
  for(const [index,job] of jobs.entries()){
    const name=normalized(job.name,fold),found=targets[index],duplicate=planned.has(name);
    planned.add(name);
    job.policy="avoid";
    if(!duplicate&&found.kind==="absent")continue;
    const same=(job.kind!=="download"||!job.on)&&(job.kind!=="upload"||!job.on)
      &&normalized(job.source||job.path,fold)===normalized(joinPath(destination(job),job.name),fold);
    const canReplace=!found.readOnly&&!!found.stamp&&regular(found)&&job.isDirectory===false&&!same&&!duplicate;
    const reason=duplicate?"같은 이름이 이번 전송에 두 번 포함돼 있습니다.":same?"원본과 대상이 같은 파일입니다.":
      found.readOnly?"대상 파일이 읽기 전용입니다. 다른 이름으로 저장할 수 있습니다.":
      !canReplace?"폴더, 링크 또는 종류가 다른 항목은 덮어쓸 수 없습니다.":
      found.running?"대상 PC에서 실행 중 (PID "+found.running+"). 저장해도 재시작 전까지 이전 버전이 실행됩니다.":"덮어쓰면 기존 파일의 내용이 바뀝니다.";
    conflicts.push({index,name:job.name,canReplace,reason,existing:found.bytes,incoming:job.total});
    if(canReplace){job.expected=found.stamp;job.runningPid=found.running;}
  }
  return conflicts;
}

const text=(label,t)=>div().min_w(0).truncate().tooltip(label).text_size(11.5).text_color(t.muted).child(label);
const thumb=(name,color)=>svg("mods/"+mod+"/ui/"+name+".svg").size(15).flex_none().text_color(color);
const row=(h=25)=>h_flex().min_w(0).flex_none().h(h).gap(6).items_center();

export class Transfers extends Explorer {
  initTransfers(){
    this.batches=[];
    this.jobs=[];
    this.queueOpen=false;
  }

  conflictDialog(t){
    const prompt=props().collision;
    const pending=prompt.entries.filter(e=>!this.decisions[e.index]);
    const entry=pending[0];
    if(!entry)return div();
    const finish=(cancel=false)=>{
      setShared(mod+".request",{action:"conflict-choice",id:uid(),from:prompt.from,
        batchId:prompt.batchId,choices:this.decisions,cancel});
      closeOverlay(props().overlay);
    };
    const decide=(key,cx)=>{
      if(key==="replace"&&!entry.canReplace)return;
      for (const e of this.applyRemaining?pending:[entry]){
        if(key!=="replace"||e.canReplace)this.decisions[e.index]=key;
      }
      if(pending.every(e=>this.decisions[e.index]))finish();
      else cx.notify();
    };
    const button=(key,label,enable=true)=>this.navButton("clash-"+key,label,label,enable,
      (_e,cx)=>key==="cancel"?finish(true):decide(key,cx),t,key==="keep").h(33).px(11)
      .border_1().border_color(key==="keep"?t.accent:t.border).text_color(!enable?t.dim:key==="replace"?t.ansi1:t.foreground);
    const bytes=b=>Number.isFinite(b)?this.formatBytes(b):"—";
    return v_flex().id("files-conflict").size_full().p(18).gap(10).bg(t.popover).text_color(t.foreground)
      .track_focus(this.handle).on_key_down((e,cx)=>{
        if(e.key==="escape"){cx.stop_propagation();finish(true);}
      })
      .child(row(24).child(thumb("folder",t.accent)).child(div().flex_1().font_semibold().text_size(15).child("같은 이름의 항목이 있습니다"))
        .child(text((prompt.entries.length-pending.length+1)+" / "+prompt.entries.length,t)))
      .child(text(prompt.target,t))
      .child(v_flex().flex_none().p(12).gap(6).rounded(7).border_1().border_color(t.border).bg(t.surface)
        .child(div().text_size(14).font_semibold().truncate().tooltip(entry.name).child(entry.name))
        .child(row(19).child(text("기존 파일  "+bytes(entry.existing),t)).child(div().w(15)).child(text("새 파일  "+bytes(entry.incoming),t))))
      .child(div().text_size(12).text_color(t.muted).child(entry.reason))
      .child(row(24).id("conflict-all").cursor_pointer().when(pending.length===1,x=>x.opacity(.42))
        .on_click((_e,cx)=>{if(pending.length>1){this.applyRemaining=!this.applyRemaining;cx.notify();}})
        .child(div().size(16).border_1().rounded(4).border_color(this.applyRemaining?t.accent:t.dim)
          .when(!!this.applyRemaining,x=>x.child(thumb("check",t.accent))))
        .child(div().text_size(12).child("이번 전송의 남은 중복 항목에도 적용")))
      .child(div().flex_1())
      .child(row(36).child(button("cancel","묶음 취소")).child(div().flex_1()).child(button("skip","건너뛰기"))
        .child(button("replace","덮어쓰기",entry.canReplace)).child(button("keep","둘 다 유지")));
  }

  askConflict(group){
    if(!group?.conflicts?.length||!group.items.some(j=>j.state==="conflict"))return;
    openOverlay({mod,kind:"dialog",width:512,height:318,
      props:{collision:{from:this.me,batchId:group.id,target:group.target,entries:group.conflicts}}});
  }

  resolveConflict(req,cx){
    const group=this.batches.find(g=>g.id===req.batchId);
    if(!group?.conflicts?.length||!group.items.some(j=>j.state==="conflict"))return;
    if(req.cancel)group.items.forEach(j=>{j.state="cancelled"});
    else{
      const entries=group.conflicts;
      if(!entries.every(e=>["keep","skip"].includes(req.choices[e.index])||e.canReplace&&req.choices[e.index]==="replace"))return;
      group.items.forEach(j=>{j.state="queued"});
      for(const e of entries){
        const j=group.items[e.index];j.policy=req.choices[e.index];
        if(j.policy==="skip")j.state="skipped";
      }
    }
    group.conflicts=null;
    this.changed(group,cx);this.poll(cx);
  }

  enqueueBatch(specs,cx){
    if(!specs.length||checking())return;
    const first=specs[0],id=uid();
    const group={id,kind:first.kind,at:Date.now(),target:machine(receiver(first))+"  ·  "+destination(first),
      expanded:true,items:[],page:0};
    group.items=specs.map(spec=>({...spec,state:"checking",batchId:id,status:jobPath()}));
    const old=this.batches.filter(b=>b.items.every(done)).slice(0,19);
    for(const b of this.batches)if(b.items.every(done))b.expanded=false;
    this.batches=[group,...this.batches.filter(b=>!b.items.every(done)||old.includes(b))];
    this.jobs=[...this.jobs.filter(j=>this.batches.some(b=>b.id===j.batchId)),...group.items];
    this.queueOpen=true;cx.notify();
    cx.spawn(async cx=>{
      try{
        const on=receiver(first),folder=destination(first);
        const [targets,sources]=await Promise.all([
          probe(specs.map(j=>joinPath(folder,j.name)),on,true),
          first.kind==="upload"?probe(specs.map(j=>j.source),null):null
        ]);
        if(!group.items.some(j=>j.state==="checking"))return;
        if(sources)group.items.forEach((j,i)=>{
          j.total=sources[i].bytes;
          j.isDirectory=regular(sources[i])?false:sources[i].kind==="dir"?true:null;
        });
        const conflicts=planConflicts(group.items,targets,isWin(on,folder)||(!on&&apple()));
        if(conflicts.length){
          group.conflicts=conflicts;
          for(const job of group.items)job.state="conflict";
          this.askConflict(group);
        }else for(const j of group.items)j.state="queued";
      }catch(e){
        for(const job of group.items)if(job.state==="checking"){job.state="failed";job.error=transferMessage(e);}
      }
      this.changed(group,cx);this.poll(cx);
    });
  }

  changed(group,cx){
    if(!group)return;
    if(group.items.every(done)&&!group.finished){
      group.finished=Date.now();
      const out=group.items.filter(j=>j.state==="done"),failed=group.items.filter(j=>j.state==="failed");
      const skipped=group.items.filter(j=>j.state==="skipped").length,cancelled=group.items.filter(j=>j.state==="cancelled").length;
      const summary=[out.length+"개 완료",skipped&&skipped+"개 건너뜀",cancelled&&cancelled+"개 취소",failed.length&&failed.length+"개 실패"].filter(Boolean).join(" · ");
      notify({title:kindLabel[group.kind]+"  "+summary,body:failed[0]?.error||group.target,
        level:failed.length?"error":cancelled||skipped?"info":"success",timeout:4500});
      if(out.length){
        this.refresh(cx);
        if(this.split&&this.local.root)this.loadLocal(this.local.root,cx);
      }
    }
    cx.notify();
  }
  retryJob(job,cx){
    if(!["failed","cancelled","skipped"].includes(job.state))return;
    const {kind,on,source,path,name,dir,destination,isDirectory,total,clipboardId}=job;
    this.enqueueBatch([{kind,on,source,path,name,dir,destination,isDirectory,total,clipboardId}],cx);
  }
  cancelJob(j,cx){
    if(done(j))return;
    const g=this.batches.find(b=>b.id===j.batchId);
    if(j.state==="conflict"||j.state==="checking"){
      g.conflicts=null;
      g.items.forEach(item=>{item.state="cancelled"});
    }else if(j.state==="queued")j.state="cancelled";
    else if(j.state==="running"&&j.windows){
      j.state="cancelling";
      cx.spawn(async cx=>{
        try{await win("cancel",{status:j.status});}
        catch(e){if(j.state==="cancelling")j.state="running";notify({title:"전송 취소 실패",body:transferMessage(e),level:"error"});}
        cx.notify();
      });
    }
    this.changed(g,cx);
  }

  poll(cx){
    if(this.polling||!this.jobs?.some(j=>j.state==="queued"||live(j)))return;
    this.polling=true;
    cx.spawn(async cx=>{
      try{
        const active=this.jobs.find(live);
        if(active){
          try{await this.pollJob(active);active.statusFailures=0;}
          catch(error){
            if(++active.statusFailures>=3){
              active.error="전송 상태 확인 실패 · "+transferMessage(error);
              active.state="failed";
            }
          }
          if(!done(active)){cx.notify();return;}
          this.changed(this.batches.find(g=>g.id===active.batchId),cx);
        }
        const job=this.jobs.find(j=>j.state==="queued");
        if(!job)return;
        job.state="starting";job.started=Date.now();job.statusFailures=0;cx.notify();
        try{
          if(job.kind==="copy"||job.kind==="move"){
            await this.transferEntry(job);job.state="done";
          }else{
            await this.startJob(job);job.state="running";
          }
        }catch(e){job.state="failed";job.error=transferMessage(e);}
        this.changed(this.batches.find(g=>g.id===job.batchId),cx);
      }finally{this.polling=false;cx.notify();}
    });
  }

  batchPanel(t,g){
    const jobs=g.items,finished=jobs.filter(done).length,success=jobs.filter(j=>j.state==="done").length;
    const current=jobs.find(live),failed=jobs.filter(j=>j.state==="failed").length;
    const skipped=jobs.filter(j=>j.state==="skipped").length,cancelled=jobs.filter(j=>j.state==="cancelled").length;
    const waiting=jobs[0].state==="conflict",final=finished===jobs.length;
    const total=jobs.every(j=>Number.isFinite(j.total))?jobs.reduce((v,j)=>v+j.total,0):0;
    const transferred=jobs.reduce((v,j)=>v+(j.state==="done"?j.total||0:Math.min(j.total??Infinity,j.bytes||0)),0);
    const ratio=current?.total?Math.min(.99,(current.bytes||0)/current.total):0;
    const percent=final?100:Math.min(99,Math.floor(100*(finished+ratio)/jobs.length));
    const title=kindLabel[g.kind]+"  "+jobs.length+"개";
    const color=failed?t.ansi1:waiting?t.ansi3:final&&!cancelled&&!skipped?t.ansi2:t.accent;
    const detail=[success+"개 완료",failed&&failed+"개 실패",skipped&&skipped+"개 건너뜀",cancelled&&cancelled+"개 취소"].filter(Boolean).join(" · ");
    const heading=final?detail:waiting?"이름 중복 "+g.conflicts.length+"건":jobs[0].state==="checking"?"대상 확인 중":finished+" / "+jobs.length+" 처리  ·  "+percent+"%";
    const tag=g.id, icon=svg("mods/"+mod+"/chevron-"+(g.expanded?"down":"right")+".svg").size(13).flex_none().text_color(t.muted);
    const size=total||transferred?(this.formatBytes(transferred)+(final||!total?"":" / "+this.formatBytes(total))):"";
    const box=v_flex().flex_none().min_w(0).p(8).gap(4).rounded(7).border_1().border_color(t.border).bg(t.background);
    box.child(row(25)
      .child(row(25).flex_1().min_w(0).cursor_pointer().id("fold-"+tag)
        .on_click((_e,cx)=>{g.expanded=!g.expanded;cx.notify()})
        .child(icon).child(div().flex_none().font_semibold().text_size(12).child(title))
        .child(text(heading,t).flex_1().text_color(color)))
      .when(waiting,r=>r.child(this.navButton("resolve-"+tag,"선택","중복 처리 선택",true,()=>this.askConflict(g),t,true)))
      .when(!final&&jobs.some(j=>!live(j)&&!done(j)||j.windows&&j.state==="running"),r=>r.child(
        this.navButton("stop-"+tag,"취소","대기 항목과 취소 가능한 전송 중단",true,(_e,cx)=>{
          for(const j of jobs)if(!done(j))this.cancelJob(j,cx);
        },t))));
    box.child(row(18).child(text(g.target,t).flex_1()).when(!!size,r=>r.child(text(size,t).flex_none())).child(text(clock(g.at),t).flex_none()));
    if(!final){
      box.child(div().h(4).rounded(2).bg(t.border).child(div().h_full().rounded(2).bg(color).w(percent+"%")));
      if(current&&!g.expanded)box.child(text(current.name,t));
    }
    if(!g.expanded)return box;
    const pages=Math.ceil(jobs.length/40);
    if(pages>1)box.child(row().child(this.navButton("earlier-"+tag,"‹","이전 40개",g.page>0,(_e,cx)=>{g.page--;cx.notify()},t))
      .child(text((g.page+1)+" / "+pages,t))
      .child(this.navButton("later-"+tag,"›","다음 40개",g.page+1<pages,(_e,cx)=>{g.page++;cx.notify()},t)));
    for(const j of jobs.slice(40*g.page,40*(g.page+1))){
      const saved=j.saved?browserPath(j.saved).split("/").pop():null;
      const label=saved&&saved!==j.name?j.name+" → "+saved:j.name;
      let status=labels[j.state];
      if(j.state==="running"&&j.total>0&&Number.isFinite(j.bytes))status=Math.min(99,Math.floor(100*j.bytes/j.total))+"%";
      else if(j.state==="running"&&Number.isFinite(j.bytes))status=this.formatBytes(j.bytes);
      if(j.state==="running"&&j.total>j.bytes&&j.bytes>0&&Date.now()-j.started>1500){
        const seconds=Math.ceil((j.total-j.bytes)*(Date.now()-j.started)/j.bytes/1000);
        status+=" · "+(seconds<60?seconds+"초":Math.ceil(seconds/60)+"분")+" 남음";
      }
      box.child(row(26)
        .child(text(label,t).tooltip(j.saved||label).text_color(t.foreground).flex_1())
        .when(Number.isFinite(j.total),r=>r.child(text(this.formatBytes(j.total),t).flex_none()))
        .child(text(status,t).flex_none().text_color(j.state==="failed"?t.ansi1:j.state==="done"?t.ansi2:live(j)?t.accent:t.muted))
        .when(j.state==="queued"||j.state==="running"&&j.windows,r=>r.child(this.navButton("cancel-"+j.status,"×","이 파일만 취소",true,(_e,cx)=>this.cancelJob(j,cx),t)))
        .when(["failed","skipped","cancelled"].includes(j.state),r=>r.child(this.navButton("retry-"+j.status,"재시도","대상을 다시 확인하고 재시도",true,(_e,cx)=>this.retryJob(j,cx),t))));
      if(j.error)box.child(text(j.error,t).text_color(t.ansi1));
      else if(j.runningPid&&j.policy==="replace"&&j.state==="done")
        box.child(text("대상 앱을 다시 시작하면 새 파일이 적용됩니다.",t).text_color(t.ansi3));
    }
    return box;
  }
  queuePanel(t){
    if(!this.queueOpen)return div().h(0).flex_none();
    const h=this.size?.height??700;
    const usable=Math.max(102,Math.min(Math.floor(h*.4),420));
    const height=Math.min(usable,Math.max(105,46+this.batches.reduce((n,g)=>n+86+(g.expanded?Math.min(40,g.items.length)*31:0),0)));
    return v_flex().h(height).min_h(0).flex_none().border_t(1).border_color(t.border).bg(t.surface)
      .child(row(32).px(10).child(div().flex_1().font_semibold().text_size(12).child("전송 기록"))
        .child(this.navButton("files-clear-completed","완료 기록 지우기","종료된 묶음만 지웁니다",this.batches.some(g=>g.items.every(done)),(_e,cx)=>{
          this.batches=this.batches.filter(g=>!g.items.every(done));const ids=new Set(this.batches.map(g=>g.id));
          this.jobs=this.jobs.filter(j=>ids.has(j.batchId));cx.notify();
        },t))
        .child(this.navButton("files-hide-queue","닫기","전송은 계속됩니다",true,(_e,cx)=>{this.queueOpen=false;cx.notify()},t)))
      .child(v_flex().id("transfers-"+this.me).flex_1().min_h(0).px(7).pb(6).gap(6).overflow_y_scrollbar()
        .when(!this.batches.length,v=>v.child(text("아직 전송한 파일이 없습니다.",t).p(10)))
        .children(this.batches.map(g=>this.batchPanel(t,g))));
  }
}
