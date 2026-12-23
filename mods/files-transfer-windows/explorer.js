// Files workspace for Herdr. Uses only the native GPUI interfaces.
import {View,div,svg} from "gpui-kit";
import {v_flex,h_flex,Input,ScrollHandle} from "gpui-base";
import {checking,closeOverlay,home,layout,notify,openOverlay,pickFiles,pickFolder,props,
  run,setShared,shared,spaces,theme,window} from "herdr";
import {browserPath,joinPath,parentPath,trail,kind,modifiedLabel,recordPath,selectRows} from "./browser.js";
import {win,normalize,isWindowsPath} from "./windows.js";
import {exec,machineLabel,directSsh} from "./ssh.js";
import {archive,isZip} from "./archive.js";

const DIR="mods/files-transfer-windows";
const MOD="files-transfer-windows";
const REQUEST=MOD+".request";
const PAGE_SIZE=160;
const PREFS=MOD+".preferences";
const PINS=MOD+".favorites";
const winHost=()=>window()?.platform==="windows";
export const apple=()=>/mac|darwin/i.test(window()?.platform||"");
const hostName=on=>machineLabel(on)||"이 PC";
const errorText=e=>String(e?.message??e).replace(/^Error: /,"").slice(0,380);
const fail=(title,e)=>notify({title,body:errorText(e),level:"error",timeout:6500});
const prefDefaults={hidden:true,oneClick:false,mode:"list",askDestination:true};
const read=(key,fallback)=>{
  try {return shared(key)??JSON.parse(localStorage.getItem(key)||"null")??fallback;}
  catch {return fallback;}
};
function save(key,value){
  localStorage.setItem(key,JSON.stringify(value));
  setShared(key,value);
}
const art=(name,tint,size=15)=>svg(DIR+"/"+(name.includes(".")?name:"ui/"+name+".svg")).size(size).flex_none().text_color(tint);
const gap=()=>div().w(1).h(15).mx(3).flex_none().bg(theme().border);
const bar=(h=34)=>h_flex().flex_none().min_w(0).items_center().h(h).gap(3);
const caption=(s,t)=>div().truncate().text_size(11).text_color(t.muted).tooltip(s).child(s);
const txt=(s,t)=>div().truncate().text_size(12).text_color(t.foreground).tooltip(s).child(s);
const baseButton=(id,t,enabled=true,active=false)=>h_flex().id("files-"+id).flex_none().h(27).px(6).gap(5)
  .rounded(5).items_center().justify_center().text_size(12)
  .text_color(!enabled?t.dim:active?t.accent:t.foreground)
  .when(active,x=>x.bg(t.selected))
  .when(enabled,x=>x.cursor_pointer().hover(s=>s.bg(t.hover)));
function btn(id,glyph,label,tip,fn,enabled=true,active=false) {
  const t=theme();
  return baseButton(id,t,enabled,active).tooltip(tip)
    .when(!!glyph,x=>x.child(art(glyph,!enabled?t.dim:active?t.accent:t.foreground)))
    .when(!!label,x=>x.child(label))
    .on_click((e,cx)=>{if(enabled)fn(e,cx);});
}
function send(from,action,params={}){
  setShared(REQUEST,{id:String(Date.now())+Math.random(),from,action,...params});
  closeOverlay(props().overlay);
}
const baseName=path=>trail(path).pop()?.name||path||"폴더";

export class Explorer extends View {
  initExplorer(cx) {
    this.expanded=!!props()?.explorer;
    this.forward=[];
    this.listScroll=ScrollHandle.new();
    this.page=0;this.localPage=0;
    this.start=props()?.explorer??null;
    if(this.start?.cwd){
      this.pinnedLocation={cwd:browserPath(this.start.cwd),on:this.start.on||null};
      this.followTerminalEnabled=false;
    }
    this.base=this.start;
    this.recent=[];
    this.archiveTasks=[];
    if (!checking()) this.readDefaults(cx);
  }

  get preferences(){return {...prefDefaults,...read(PREFS,{})};}
  get grid(){return this.preferences.mode==="grid";}
  pref(key,value,cx){
    save(PREFS,{...this.preferences,[key]:value});
    if(this.listScroll){this.page=0;this.listScroll.scroll_to_item(0);}
    cx.notify();
  }
  readDefaults(cx){
    this.defaultFolder=joinPath(normalize(home()),"Downloads");
    cx.spawn(async cx=>{
      try{
        if(winHost())this.defaultFolder=browserPath(await win("downloads"));
        else if(!apple()){
          const r=await exec("xdg-user-dir",["DOWNLOAD"]).catch(()=>null);
          if(r?.code===0&&r.stdout.trim().startsWith("/"))this.defaultFolder=browserPath(r.stdout.trim());
        }
      }catch{}
      cx.notify();
    });
  }

