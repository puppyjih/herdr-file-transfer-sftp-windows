// Run with node tests/night_desk_recap_view.mjs. No Herdr files are modified.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Render the real views with a small stand-in for GPUI's builder and events.
function element() {
  const state = {name:null, nodes:[], events:{}};
  const el = new Proxy(state, {get(target, op) {
    if (op in target) return target[op];
    return (...args) => {
      if (op==="id") state.name=args[0];
      if (op==="child") state.nodes.push(args[0]);
      if (op==="children") state.nodes.push(...args[0]);
      if (op==="when" && args[0]) args[1](el);
      if (op.startsWith("on_")) state.events[op]=args.at(-1);
      return el;
    };
  }});
  return el;
}
function find(root, id) {
  if (root.name===id) return root;
  for (const node of root.nodes) {
    if (typeof node==="string") continue;
    const child=find(node,id);
    if (child) return child;
  }
}
const source=readFileSync(new URL("../mods/night-desk-projects/auto-recap.js",import.meta.url),"utf8")
  .replace(/^import [^;]+;/gm,"").replace(/^export /gm,"");
const store=new Map();
let overlay,pending,reply,request,testingResume=false;
const commands=[],notices=[];
const live=[{terminal:"t2",pane:"p2",title:"Test",cwd:"C:/work",app:"codex"},
  {terminal:"remote/t3",pane:"p3",app:"codex"}];
const cx={focus_handle:()=>({focus(){}}),stop_propagation(){},notify(){},spawn(fn){pending=fn(cx);}};
const {RecapOverview,RecapControls,RecapHistory}=vm.runInNewContext(source+"\n;({RecapOverview,RecapControls,RecapHistory})",{
  div:element,svg:element,h_flex:element,v_flex:element,checking:()=>!testingResume,
  appHome:()=>"/app",panes:()=>live,spaces:()=>[{id:"s1"},{id:"s2",machine:"remote"}],
  notify:value=>notices.push(value),run:(name,args)=>commands.push([name,structuredClone(args)]),
  exec:async (_,args)=>{
    assert.equal(args.at(-2),"recap-resume");
    request=JSON.parse(args.at(-1));
    return {code:0,stdout:JSON.stringify(reply)};
  },
  shared:key=>store.get(key),setShared:(key,value)=>store.set(key,structuredClone(value)),
  openOverlay:spec=>{overlay=structuredClone(spec);},closeOverlay:()=>{overlay=null;},
  props:()=>({overlay:"id"})
});
const target={scope:"project",key:"p",count:12,signature:"v1"};
const topics="abcdef".split("").map(id=>({id,name:"task "+id,lines:{},at:10,count:2}));
const panel=new RecapOverview(cx);
function draw(scope=target, items=topics) {
  panel.load(scope,{});
  panel.items=items;
  const body=element();
  panel.render({},body,scope,{});
  return body;
}
const cards=body=>body.nodes.filter(node=>node.name?.startsWith("topic-")).map(node=>node.name.slice(6)).join("");
function click(view,id,event="on_click") {
  const node=find(view,id);
  assert.ok(node?.events[event],id+" "+event);
  node.events[event]({},cx);
}
function menu(id) {
  click(draw(),"topic-"+id,"on_mouse_down");
  assert.equal(overlay.kind,"popup");
  assert.equal(overlay.props.recapView.id,id);
  assert.ok(!("lines" in overlay.props.recapView.items[0]));
  return new RecapControls(overlay.props.recapView,cx).render({});
}
assert.equal(cards(draw()),"abcd");
click(draw(),"topic-a");
assert.equal(overlay.props.archive.topic,"a");
click(menu("b"),"recap-action-2");
assert.equal(cards(draw()),"acde");
assert.equal(cards(draw({...target,key:"other"})),"abcd");
assert.equal(cards(draw({...target,scope:"space"})),"abcd");
assert.equal(cards(draw({...target,signature:"new"},[...topics].reverse())),"fedc");
click(menu("a"),"recap-action-0");
assert.equal(cards(draw()),"a");
click(draw(),"auto-pick");
assert.equal(overlay.kind,"dialog");
const chooser=new RecapControls(overlay.props.recapView,cx);
assert.ok(!find(chooser.render({}),"choose-b"));
for (const id of ["c","d","e","f"]) click(chooser.render({}),"choose-"+id);
click(chooser.render({}),"auto-apply");
assert.equal(cards(draw()),"acdef"); // More than four selected.
click(draw(),"auto-reset");
assert.equal(cards(draw()),"acde");
click(menu("d"),"recap-action-1");
const seeded=new RecapControls(overlay.props.recapView,cx);
click(seeded.render({}),"choose-f");
click(seeded.render({}),"auto-apply");
assert.equal(cards(draw()),"df");
assert.equal(cards(draw({...target,signature:"new"},[...topics].reverse())),"fd");
click(menu("d"),"recap-action-2");
assert.equal(cards(draw()),"f");
click(menu("f"),"recap-action-2");
assert.equal(cards(draw()),"ace");
for (const id of "ace") click(menu(id),"recap-action-2");
assert.equal(cards(draw()),"");
click(draw(),"auto-all");
assert.equal(overlay.props.archive.topic,undefined);
click(draw(),"auto-hidden");
for (const id of "abcdef") click(draw(),"auto-restore-"+id);
assert.equal(cards(draw()),"abcd");
assert.ok(!find(draw(),"auto-hidden"));
click(draw(),"auto-more");
assert.equal(cards(draw()),"abcdef");
const thread="abcd1234-1234-1234-1234-123456789abc";
const other="abcd1234-1234-1234-1234-123456789def";
topics[0].threads=[thread,other];
topics[0].latest={thread,turn:"last"};
testingResume=true;
reply={thread,address:"t2"};
const popup=menu("a");
click(popup,"recap-action-0");
click(popup,"recap-action-0");
await pending;
assert.deepEqual(commands.splice(0),[["pane.focus",{pane:"p2"}]]);
assert.equal(request.thread,thread);
assert.equal(request.turn,"last");
assert.equal(request.targets.length,1);
assert.equal(request.key,"p");
assert.equal(overlay,null);
reply={thread,space:"s1",folder:"C:/original folder"};
click(menu("a"),"recap-action-0");
await pending;
assert.deepEqual(commands.pop(),["tab.new",{space:"s1",folder:reply.folder,argv:["codex","--no-daemon","resume",thread]}]);
reply={thread:other,space:"s2",folder:"C:/other"};
const history=new RecapHistory(target,cx);
history.signature=JSON.stringify([]);
history.rows=[{title:"Other",thread:other,turn:"older",at:1,preview:"answer"}];
store.set("night-desk.recap.auto",{heads:[]});
click(history.render({}),"auto-resume-"+other+"-older");
await pending;
assert.equal(request.thread,other);
assert.equal(request.turn,"older");
assert.deepEqual(commands.pop(),["space.new",{machine:"",folder:reply.folder,argv:["codex","--no-daemon","resume",other]}]);
reply={error:"archived"};
click(menu("a"),"recap-action-0");
await pending;
assert.match(notices.pop().body,/보관/);
reply={thread,address:"t2"};
click(menu("a"),"recap-action-0");
live[0].title="Another thread";
await pending;
assert.match(notices.pop().body,/바뀌/);
assert.equal(commands.length,0);
console.log("Recap view passed: filters, history, focus vs resume, remote fallback, stale panes and double clicks.");
