// node --experimental-default-type=module tests/night_desk_office.mjs
import assert from "node:assert/strict";
import { deskStatus, officeReport, shiftAt } from "../mods/night-desk-activity/office.js";

for (const [h, label] of [[0,"Night"],[5,"Night"],[6,"Morning"],[9,"Morning"],[10,"Day"],
    [16,"Day"],[17,"Sunset"],[19,"Sunset"],[20,"Night"],[23,"Night"]]) {
  assert.equal(shiftAt(h),label);
}
const now = new Date(2026,11,31,23,59,55);
const seconds = +now/1000;
const midnight = +new Date(2026,11,31)/1000;
const result = (child, at, id) => ({ child, at, id });
const main = result("root", seconds-3, "new");
const groups = [
  { id:"before", address:"t1", root:"root", results:[result("root",midnight-1,"old")] },
  { id:"morning", address:"t1", root:"root", results:[result("root",midnight,"first")] },
  { id:"last", address:"t1", root:"root", results:[main, result("sub",seconds-1,"child")] },
  { id:"only-child", address:"t2", root:"other", results:[result("child",seconds-4,"other-child")] }
];
const snapshot = { groups, start:midnight };
const agents = [{address:"t1",status:"idle"},{address:"t2",status:"working"},{address:"t3",status:"blocked"}];
const first = officeReport(snapshot,{first:true},agents,now);
assert.equal(first.clock,"23:59");
assert.equal(first.finished,2);
assert.equal(first.unread,2);
assert.equal(first.working,1);
assert.equal(deskStatus(agents[0],{root:"root"},first),"filing");
assert.equal(deskStatus(agents[0],{root:"elsewhere"},first),"idle");
assert.equal(deskStatus(agents[0],{failed:true},first),"failed");
assert.equal(deskStatus(agents[1],{failed:true},first),"working");
assert.equal(deskStatus(agents[2],null,first),"blocked");
const after = officeReport(snapshot,{old:false},agents,new Date(2027,0,1,0,0,16));
assert.equal(after.finished,0);
assert.equal(after.unread,4);
assert.equal(deskStatus(agents[0],null,after),"idle");
assert.equal(deskStatus({...agents[0],status:"done"},null,after),"done");
assert.equal(officeReport(null,null,[],now).finished,null);
assert.equal(officeReport({...snapshot,error:true},null,agents,now).finished,null);
assert.equal(officeReport({groups:[...groups,groups[2]],start:0},{},agents,now).finished,2);
export const passed = true;