  pinned(){
    return read(PINS,[]).filter(p=>(p.on||null)===(this.on||null));
  }
  toggleFavorite(cx){
    if(!this.root)return;
    const pins=read(PINS,[]),next=pins.filter(p=>(p.on||null)!==(this.on||null)||p.cwd!==this.root);
    if(next.length===pins.length)next.unshift({on:this.on||null,cwd:this.root});
    save(PINS,next.slice(0,80));cx.notify();
  }
  recordLocation(cwd,on,cx){
    if(!cwd)return;
    if(this.locationHost!==(on||null)){
      this.history=[];this.forward=[];this.recent=[];this.base=null;
      this.locationHost=on||null;
      this.roots=[];
      const remote=on||null;
      if(!remote)this.roots.push({label:"홈",path:browserPath(home()),glyph:"home"});
      if(isWindowsPath(cwd)){
        cx.spawn(async cx=>{
          try{
            const drives=await win("drives",{},remote);
            if(this.locationHost!==remote)return;
            for(const drive of drives)this.roots.push({label:drive,path:drive,glyph:"drive"});
            cx.notify();
          }catch{}
        });
      }else{
        this.roots.push({label:"파일 시스템",path:"/",glyph:"drive"});
        if(remote)cx.spawn(async cx=>{
          const r=await exec("printenv",["HOME"],{on:remote}).catch(()=>null);
          if(this.locationHost===remote && r?.code===0 && r.stdout.startsWith("/")){
            this.roots.unshift({label:"홈",path:browserPath(r.stdout.trim()),glyph:"home"});cx.notify();
          }
        });
      }
    }
    this.base??={cwd,on:on||null};
    this.recent=[cwd,...this.recent.filter(p=>p!==cwd)].slice(0,10);
    this.editAddress=false;this.page=0;
    this.listScroll.scroll_to_item(0);
  }

  openWide(){
    if(!this.root)return;
    const name=baseName(this.root);
    const space=spaces().find(s=>s.active);
    if(!space)return;
    run("tab.new",{space:space.id, name:"Files · "+name,mod:MOD,
      props:{explorer:{cwd:this.root,on:this.on||null}}});
  }

  openNative(path,cx){
    if(!path)return;
    cx.spawn(async ()=>{
      try{
        if(winHost())await win("browse",{path});
        else {
          const r=await exec(apple()?"open":"xdg-open",[path]);
          if(r.code!==0)throw Error(r.stderr||"파일 관리자를 열 수 없습니다.");
        }
      }catch(e){fail("폴더 열기 실패",e);}
    });
  }
  editPath(cx){
    if(!this.root)return;
    this.editAddress=true;
    this.pathInput.set_value(this.root);
    this.pathInput.set_selected_range({start:0,end:this.root.length});
    cx.notify();cx.timer.after(40,()=>{if(this.editAddress)this.pathInput.focus()});
  }
  leavePath(cx){
    this.editAddress=false;this.pathInput.set_value(this.root||"");this.keys.focus();cx.notify();
  }
  goForward(cx){
    if(this.closePreview(cx))return;
    const p=this.forward.pop();
    if(!p)return;
    recordPath(this.history,this.root);
    this.navigate(p,cx,false);
  }

  async pickSource(dir,on,cx,folder=false){
    try{
      const picked=folder?[await pickFolder({prompt:"이 폴더 올리기"})]
        :await pickFiles({multiple:true,prompt:"파일 올리기"});
      const files=(picked||[]).filter(Boolean);
      if(files.length)this.upload(files,dir,on,cx);
    }catch(e){fail("업로드 준비 실패",e);}
  }
  pickUpload(cx,folder=false){
    const dir=this.root,on=this.on??null;
    if(!dir||this.error)return;
    cx.spawn(cx=>this.pickSource(dir,on,cx,folder));
  }
  zipAction(cx){
    const batch=this.fileBatch(this.focusedSide);
    if(batch.items.length===1&&!batch.items[0].dir&&isZip(batch.items[0].name)){
      this.runArchive("extract",batch,cx);
    }else if(batch.items.length)this.askZip(batch,cx);
  }
  askZip(batch,cx){
    const name=batch.items.length===1?batch.items[0].name.replace(/(\.[^.]+)$/,x=>batch.items[0].dir?x:""):"Archive";
    openOverlay({mod:MOD,kind:"dialog",width:455,height:220,
      props:{ask:{kind:"zip",folder:batch.rootPath,on:batch.on,from:this.me,batch,name:(name||"Archive")+".zip"}}});
  }
  runArchive(op,batch,cx,name){
    const task={op,batch,name};
    this.archiveTasks.push(task);
    if(this.archiveTasks.length===1)this.nextArchive(cx);
    cx.notify();
  }
  nextArchive(cx){
    const task=this.archiveTasks[0];
    if(!task)return;
    const {op,batch,name}=task,root=batch.rootPath,on=batch.on??null;
    cx.spawn(async cx=>{
      try{
        const response=await archive({op,root,names:batch.items.map(f=>f.name),name},on);
        const path=joinPath(root,response.name);
        this.lastArchive={path,root,on,name:response.name,op};
        notify({title:op==="create"?"ZIP 파일을 만들었습니다":"압축을 풀었습니다",body:hostName(on)+" · "+path,level:"success",timeout:4000});
        if((this.on??null)===on && this.root===root){
          this.refresh(cx);
          if(!this.file){this.reveal(path,op==="extract");this.cursor=response.name;}
        }
        if(!on&&this.split&&this.local.root===root)this.loadLocal(root,cx);
      }catch(e){fail(op==="create"?"압축 실패":"압축 풀기 실패",e)}
      finally{this.archiveTasks.shift();cx.notify();this.nextArchive(cx);}
    });
  }
  showZip(path,root,on,cx,current){
    const request={items:[{name:path}],rootPath:root,on};
    this.zipView={request};
    cx.spawn(async cx=>{
      try{
        const info=await archive({op:"list",root,names:[path]},on);
        if(current())this.zipView={request,info};
      }catch(e){if(current())this.zipView={request,error:errorText(e)}}
      cx.notify();
    });
  }
  zipContents(t){
    const {info,error,request}=this.zipView;
    const name=request.items[0].name;
    const body=v_flex().flex_1().min_h(0).min_w(0).px(10).py(10).gap(9);
    body.child(bar(32).gap(8).child(art("zip",t.accent,21)).child(div().flex_1().min_w(0).font_semibold().truncate().tooltip(name).child(name))
      .child(btn("extract-preview","extract","압축 풀기","현재 위치의 새 폴더에 풀기",(_e,cx)=>this.runArchive("extract",request,cx),!!info&&!this.archiveTasks.length,true)));
    if(!info)return body.child(div().text_size(12).text_color(error?t.ansi1:t.muted).child(error||"ZIP 내용 읽는 중…"));
    body.child(caption(info.count+"개 항목  ·  "+this.formatBytes(info.bytes)+"  ·  새 폴더에 풀기",t));
    const list=v_flex().id("zip-entries").flex_1().min_h(0).overflow_y_scrollbar();
    info.items.forEach(entry=>list.child(bar(27).gap(8).child(this.entryIcon(entry,16))
      .child(txt(entry.name,t).flex_1().min_w(0)).child(caption(entry.dir?"":this.formatBytes(entry.size),t))));
    if(info.count>info.items.length)list.child(caption("처음 200개만 표시합니다. 압축은 전체 항목을 풉니다.",t));
    return body.child(list);
  }

