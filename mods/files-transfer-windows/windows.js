// Windows port additions, 2026-11-17. Apache-2.0; see LICENSE and NOTICE.
import { exec, appHome, readTextFile } from "herdr";

export const normalize = path => String(path ?? "").replace(/\\/g, "/");
export const psQuote = value => "'" + String(value).replace(/'/g, "''") + "'";
export const isWindowsPath = path => /^(?:[A-Za-z]:[\\/]|\\\\|\/\/)/.test(String(path));
// PowerShell -EncodedCommand uses UTF-16LE, including surrogate pairs.
export function encodedCommand(text) {
  const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const bytes=[];
  for(let i=0;i<text.length;i++){const c=text.charCodeAt(i);bytes.push(c&255,c>>>8);}
  let out="";
  for(let i=0;i<bytes.length;i+=3){const a=bytes[i],b=bytes[i+1],c=bytes[i+2];out+=alphabet[a>>>2]+alphabet[((a&3)<<4)|((b??0)>>>4)]+(b===undefined?"=":alphabet[((b&15)<<2)|((c??0)>>>6)])+(c===undefined?"=":alphabet[c&63]);}
  return out;
}
// PowerShell can mix progress CLIXML and an exception in the same stream.
// Keep the useful error even when it is followed by the progress document.
export function windowsMessage(error) {
  const raw=String(error?.message??error);
  const clean=raw.replace(/#< CLIXML/gi,"").replace(/<Objs\b[^>]*>[\s\S]*?<\/Objs>/gi,xml=>
    [...xml.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map(m=>m[1]).join(" "))
    .replace(/_x000D_|_x000A_/gi," ").trim();
  const failure=clean.match(/ND_REPLACE_(\d+)/);
  if(!failure)return clean||"Windows 작업에 실패했습니다.";
  const code=Number(failure[1]);
  if(code===5)return "파일 교체 거부(5) · 대상 프로그램을 종료한 뒤 다시 시도하세요. 계속 실패하면 수정 권한을 확인하세요.";
  if([32,33,1224].includes(code))return "파일 사용 중("+code+") · 파일을 사용하는 프로그램을 닫고 다시 시도하세요.";
  if(code===19)return "읽기 전용 파일입니다. 속성을 확인하거나 ‘둘 다 유지’를 선택하세요.";
  return "파일 교체 실패("+code+") · "+clean.slice(failure.index+failure[0].length).trim();
}
export async function winResult(action, data={}, on=null, timeout=30000) {
  const script=normalize(appHome())+"/mods/files-transfer-windows/windows.ps1";
  const payload=JSON.stringify(on?{...data,action}:{...data,action,appHome:normalize(appHome()),script});
  // Remote hosts run the same small helper in memory; no server-side installation.
  const command=on?`& { ${await readTextFile(script.replace("windows.ps1","windows-remote.ps1"))} } ${psQuote(payload)}`:
    `& ([scriptblock]::Create([IO.File]::ReadAllText(${psQuote(script)}))) ${psQuote(payload)}`;
  const r=await exec("powershell.exe",["-NoProfile","-NonInteractive","-STA","-OutputFormat","Text","-EncodedCommand",encodedCommand(command)],{on,timeout});
  return r.code===0?r:{...r,stderr:windowsMessage(r.stderr||r.stdout||"Windows 작업 실패 ("+r.code+")")};
}
export async function win(action,data={},on=null,timeout=30000) {
  const r=await winResult(action,data,on,timeout);
  if(r.code!==0)throw new Error((r.stderr||r.stdout||`Windows operation failed (${r.code})`).trim());
  return JSON.parse(r.stdout.trim()||"null");
}
export const jobPath = () => `${normalize(appHome())}/data/files-transfer-windows/win-${Date.now()}-${Math.random().toString(36).slice(2,9)}`;
