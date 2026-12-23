// Archive commands always operate on the same machine as the displayed folder.
import {appHome,readTextFile,window} from "herdr";
import {exec} from "./ssh.js";
import {encodedCommand,isWindowsPath,psQuote} from "./windows.js";

export const isZip = name => /\.zip$/i.test(name);
const script = {};
async function source(file) {
  if (!script[file]) script[file] = await readTextFile(appHome()+"/mods/files-transfer-windows/"+file);
  if (!script[file]) throw Error("압축 모듈이 누락되었습니다. Files 설치 폴더를 확인하세요.");
  return script[file];
}

export async function archive(request, on) {
  const win = on ? isWindowsPath(request.root) : window().platform === "windows";
  const args = JSON.stringify(request);
  const options = {on, timeout: request.op === "list" ? 30000 : 600000};
  let r;
  if (win) {
    const cmd = "& { "+await source("archive.ps1")+"\n} "+psQuote(args);
    const payload = encodedCommand(cmd);
    if (payload.length > 31500) throw Error("선택한 파일명이 너무 깁니다. 폴더 단위로 압축해 주세요.");
    r = await exec("powershell.exe",["-NoProfile","-NonInteractive","-EncodedCommand",payload],options);
  } else {
    const py = await source("archive.py");
    if (args.length > 22000) throw Error("선택한 파일명이 너무 깁니다. 폴더 단위로 압축해 주세요.");
    r = await exec("python3",["-I","-X","utf8","-c",py,args],options).catch(error=>{
      if(/(not installed|not found|cannot start|no such file|os error 2)/i.test(String(error)))
        throw Error("ZIP을 사용하려면 해당 장비에 Python 3.8 이상이 필요합니다.");
      throw error;
    });
    if (r.code === 127 || /python3.*not found|no such file or directory.*python3/i.test(r.stderr))
      throw Error("ZIP을 사용하려면 해당 장비에 Python 3.8 이상이 필요합니다.");
  }
  let data;
  try { data=JSON.parse(r.stdout.trim()); } catch {}
  if (r.code!==0 || !data || data.error) {
    const reason = (data?.error || r.stderr || r.stdout || "ZIP 처리 실패")
      .replace(/<[^>]*>|_x000D__x000A_|#< CLIXML/g," ").trim().slice(0,360);
    throw Error(reason);
  }
  return data;
}