  places(){
    const defaults=[...(this.roots||[])];
    if(!this.on&&this.defaultFolder)defaults.splice(1,0,{label:"다운로드",path:this.defaultFolder,glyph:"download.svg"});
    if(this.base?.cwd)defaults.unshift({label:"시작 폴더",path:this.base.cwd,glyph:"folder"});
    return {defaults,pins:this.pinned().map(p=>({label:baseName(p.cwd),path:p.cwd,glyph:"pin"})),
      recent:this.recent.slice(1,7).map(path=>({label:baseName(path),path,glyph:"history"}))};
  }
  locations(t,overlay=false){
    const model=overlay?props().places:{...this.places(),cwd:this.root,on:this.on,back:this.history.at(-1),forward:this.forward.at(-1)};
    const move=(pt,cx)=>overlay?send(model.from,"navigate",{folder:pt,on:model.on}):this.navigate(pt,cx);
    const list=v_flex().id(overlay?"places-overlay":"places").flex_1().min_h(0).overflow_y_scrollbar().gap(2).p(8)
      .bg(overlay?t.popover:t.surface).text_color(t.foreground).when(overlay,x=>x.size_full());
    if(overlay)list.child(bar(32)
      .child(btn("history-back","back","뒤로","Alt + ←",()=>send(model.from,"back"),!!model.back))
      .child(btn("history-forward","forward","앞으로","Alt + →",()=>send(model.from,"forward"),!!model.forward))
      .child(div().flex_1()).child(btn("close-places","close","","닫기",()=>closeOverlay(props().overlay))));
    const group=(id,label,arr)=>{
      if(!arr?.length)return;
      list.child(div().flex_none().px(7).pt(9).pb(4).text_size(11).text_color(t.muted).font_semibold().child(label));
      arr.forEach(({path,label,glyph},index)=>{
        const selected=model.cwd===path;
        let row=bar(31).id("places-"+id+"-"+index).gap(9).rounded(6).px(8).cursor_pointer()
          .when(selected,x=>x.bg(t.selected)).hover(x=>x.bg(t.hover)).tooltip(path)
          .on_click((_e,cx)=>move(path,cx)).child(art(glyph,selected?t.accent:t.muted))
          .child(div().flex_1().min_w(0).text_size(12).truncate().child(label));
        if(!overlay)row=row.on_mouse_move((e,cx)=>this.hoverFileDrop("main",null,e,cx,path))
          .on_drop((e,cx)=>{cx.stop_propagation();this.dropAt(e.paths,path,this.on,cx)})
          .when(this.dragFile?.target?.path===path,x=>x.bg(t.selected));
        list.child(row);
      });
    };
    group("roots",hostName(model.on),model.defaults);
    group("pinned","즐겨찾기",model.pins);
    if(!model.pins.length)list.child(div().text_size(11).px(8).py(12).text_color(t.muted).child("경로 옆 ☆로 폴더를 고정하세요."));
    group("recent","최근 폴더",model.recent);
    return list;
  }
  showLocations(){
    openOverlay({mod:MOD,kind:"dialog",width:350,height:430,props:{places:{...this.places(),from:this.me,
      cwd:this.root,on:this.on,forward:this.forward.at(-1),back:this.history.at(-1)}}});
  }
  pathBar(t,w){
    const pieces=trail(this.root);
    const pinned=this.pinned().some(p=>p.cwd===this.root);
    const limit=w<340?1:w<485?2:w<670?3:6;
    const trailView=bar(30).flex_1().min_w(0).px(5).rounded(6).border_1().border_color(t.border).bg(t.canvas);
    if(pieces.length>limit)trailView.child(btn("crumb-more","more","","전체 위치 · 즐겨찾기",()=>this.showLocations()));
    pieces.slice(-limit).forEach(({name,path},i,all)=>{
      if(i)trailView.child(svg(DIR+"/chevron-right.svg").size(10).flex_none().text_color(t.dim));
      const last=i===all.length-1;
      let part=div().id("files-bc-"+i).min_w(0).h(24).px(3).flex().items_center().rounded(4)
        .when(last,x=>x.flex_1()).when(!last,x=>x.max_w(w<485?67:118)).tooltip(path)
        .cursor_pointer().hover(s=>s.bg(t.hover)).on_click((_e,cx)=>last?this.editPath(cx):this.navigate(path,cx))
        .child(div().min_w(0).truncate().text_size(12).text_color(last?t.foreground:t.muted).child(name));
      part=part.on_mouse_move((e,cx)=>this.hoverFileDrop("main",null,e,cx,path))
        .on_drop((e,cx)=>{cx.stop_propagation();this.dropAt(e.paths,path,this.on,cx)})
        .when(this.dragFile?.target?.path===path,x=>x.bg(t.selected));
      trailView.child(part);
    });
    const prev=this.history.at(-1), parent=parentPath(this.root);
    const showBack=w>540&&prev&&prev!==parent;
    const following=this.followTerminalEnabled!==false;
    return bar(41).px(8)
      .when(this.file!=null,x=>x.child(btn("close-preview","back",w>=420?"목록":"","미리보기 닫기 · Esc",(_e,cx)=>this.closePreview(cx))))
      .when(!this.file,x=>x
        .when(!!showBack,row=>row.child(btn("history-left","back","","이전 위치 · Alt + ←",(_e,cx)=>this.goBack(cx))))
        .when(!!this.forward.length&&w>410,row=>row.child(btn("history-right","forward","","다음 위치 · Alt + →",(_e,cx)=>this.goForward(cx))))
        .child(btn("up","up",w>=440?"상위":"","상위 폴더 · Alt + ↑",(_e,cx)=>this.goUp(cx),!!this.root&&parent!==this.root)
          .on_mouse_move((e,cx)=>{if(parent!==this.root)this.hoverFileDrop("main",null,e,cx,parent)})
          .on_drop((e,cx)=>{cx.stop_propagation();if(parent!==this.root)this.dropAt(e.paths,parent,this.on,cx)})))
      .child(this.editAddress?div().flex_1().min_w(0).child(this.inputBox(this.pathInput,t).h(30)):trailView)
      .when(this.editAddress,x=>x.child(btn("exit-edit","close","","경로 편집 취소",(_e,cx)=>this.leavePath(cx))))
      .when(!this.editAddress,x=>x.child(btn("star","star","",pinned?"즐겨찾기 해제":"즐겨찾기 추가",(_e,cx)=>this.toggleFavorite(cx),!!this.root,pinned)))
      .child(btn("history","history","","최근 위치 · 뒤로 / 앞으로",()=>this.showLocations()))
      .when(!this.expanded,x=>x.child(btn("follow","link",w>=356?"터미널 위치":"","터미널 위치 "+(following?"따라가는 중 · 클릭해 고정":"따라가기"),(_e,cx)=>this.toggleTerminalFollow(cx),true,following)));
  }

  header(t,w){
    const can=!!this.root&&!this.error, native=winHost()?"Windows 탐색기":apple()?"Finder":"파일 관리자";
    const name=hostName(this.on);
    return bar(41).gap(5).px(10).bg(t.chrome).border_b(1).border_color(t.border)
      .child(art("explore",t.accent,18))
      .when(w>=330,x=>x.child(div().text_size(13).font_semibold().child("Files")))
      .child(div().flex_1().min_w(0).text_size(11).text_color(this.on?t.accent:t.muted)
        .truncate().tooltip(name+" · "+(this.root||"")).child(name))
      .when(!this.expanded,x=>x.child(btn("full","expand",w>=300?"탐색기":"","넓은 탐색기 탭에서 열기",()=>this.openWide(),!!this.root,true)))
      .when(!this.on,x=>x.child(btn("native","folder",w>660?native:"",native+"에서 현재 폴더 열기",(_e,cx)=>this.openNative(this.root,cx),can)))
      .child(btn("term","terminal.svg","",directSsh(this.on)?"SSH 터미널을 사용하세요":"여기에 새 터미널 열기",()=>this.openTerminal(),can&&!directSsh(this.on)))
      .child(btn("refresh","refresh","","새로고침 · F5",(_e,cx)=>{this.refresh(cx);if(this.split)this.loadLocal(this.local.root,cx);cx.notify()},!this.loading))
      .child(btn("settings","options",w>=560?"설정":"","보기 및 다운로드 설정",(_e,cx)=>this.openDownloadSettings(cx)));
  }

  commands(t,w){
    const side=this.focusedSide||"main",batch=this.fileBatch(side),sel=batch.items;
    const single=sel.length===1&&sel[0],zip=single&&!single.dir&&isZip(single.name);
    const ready=!!this.root&&!this.error;
    const create=(_e,cx)=>this.startAsk("new-folder",this.root,this.on,"main",cx);
    return bar(38).px(8).border_b(1).border_color(t.border)
      .child(btn("new","folder-plus.svg",w>565?"새 폴더":"","새 폴더 만들기",create,ready))
      .child(btn("upload","upload",w>=670?"파일 올리기":w>=312?"올리기":"","내 컴퓨터에서 파일 선택 · ZIP 포함",(_e,cx)=>this.pickUpload(cx),ready,true))
      .when(!!sel.length,x=>x.child(btn("zip",zip?"extract":"zip",zip?(w>420?"압축 풀기":"풀기"):(w>470?"ZIP 압축":"압축"),
        zip?"새 폴더에 압축 풀기":"선택 항목을 ZIP으로 압축",(_e,cx)=>this.zipAction(cx),!!batch.rootPath)))
      .when(w>615,x=>x.child(gap())
        .child(btn("cut","cut","","잘라내기",(_e,cx)=>this.saveFileClipboard(batch,true,cx),!!sel.length))
        .child(btn("copy","copy.svg","","복사",(_e,cx)=>this.saveFileClipboard(batch,false,cx),!!sel.length))
        .child(btn("paste","paste.svg","","붙여넣기",(_e,cx)=>this.pasteKey(cx),ready))
        .child(btn("rename","pen.svg","","이름 바꾸기 · F2",(_e,cx)=>this.renameSelected(cx),!!single)))
      .when(w>800,x=>x.child(btn("more-upload","folder",w>925?"폴더 올리기":"","내 컴퓨터에서 폴더 올리기",(_e,cx)=>this.pickUpload(cx,true),ready)))
      .child(div().flex_1())
      .when(w>330||!!sel.length,x=>x.child(btn("download","download.svg",w>520?"내려받기":"",this.preferences.askDestination?"저장할 폴더 선택…":"지정한 폴더에 저장",(_e,cx)=>this.downloadSelected(cx),!!sel.length&&side!=="local")))
      .child(btn("split","split",w>=450?"분할":"","내 컴퓨터와 현재 위치 나란히 보기",(_e,cx)=>this.toggleSplit(cx),true,!!this.split))
      .child(btn("more","more","","파일 작업 더보기",(event,cx)=>this.openMenu(side,single||sel[0]||null,event,cx),!!batch.rootPath));
  }

  openDownloadSettings(cx){
    const scope=this.downloadScope(),p=this.downloadSettings();
    openOverlay({mod:MOD,kind:"dialog",width:538,height:scope.project?520:445,props:{downloadSettings:{from:this.me,scope,
      project:scope.project?p[this.downloadKey(scope,"project")]:null,machine:p[this.downloadKey(scope,"machine")],
      left:this.split?this.local.root:null, defaultFolder:this.defaultFolder||joinPath(normalize(home()),"Downloads")}}});
  }
  downloadFolderDialog(t){
    const data=props().downloadSettings,scope=data.scope,labels=hostName(scope.on);
    const path=this.preferences.askDestination?"내려받을 때마다 폴더 선택 창을 엽니다.":data.left||data.project||data.machine||data.defaultFolder;
    const choose=(type,reset)=>send(data.from,"download-settings",{type,reset,scope});
    const pathRow=(type,title,value,help)=>v_flex().flex_none().gap(5).p(10).rounded(8).border_1().border_color(t.border).bg(t.surface)
      .child(bar(18).child(div().flex_1().min_w(0).font_semibold().truncate().tooltip(title).child(title)))
      .child(bar(29).gap(6)
        .child(div().flex_1().min_w(0).truncate().text_size(12).tooltip(value||help).text_color(value?t.foreground:t.muted).child(value||help))
        .child(btn("folder-"+type,"folder","변경","내 컴퓨터에서 폴더 선택",()=>choose(type,false)))
        .child(btn("reset-"+type,"close","해제","이 설정만 해제",()=>choose(type,true),!!value)));
    const option=(id,title,key,values)=>bar(32).gap(5).child(div().flex_1().font_semibold().child(title))
      .children(values.map(([label,value],idx)=>btn(id+idx,"",label,label,(_e,cx)=>this.pref(key,value,cx),true,this.preferences[key]===value)));
    return v_flex().id("files-settings-view").size_full().min_h(0).p(17).gap(8).text_size(12.5).text_color(t.foreground).bg(t.popover)
      .child(bar(27).gap(7).child(art("options",t.accent,17)).child(div().flex_1().font_semibold().text_size(15).child("Files 설정"))
        .child(btn("settings-close","check","완료","닫기",()=>closeOverlay(props().overlay),true,true)))
      .child(v_flex().flex_none().p(9).gap(3).rounded(8).border_1().border_color(t.border).bg(t.surface)
        .child(option("view","보기 방식","mode",[["자세히","list"],["큰 아이콘","grid"]]))
        .child(option("double","폴더 열기","oneClick",[["한 번 클릭",true],["두 번 클릭",false]]))
        .child(option("hidden","숨긴 항목","hidden",[["숨김",false],["표시",true]])))
      .child(option("ask-location","내려받을 위치","askDestination",[["매번 선택",true],["지정 폴더",false]]))
      .child(bar(30).px(8).gap(8).rounded(5).bg(t.selected).child(art("download.svg",t.accent))
        .child(div().flex_1().min_w(0).truncate().tooltip(path).child(path)))
      .child(pathRow("machine","장비 기본값   /   "+labels,data.machine,data.defaultFolder))
      .when(!!scope.project,x=>x.child(pathRow("project","프로젝트   /   "+scope.project,data.project,"장비 기본값 사용")))
      .child(caption(data.left?"분할 보기의 ← 버튼은 항상 왼쪽 폴더로 복사합니다.":scope.project?"프로젝트 폴더가 장비 기본값보다 우선입니다.":"Git 프로젝트를 열면 프로젝트별 저장 폴더도 지정할 수 있습니다.",t))
      .child(caption("보기 설정은 즉시 반영됩니다. 저장 위치는 내 컴퓨터의 폴더입니다.",t));
  }

  startAsk(kind,folder,on,side,cx,entry=null){
    openOverlay({mod:MOD,kind:"dialog",width:455,height:220,props:{ask:{kind,folder,on,side,from:this.me,
      path:entry?joinPath(folder,entry.name):folder,name:entry?.name,dir:entry?.dir}}});
  }
  renameSelected(cx){
    const b=this.fileBatch(this.focusedSide);
    if(!this.file&&b.items.length===1)this.startAsk("rename",b.rootPath,b.on,this.focusedSide,cx,b.items[0]);
  }
  downloadSelected(cx){
    const b=this.fileBatch("main");
    if(b.items.length&&(!this.split||this.local.root||this.preferences.askDestination))this.queueDownloads(b.items,b.rootPath,b.on,cx,this.split&&!this.preferences.askDestination?this.local.root:null);
  }
  sortHead(t,showDate,showKind){
    const cell=(key,label,width)=>div().id("files-sort-"+key).h(25).flex().items_center().min_w(0).cursor_pointer()
      .when(!width,x=>x.flex_1()).when(!!width,x=>x.w(width).flex_none())
      .text_color(this.sortBy===key?t.accent:t.muted)
      .hover(s=>s.text_color(t.accent)).on_click((_e,cx)=>this.setSort(key,cx)).child(this.sortLabel(key,label));
    return bar(29).px(15).gap(9).bg(t.surface).border_t(1).border_b(1).border_color(t.border).text_size(11.5)
      .child(cell("name","이름"))
      .when(showKind,x=>x.child(cell("type","유형",105)))
      .when(showDate,x=>x.child(cell("mtime","수정한 날짜",showKind?140:108)))
      .child(cell("size","크기",65));
  }
  measureColumns(){
    const w=this.size?.width??376;
    const rail=this.expanded&&!this.split&&w>=720?194:0;
    const available=(w-rail)/(this.split?2:1);
    return {rail,available,cols:this.grid?Math.max(1,Math.floor((available-24)/112)):1};
  }
  makeEntry(t,entry,order,grid,showDate,showKind,columns){
    const path=entry.name;
    const target=entry.dir&&this.dragFile?.target?.side==="main"&&this.dragFile.target.path===joinPath(this.root,path);
    const selected=this.selection.has(path),mark=this.marks[joinPath(this.root,path)];
    const tip=[path,kind(entry),!entry.dir&&this.formatBytes(entry.size),modifiedLabel(entry.mtime)].filter(Boolean).join("  ·  ");
    const row=(grid?v_flex():h_flex()).id("file-"+path).min_w(0).h(grid?91:30).gap(grid?6:9).px(grid?4:8)
      .when(grid,x=>x.w((100/columns)+"%").justify_center()).when(!grid,x=>x.w_full())
      .flex_none().items_center().cursor_pointer().rounded(5).tooltip(tip)
      .when(!!selected||!!target,x=>x.bg(target?t.accent:t.selected))
      .hover(s=>s.bg(target?t.accent:selected?t.selected:t.hover))
      .on_mouse_down("left",(e,cx)=>this.beginFileDrag("main",entry,e,cx))
      .on_mouse_move((e,cx)=>this.hoverFileDrop("main",entry,e,cx))
      .on_click((e,cx)=>this.clickRow(entry,e,cx,order))
      .on_mouse_down("right",(e,cx)=>{
        cx.stop_propagation();this.focusedSide="main";this.keys.focus();
        if(!selected){this.selection=new Set([path]);this.anchor=path;this.select(path,entry.dir);}
        this.openMenu("main",entry,e,cx);cx.notify();
      })
      .on_drop((e,cx)=>{cx.stop_propagation();this.drop(e.paths,entry.dir?path:"",cx)})
      .child(this.entryIcon(entry,grid?39:17));
    if(grid)return row.child(div().w_full().truncate().text_center().text_size(11.5).child(path))
      .child(div().text_size(10).text_color(t.muted).truncate().child(entry.dir?"폴더":this.formatBytes(entry.size)));
    return row.child(div().min_w(0).flex_1().text_size(12.5).truncate().child(path))
      .when(!!mark,x=>x.child(div().text_size(10).text_color(t.muted).child(mark)))
      .when(showKind,x=>x.child(caption(kind(entry),t).w(105).flex_none()))
      .when(showDate,x=>x.child(caption(modifiedLabel(entry.mtime),t).w(showKind?140:108).flex_none()))
      .child(caption(entry.dir?"—":this.formatBytes(entry.size),t).w(65).flex_none().text_right());
  }
  directoryView(t){
    const entries=this.visibleEntries(),{available,cols}=this.measureColumns(),grid=this.grid;
    const kindColumn=available>=580,dates=available>=360;
    const names=entries.map(entry=>entry.name);
    const page=Math.min(this.page,this.pageFor(entries.length-1));
    const shown=entries.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE);
    const id="files-view-"+this.me;
    const body=v_flex().id(id).flex_1().min_h(0).min_w(0).px(6).overflow_y_scrollbar().track_scroll(this.listScroll)
      .on_mouse_down("left",(_e,cx)=>{this.focusedSide="main";this.clearSelection();this.keys.focus();cx.notify()})
      .on_mouse_down("right",(e,cx)=>{this.focusedSide="main";this.openMenu("main",null,e,cx)})
      .on_mouse_move((event,cx)=>this.hoverFileDrop("main",null,event,cx))
      .on_drop((e,cx)=>this.drop(e.paths,"",cx));
    if(entries.length&&!this.error){
      const row=entry=>this.makeEntry(t,entry,names,grid,dates,kindColumn,cols);
      for(let i=0;i<shown.length;i+=cols){
        body.child(grid?h_flex().w_full().h(91).flex_none().items_center().children(shown.slice(i,i+cols).map(row)):row(shown[i]));
      }
    }else{
      const label=this.error?"폴더를 열 수 없습니다":this.loading?"폴더를 읽는 중…":this.search?"검색 결과가 없습니다":this.root?"빈 폴더입니다":"터미널에서 폴더를 열어 주세요";
      body.child(v_flex().flex_1().items_center().justify_center().gap(10).px(15).text_color(t.muted)
        .child(art(this.search?"search":"folder",t.dim,32))
        .child(div().font_semibold().child(label))
        .when(!!this.error,x=>x.child(div().text_size(11).truncate().tooltip(this.error).child(this.error)))
        .when(!!this.root&&!this.error&&!this.search&&!this.loading,x=>x.child(btn("empty-upload","upload","파일 올리기","여기에 파일을 끌어 놓아도 됩니다.",(_e,cx)=>this.pickUpload(cx)))));
    }
    return v_flex().flex_1().min_h(0).min_w(0)
      .child(bar(39).px(9).gap(4)
        .child(h_flex().flex_1().min_w(0).items_center().h(28).rounded(6).px(7).border_1().border_color(t.border).bg(t.canvas)
          .child(art("search",t.muted,13)).child(Input.new(this.searchInput).flex_1().min_w(0).px(6).text_size(12))
          .when(!!this.search,x=>x.child(btn("clear-filter","close","","검색 지우기",(_e,cx)=>{this.searchInput.set_value("");this.search="";this.clearSelection();this.keys.focus();cx.notify()}))))
        .when(grid,x=>x.child(btn("grid-sort","",this.sortLabel(this.sortBy,({name:"이름",mtime:"날짜",size:"크기",type:"유형"})[this.sortBy]),"정렬 방식 선택",()=>openOverlay({mod:MOD,kind:"dialog",width:340,height:190,props:{sortPicker:{from:this.me,by:this.sortBy,dir:this.sortDirection}}}))))
        .child(btn("details","list","","자세히 보기",(_e,cx)=>this.pref("mode","list",cx),true,!grid))
        .child(btn("tiles","grid","","큰 아이콘 보기",(_e,cx)=>this.pref("mode","grid",cx),true,grid)))
      .when(!grid,x=>x.child(this.sortHead(t,dates,kindColumn)))
      .child(body)
      .when(entries.length>PAGE_SIZE,p=>p.child(this.pager(entries.length,page,false)));
  }
  pageFor(index){return Math.floor(Math.max(0,index)/PAGE_SIZE);}
  pageItems(items,page){return items.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE);}
  pager(length,page,local){
    const count=Math.ceil(length/PAGE_SIZE);
    const go=(idx,cx)=>{
      if(local)this.localPage=idx;
      else {this.page=idx;this.listScroll.scroll_to_item(0);}
      this.keys.focus();cx.notify();
    };
    const key=local?"local":"main";
    return bar(31).px(8).border_t(1).border_color(theme().border)
      .child(btn(key+"-previous","back","","이전 페이지",(_e,cx)=>go(page-1,cx),page>0))
      .child(div().flex_1().text_center().text_size(11).child((page*PAGE_SIZE+1)+" – "+Math.min((page+1)*PAGE_SIZE,length)+" / "+length))
      .child(btn(key+"-next","forward","","다음 페이지",(_e,cx)=>go(page+1,cx),page<count-1));
  }
  sortPicker(t){
    const q=props().sortPicker;
    return v_flex().size_full().bg(t.popover).p(12).gap(5).text_color(t.foreground)
      .child(caption("정렬 기준 · 다시 선택하면 순서가 바뀝니다.",t))
      .children([["name","이름"],["type","유형"],["mtime","수정한 날짜"],["size","크기"]].map(([key,title])=>
        btn("by-"+key,q.by===key?"check":"",title+(q.by===key?(q.dir===1?" ↑":" ↓"):""),title,()=>send(q.from,"sort",{key}),true,q.by===key)));
  }

  statusBar(t){
    const n=this.visibleEntries().length,chosen=this.fileBatch(this.focusedSide).items,total=chosen.reduce((v,f)=>v+(f.size||0),0);
    const job=this.archiveTasks[0],saved=this.lastArchive;
    const active=this.jobs.filter(j=>!["cancelled","done","failed","skipped"].includes(j.state)).length;
    const note=job?(job.op==="create"?"압축 중":"압축 푸는 중")+" · "+job.batch.items[0].name
      :this.dragFile?.active?(this.dragFile.target?.move===false?"복사할 위치를 선택하세요":"이동할 위치를 선택하세요")
      :this.file?this.file:chosen.length?chosen.length+"개 선택"+(total?"  ·  "+this.formatBytes(total):""):"항목 "+n+"개"+(this.limited?" · 5,000개까지 표시":"");
    return bar(32).px(9).border_t(1).border_color(t.border).bg(t.surface)
      .when(!!job||!!this.loading,x=>x.child(art("spinner.svg",t.accent,13).spin(900)))
      .child(caption(note,t).flex_1().min_w(0))
      .when(!job&&saved?.op==="extract"&&(this.on??null)===saved.on&&this.root===saved.root,
        x=>x.child(btn("extract-go","folder","결과 열기",saved.path,(_e,cx)=>{this.lastArchive=null;this.navigate(saved.path,cx)})))
      .when(!this.file&&chosen.length===1&&!chosen[0].dir&&!saved,x=>x.child(btn("quick","","Space","미리보기",(_e,cx)=>this.togglePreview(cx))))
      .child(btn("queue","history",active?"전송 "+active:"전송 기록","전송 기록 열기 / 닫기",(_e,cx)=>{this.queueOpen=!this.queueOpen;cx.notify()},true,this.queueOpen));
  }

  handleKeys(e,cx){
    const key=e.keystroke;
    if(this.editAddress&&key==="escape"){this.leavePath(cx);return true;}
    if(this.editorsFocused.size)return false;
    if(key==="backspace"&&this.focusedSide==="local"&&this.split&&!this.file){
      if(this.local.root)this.loadLocal(parentPath(this.local.root),cx);
    }else if(key==="alt-left"||key==="cmd-[")this.goBack(cx);
    else if(key==="alt-right"||key==="cmd-]")this.goForward(cx);
    else if(key==="backspace"||key==="alt-up"||key==="cmd-up")this.goUp(cx);
    else if(["cmd-l","ctrl-l"].includes(key))this.editPath(cx);
    else if(key==="f5"){this.refresh(cx);if(this.split&&this.local.root)this.loadLocal(this.local.root,cx)}
    else if(key==="f2")this.renameSelected(cx);
    else if(key==="escape"&&this.file)this.closePreview(cx);
    else if(key==="escape"&&this.focusedSide==="local"&&this.split){this.local.selection.clear();this.local.anchor=null;}
    else if(!this.file&&["cmd-a","ctrl-a"].includes(key)){
      if(this.focusedSide==="local"){const hidden=this.preferences.hidden;this.local.selection=new Set(this.local.entries.filter(v=>hidden||(!v.hidden&&!v.name.startsWith("."))).map(v=>v.name));}
      else this.selection=new Set(this.visibleEntries().map(v=>v.name));
    }else if(!this.file&&["up","down","left","right","home","end"].includes(e.key)&&!e.modifiers?.alt&&!e.modifiers?.control&&!e.modifiers?.platform&&this.focusedSide!=="local"){
      const names=this.visibleEntries().map(v=>v.name);
      if(!names.length)return true;
      const current=names.indexOf(this.cursor||this.anchor),cols=this.measureColumns().cols;
      const move=({left:-1,right:1,up:-cols,down:cols})[e.key];
      const i=e.key==="home"?0:e.key==="end"?names.length-1:Math.max(0,Math.min(names.length-1,current<0?0:current+move));
      const next=selectRows(this.selection,this.anchor,names[i],names,{range:!!e.modifiers?.shift});
      this.cursor=names[i];this.selection=next.selection;this.anchor=next.anchor;
      this.page=this.pageFor(i);
      this.listScroll.scroll_to_item(Math.floor(i%PAGE_SIZE/cols));
    }else return false;
    cx.notify();return true;
  }

  body(t,dark){
    const {rail}=this.measureColumns();
    return h_flex().flex_1().w_full().items_stretch().min_h(0).min_w(0)
      .when(!!rail,x=>x.child(v_flex().w(rail).flex_none().h_full().min_h(0).border_r(1).border_color(t.border).child(this.locations(t))))
      .when(!!this.split,x=>x.child(this.localPane(t,dark)))
      .child(this.browserPane(t,dark));
  }
}
