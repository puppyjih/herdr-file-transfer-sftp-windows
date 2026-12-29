// Modified for Windows and remote Windows hosts, 2026-11-17. See NOTICE.
// Files Transfer: Herdr's Files panel with VS Code's Material Icon Theme icons and file transfer.
// A lazy file browser for the focused pane's folder, with bounded read-only previews, and a
// right-click menu that downloads, uploads (paste from Finder, or drop), copies paths, creates,
// renames, moves to the Trash (here) or deletes (remote),
// on this computer or on the remote machine the space runs on (over ssh).
//
// Based on File Icons by amster93 (https://github.com/amster93/herdr-file-icons, Apache-2.0),
// itself modified from Herdr's shipped `files` mod (https://github.com/herdrdev/herdr-app,
// Apache-2.0). Added here: the menu, transfers, create/rename/trash/delete, drop, previews,
// English/Russian text.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView, InputState, Input } from "gpui-base";
import { spaces, panes, focused, run, watchFolder, theme, settings, window, props, openOverlay, closeOverlay, shared, setShared, notify, hc, appHome, home, checking, pickFolder, layout } from "herdr";
import {apple} from "./explorer.js";
import {Transfers,transferMessage} from "./transfers.js";
import {isZip} from "./archive.js";
import ICONS from "./icons.js";
import {browserPath,parentPath,joinPath,folderAddress,sortedEntries,modifiedLabel,matchesName,selectRows,sameMachine,fileOperationAllowed,recordPath} from "./browser.js";
import {win, winResult, normalize, isWindowsPath} from "./windows.js";
import {directSsh, exec, machineLabel, promptPath, readTextFile, sshProcess} from "./ssh.js";
const windowsHost = () => window()?.platform === "windows";
const windowsTarget = (on, path) => on ? isWindowsPath(path) : windowsHost();

// Right-click menu on a file or folder: download it to ~/Downloads (scp from a remote
// machine, cp here), paste files copied in Finder into it (upload), copy its path, show it
// in Finder, delete it after a confirmation. Files dropped from Finder upload too. The menu
// and the confirmation are this mod opened as a popup / dialog (props().menu, .confirm);
// they hand the choice to the panel that opened them through shared "files.request", since
// an overlay's tasks end when it closes and a transfer can take long.
const REQUEST = "files-transfer-windows.request";
const FILE_CLIPBOARD = "files-transfer-windows.clipboard";
const PASTE_STATE = "files-transfer-windows.paste-ready";
const LANG_KEY = "files-transfer-windows.lang";
const MENU_ROW = 29;
// Our temporary folders, never listed in the tree.
const TEMP = /^\.herdr-(upload|download|zip)\./;
// One private staging directory per request, on the receiving machine.
const SEND = `st=$1 mode=$2 dest=$3; shift 3
mkdir -p "\${st%/*}" || exit 1
rm -f "$st"
nohup sh -c 'st=$1 mode=$2 dest=$3; shift 3
case "$mode" in
  receive) scp -r -o BatchMode=yes -o ConnectTimeout=15 -- "$@" "$dest";;
  scp) scp -r -p -o BatchMode=yes -o ConnectTimeout=15 -- "$@" "$dest";;
  *) cp -R -p "$@" "$dest";;
esac >"$st.log" 2>&1
echo $? >"$st"' send "$st" "$mode" "$dest" "$@" </dev/null >/dev/null 2>&1 &`;

// Runs on the target machine once an upload is in: moves each uploaded item from the
// temporary folder into place under a free name, prints the names it used, removes the folder.
const POSIX_REPLACE = `replace_one() {
  [ -f "$1" ] && [ ! -L "$1" ] && [ -f "$2" ] && [ ! -L "$2" ] && [ -n "$3" ] || return 1
  old=$(stat -c "%d:%i:%s:%y" -- "$2" 2>/dev/null || stat -f "%d:%i:%z:%m" "$2") || return 1
  [ "$old" = "$3" ] || { echo "Destination changed. Retry to confirm." >&2; return 1; }
  if mv --version >/dev/null 2>&1; then mv -fT -- "$1" "$2"; else mv -f "$1" "$2"; fi
}`;
const PLACE = `tmp=$1 dir=$2 policy=$3 expected=$4 receiving=$5
${POSIX_REPLACE}
case "$tmp" in "\${dir%/}"/.herdr-upload.*) ;; *) exit 1;; esac
[ -d "$tmp" ] && [ ! -L "$tmp" ] || exit 1
for p in "$tmp"/* "$tmp"/.[!.]* "$tmp"/..?*; do
  [ -e "$p" ] || [ -L "$p" ] || continue
  name=\${p##*/} base=\${p##*/} ext= i=0 dest="$dir/\${p##*/}"
  if [ "$receiving" = download ]; then
    find "$p" -depth ! -type l -exec touch -m {} + || exit 1
  fi
  if [ "$policy" = replace ]; then
    replace_one "$p" "$dest" "$expected" || exit 1
  elif [ -d "$p" ] && [ ! -L "$p" ]; then
    while ! mkdir "$dest" 2>/dev/null; do
      [ -e "$dest" ] || [ -L "$dest" ] || exit 1
      i=$((i+1)); dest="$dir/$name ($i)"
    done
    (cd "$p" && for f in * .[!.]* ..?*; do if [ -e "$f" ] || [ -L "$f" ]; then mv "./$f" "$dest/" || exit 1; fi; done) || exit 1
  else
    case "$name" in ?*.*) base=\${name%.*} ext=.\${name##*.};; esac
    while [ -e "$dest" ] || [ -L "$dest" ] || ! ln "$p" "$dest" 2>/dev/null; do
      [ -e "$dest" ] || [ -L "$dest" ] || exit 1
      i=$((i+1)); dest="$dir/$base ($i)$ext"
    done
  fi
  printf '%s\\n' "\${dest##*/}"
done
rm -rf "$tmp"`;

// Files copied in Finder (⌘C): their paths, from the general pasteboard.
const CLIPBOARD = `ObjC.import("AppKit");
const urls = $.NSPasteboard.generalPasteboard.readObjectsForClassesOptions($.NSArray.arrayWithObject($.NSURL),
  $.NSDictionary.dictionaryWithObjectForKey(true, "NSPasteboardURLReadingFileURLsOnlyKey"));
const out = [];
if (urls) for (let i = 0; i < urls.count; i++) out.push(urls.objectAtIndex(i).path.js);
JSON.stringify(out);`;

// The ssh target behind a Herdr machine name (hc machine ls: "dev@host" or an ssh-config alias).
async function sshTarget(machine) {
  if (directSsh(machine)) return machineLabel(machine);
  const r = await hc(["machine", "ls", "--json"]);
  const m = JSON.parse(r.stdout || "{}").machines?.find(x => x.name === machine);
  if (!m?.target) throw new Error(`No ssh address for machine ${machine}`);
  return m.target;
}

// Interface text: Russian when macOS is set to Russian, else English (see init).
const STRINGS = {
  en: {
    pasteHere: "Paste here", pasteInto: "Paste into this folder", pasteBeside: "Paste here",
    download: "Download to Downloads", downloadFolder: "Download folder to Downloads",
    copyPath: "Copy path", reveal: "Reveal in Finder", delete: "Delete…",
    pathCopied: "Path copied", nothingToPaste: "Nothing to paste",
    nothingToPasteBody: "Copy a file or folder in Finder (⌘C), then choose Paste.",
    tooDangerous: (p) => `Refusing to delete ${p}`, deleted: (n) => `Deleted ${n}`,
    downloadFailed: (n) => `Couldn't download ${n}`, uploadFailed: (n) => n ? `Couldn't upload ${n}` : "Couldn't upload",
    deleteFailed: (n) => `Couldn't delete ${n}`, failed: "Something went wrong", code: (c) => `exit code ${c}`,
    items: (n) => `${n} ${n === 1 ? "item" : "items"}`, downloaded: (n) => `Downloaded ${n}`, uploaded: (n) => `Uploaded ${n}`,
    askDelete: (dir, n) => `Delete ${dir ? "folder" : "file"} “${n}”?`,
    deleteDetail: (dir) => dir ? "The folder and everything in it will be deleted. This can't be undone." : "This can't be undone.",
    cancel: "Cancel", confirmDelete: "Delete",
    uploading: (n) => `Uploading ${n}…`, downloading: (n) => `Downloading ${n}…`, transferring: (n) => `Transferring ${n}…`,
    source: "Source", preview: "Preview", openInPreview: "Open in Preview", loadingImage: "Loading image…",
    imageTooBig: (n) => `Image is too large to preview (${n})`, imageFailed: "Couldn't show this image",
    newFile: "New file…", newFolder: "New folder…", rename: "Rename…", moveToTrash: "Move to Trash",
    newFileTitle: "New file", newFolderTitle: "New folder", renameTitle: (n) => `Rename “${n}”`,
    nameLabel: "Name", create: "Create", save: "Rename", in: (p) => `In ${p}`,
    badName: "Enter a name without “/”", exists: (n) => `“${n}” already exists`,
    created: (n) => `Created ${n}`, renamed: (a, b) => `Renamed ${a} → ${b}`, trashed: (n) => `Moved ${n} to the Trash`,
    createFailed: (n) => `Couldn't create ${n}`, renameFailed: (n) => `Couldn't rename ${n}`, trashFailed: (n) => `Couldn't move ${n} to the Trash`,
    remoteDelete: "This machine has no Trash: it will be deleted permanently.",
  },
  ru: {
    pasteHere: "Вставить сюда", pasteInto: "Вставить в эту папку", pasteBeside: "Вставить рядом",
    download: "Скачать в Загрузки", downloadFolder: "Скачать папку в Загрузки",
    copyPath: "Скопировать путь", reveal: "Показать в Finder", delete: "Удалить…",
    pathCopied: "Путь скопирован", nothingToPaste: "Нечего вставить",
    nothingToPasteBody: "Скопируйте файл или папку в Finder (⌘C), потом выберите «Вставить».",
    tooDangerous: (p) => `Слишком опасный путь: ${p}`, deleted: (n) => `Удалено: ${n}`,
    downloadFailed: (n) => `Не удалось скачать ${n}`, uploadFailed: (n) => n ? `Не удалось загрузить ${n}` : "Не удалось загрузить",
    deleteFailed: (n) => `Не удалось удалить ${n}`, failed: "Не получилось", code: (c) => `код ${c}`,
    items: (n) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? "объект" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "объекта" : "объектов"}`,
    downloaded: (n) => `Скачано: ${n}`, uploaded: (n) => `Загружено: ${n}`,
    askDelete: (dir, n) => `Удалить ${dir ? "папку" : "файл"} «${n}»?`,
    deleteDetail: (dir) => dir ? "Папка будет удалена со всем содержимым. Это нельзя отменить." : "Это нельзя отменить.",
    cancel: "Отмена", confirmDelete: "Удалить",
    uploading: (n) => `Загружается ${n}…`, downloading: (n) => `Скачивается ${n}…`, transferring: (n) => `Передаётся: ${n}…`,
    source: "Код", preview: "Просмотр", openInPreview: "Открыть в Просмотре", loadingImage: "Загружается изображение…",
    imageTooBig: (n) => `Изображение слишком большое для просмотра (${n})`, imageFailed: "Не удалось показать изображение",
    newFile: "Новый файл…", newFolder: "Новая папка…", rename: "Переименовать…", moveToTrash: "В Корзину",
    newFileTitle: "Новый файл", newFolderTitle: "Новая папка", renameTitle: (n) => `Переименовать «${n}»`,
    nameLabel: "Имя", create: "Создать", save: "Переименовать", in: (p) => `В папке ${p}`,
    badName: "Введите имя без «/»", exists: (n) => `«${n}» уже существует`,
    created: (n) => `Создано: ${n}`, renamed: (a, b) => `Переименовано: ${a} → ${b}`, trashed: (n) => `В Корзине: ${n}`,
    createFailed: (n) => `Не удалось создать ${n}`, renameFailed: (n) => `Не удалось переименовать ${n}`, trashFailed: (n) => `Не удалось переместить ${n} в Корзину`,
    remoteDelete: "На этой машине нет Корзины: удаление навсегда.",
  },
};
const T = () => {
 const t={...(STRINGS[shared(LANG_KEY)]??STRINGS.en),
   cancel:"취소",create:"만들기",save:"변경",newFileTitle:"새 파일",newFolderTitle:"새 폴더",renameTitle:()=>"이름 바꾸기",
   badName:"유효한 이름을 입력하세요.",pathCopied:"경로를 복사했습니다",confirmDelete:"삭제",remoteDelete:"원격 장비의 항목을 영구 삭제합니다.",
   askDelete:(dir,name)=>name+" 항목을 삭제할까요?",deleteDetail:dir=>dir?"하위 파일을 포함합니다. 되돌릴 수 없습니다.":"되돌릴 수 없습니다.",
   items:n=>n+"개 항목",uploaded:n=>n+" 올리기 완료",downloaded:n=>n+" 내려받기 완료",
   nothingToPaste:"붙여넣을 파일이 없습니다",nothingToPasteBody:"파일을 복사한 후 대상 폴더에 붙여넣으세요."};
 return {...t,openInPreview:"기본 앱에서 열기"};
};

// Previews: Markdown is drawn formatted (with a Source toggle); images are copied into the
// app folder first, because image() only reads from there, and the formats GPUI can't draw
// are turned into PNG with sips.
const MARKDOWN = /\.(md|markdown|mdx)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg|ico|tiff?|heic|heif|avif)$/i;
const CONVERT = /\.(ico|tiff?|heic|heif|avif)$/i;
const PREVIEW_DIR = "data/files-transfer-windows/preview";
const MAX_IMAGE = 50 * 1024 * 1024;
// Preview Plus (linziyanleo/herdr-mods), when the layout pairs it with this panel in a stack
// (this block's props.previewStack names the stack, its child "preview-plus" shows the file):
// Markdown, PNG/JPEG/WebP/SVG images and PDFs open there. It reads media only from this
// computer, so a remote image or PDF is copied here first. Everything else stays in this panel.
const PP_TARGET = "preview-plus.target";
const PP_MARKDOWN = /\.(md|markdown)$/i;
const PP_MEDIA = /\.(png|jpe?g|webp|svg|pdf)$/i;
function bytesText(n) {
  if(!Number.isFinite(n))return "—";
  if(n<1024)return n+" B";
  if(n<1048576)return (n/1024).toFixed(1)+" KB";
  if(n<1073741824)return (n/1048576).toFixed(1)+" MB";
  return (n/1073741824).toFixed(2)+" GB";
}

const parentOf = path => {const p=normalize(path),parent=p.slice(0,p.lastIndexOf("/"))||"/";return /^[A-Za-z]:$/.test(parent)?parent+"/":parent;};

// A menu row is [action, label, icon]; null draws a divider.
const MENU = target => {
  const many=target.items.length>1;
  const paste=[["paste",target.paste==null?"붙여넣기 확인 중…":target.unavailable&&!target.paste?"붙여넣기 · 클립보드 접근 불가":target.dir&&!target.root&&!many?"이 폴더에 붙여넣기":"여기에 붙여넣기","paste.svg",!target.paste]];
  const create = [["new-folder","새 폴더","folder-plus.svg"],["new-file","새 파일","file-plus.svg"]];
  const upload = [["upload","파일 올리기…","ui/upload.svg"],["upload-folder","폴더 올리기…","ui/folder.svg"]];
  const path = ["copy-path","경로 복사","copy.svg"];
  if(target.root)return [...paste,...create,null,...upload,null,path,...(target.on?[]:[["browse","시스템 파일 관리자에서 열기","finder.svg"]])];
  const folder=target.dir&&!many;
  const zip=!many&&!folder&&isZip(target.name);
  // Keep the common actions in the same order. Never act on just the row
  // under the pointer when the menu belongs to an entire selection.
  return [
    ["open",many?"열기 · 한 항목만":folder?"열기":"미리보기","ui/explore.svg",many],
    ["cut-files","잘라내기","ui/cut.svg"],["copy-files","복사","copy.svg"],
    ...paste,["move-to","다른 폴더로 이동…","ui/move.svg"],null,
    ["download",target.askDestination?"내려받기…":"내려받기","download.svg"],
    ...(!target.askDestination?[["download-as","저장할 폴더 선택…","ui/folder.svg"]]:[]),
    ...(zip?[["unzip","새 폴더에 압축 풀기","ui/extract.svg"]]:[]),
    ["zip","ZIP으로 압축…","ui/zip.svg"],null,
    path,...(target.on?[]:[["reveal",many?"상위 폴더에서 보기":"시스템 파일 관리자에서 보기","finder.svg"]]),
    ...(folder?[["upload","이 폴더에 올리기…","ui/upload.svg"],["new-folder","하위 폴더 만들기","folder-plus.svg"]]:[]),
    ["rename",many?"이름 바꾸기 · 한 항목만":"이름 바꾸기","pen.svg",many],null,
    target.on?["delete","영구 삭제…","trash.svg"]:["trash",many?"휴지통으로 이동…":"휴지통으로 이동","trash.svg"]
  ];
};
const menuPaths=target=>target.root?[target.path]:target.items.map(item=>joinPath(target.rootPath,item.name));
// A name typed for a new entry or a rename: one path component.
const validName = (n) => n !== "" && n !== "." && n !== ".." && !/[\/\\\u0000-\u001f]/.test(n);
// Run on the entry's machine. Each refuses to replace what is there (exit 17).
const MAKE_FILE = 'set -C; [ -e "$1" ] || [ -L "$1" ] && exit 17; : > "$1"';
const MAKE_FOLDER = '[ -e "$1" ] || [ -L "$1" ] && exit 17; mkdir -- "$1"';
const MOVE = '[ -e "$2" ] || [ -L "$2" ] && exit 17; mv -- "$1" "$2"';
const POSIX_FILE_OPERATION = `src=$1 dest=$2 operation=$3 policy=$4 expected=$5
${POSIX_REPLACE}
name=\${src##*/}
parent=$(cd -P "\${src%/*}/" && pwd -P) || exit 1
dir=$(cd -P "$dest" && pwd -P) || exit 1
from="\${parent%/}/$name"
if [ -d "$src" ] && [ ! -L "$src" ]; then
  case "$dir/" in "$from/"*) echo "Choose a destination outside the source folder" >&2; exit 1;; esac
fi
if [ "$operation" = move ]; then
  [ "$parent" != "$dir" ] || exit 0
  to="\${dir%/}/$name"
  if [ "$policy" = replace ]; then
    replace_one "$src" "$to" "$expected" || exit 1
    printf '%s\\n' "$name"
    exit 0
  fi
  base=$name ext= i=0
  if [ ! -d "$src" ]; then case "$name" in ?*.*) base=\${name%.*} ext=.\${name##*.};; esac; fi
  while [ -e "$to" ] || [ -L "$to" ]; do i=$((i+1)); to="$dir/$base ($i)$ext"; done
  if mv --version >/dev/null 2>&1; then mv -nT -- "$src" "$to" || exit 1
  else mv -n -- "$src" "$to" || exit 1; fi
  if [ -e "$src" ] || [ -L "$src" ]; then echo "File was not moved" >&2; exit 1; fi
  printf '%s\\n' "\${to##*/}"
  exit 0
fi
stage=$(mktemp -d "\${dir%/}/.herdr-upload.XXXXXX") || exit 1
trap 'rm -rf -- "$stage"' EXIT
cp -RPp -- "$src" "$stage/$name" || exit 1
set -- "$stage" "$dir" "$policy" "$expected" copy
${PLACE}`;
const menuHeight = list => list.reduce((h, it) => h + (it ? MENU_ROW : 9), 10);

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: normalize(pane?.cwd || f?.cwd || space?.folder), on };
}
const key = () => JSON.stringify(location());
const localTerminal = () => {
  const terminal = focused()?.terminal;
  return terminal && !terminal.includes("/") && !location().on ? terminal : null;
};
async function terminalInfo(args) {
  const result = await hc(args);
  return result.code === 0 ? JSON.parse(result.stdout) : null;
}
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 5000, TOTAL = 5000;
const DIR = "mods/files-transfer-windows";
function barHeader(name,button,t){
  return h_flex().h(30).flex_none().items_center().px(9).bg(t.surface)
    .child(div().flex_1().min_w(0).truncate().text_size(11.5).child(name))
    .child(button);
}

// Material Icon Theme's rules, as VS Code applies them: names match case-insensitively; a
// path rule (".github/workflows") beats a name, a name beats an extension, and the longest
// extension wins ("spec.ts" over "ts"). Light themes check the theme's light table first.
const bare = name => name.replace(/^__(.+)__$/, "$1").replace(/^[._-]/, "");
const opened = id => id.endsWith("_light") ? `${id.slice(0, -6)}-open_light` : `${id}-open`;
function lookup(table, key, dark) { return (dark ? undefined : ICONS.light[table][key]) ?? ICONS[table][key]; }
function icon(path, dir, open, dark) {
  const parts = path.toLowerCase().split("/"), name = parts[parts.length - 1];
  const table = dir ? "folderNames" : "fileNames", find = key => lookup(table, key, dark) ?? (dir ? lookup(table, bare(key), dark) : undefined);
  let id;
  for (let i = 0; !id && i < parts.length - 1; i++) id = find(parts.slice(i).join("/"));
  if (dir) {
    id ??= find(name) ?? ICONS.folder;
    return `${DIR}/icons/${open ? opened(id) : id}.svg`;
  }
  id ??= lookup(table, name, dark);
  for (let dot = name.indexOf("."); !id && dot !== -1; dot = name.indexOf(".", dot + 1)) id = lookup("fileExtensions", name.slice(dot + 1), dark);
  return `${DIR}/icons/${id ?? ICONS.file}.svg`;
}

// A single directory walk replaces hundreds of separate stat processes.
const LIST_UNIX = `import json,os,sys
rows=[]
with os.scandir(sys.argv[1]) as entries:
 for f in entries:
  if f.name==".git" or f.name.startswith((".herdr-upload.",".herdr-download.",".herdr-zip.")):continue
  try:
   st=f.stat(follow_symlinks=False)
   d=f.is_dir(follow_symlinks=False)
   rows.append(dict(name=f.name,dir=d,mtime=int(st.st_mtime*1000),size=None if d else st.st_size))
  except OSError:pass
  if len(rows)>5000:break
print(json.dumps(rows,ensure_ascii=False))`;
async function directory(path, on) {
  if(windowsTarget(on,path)) return win("list",{path},on);
  const fast=await exec("python3",["-I","-X","utf8","-c",LIST_UNIX,path],{on,timeout:20000}).catch(()=>null);
  if(fast?.code===0)return JSON.parse(fast.stdout);
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ] && [ ! -L "$p" ]; then kind=d; else kind=f; fi; meta=$(stat -c "%Y %s" -- "$p" 2>/dev/null || stat -f "%m %z" "$p" 2>/dev/null); printf "%s\\0%s\\0%s\\0" "$kind" "$meta" "$name"; n=$((n+1)); [ "$n" -gt 5000 ] && break; done; test -d "$1" && test -r "$1"';
  const r = await exec("sh", ["-c", script, "files", path], { on });
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i=0; i+2<fields.length; i+=3) {
    const [stamp,size]=fields[i+1].match(/^-?\d+ \d+$/)?fields[i+1].split(" ").map(Number):[null,null];
    const dir=fields[i]==="d";
    out.push({name:fields[i+2],dir,mtime:stamp===null?null:stamp*1000,size:dir?null:size});
  }
  return out;
}

export default class Files extends Transfers {
  entryIcon(entry,size){return image(icon(entry.name,entry.dir,false,Boolean(settings().dark))).size(size).flex_none();}
  formatBytes(n){return bytesText(n);}

  init(_props, cx) {
    if(props()?.collision){
      this.decisions={};this.applyRemaining=false;
      this.handle=cx.focus_handle();this.handle.focus();return;
    }
    if (props()?.downloadSettings||props()?.places||props()?.sortPicker) return;
    if (props()?.ask) return this.initAsk(cx);
    if (props()?.menu || props()?.confirm) { this.menuAction = null; this.handle = cx.focus_handle(); this.handle.focus(); return; }
    // Which panel a menu choice is for: the one that opened the menu.
    this.me = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    this.initTransfers();
    this.search = "";
    this.selection = new Set();
    this.anchor = null;
    this.focusedSide = "main";
    this.local = { root: "", entries: [], selection: new Set(), anchor: null, loading: false };
    this.initBrowserInputs(cx);

    this.originKey=key();this.followTerminalEnabled=true;this.pinnedLocation=null;this.history=[];
    this.initExplorer(cx);
    try {const saved=JSON.parse(localStorage.getItem("browser-sort")||"{}");this.sortBy=["mtime","size","type"].includes(saved.by)?saved.by:"name";this.sortDirection=saved.direction===-1?-1:1;}catch{this.sortBy="name";this.sortDirection=1;}

    // ⌘V pastes into the selected row's folder: the panel takes the keyboard when clicked.
    this.keys = cx.focus_handle();
    // Cached previews are cleaned individually, never by an unbounded recursive sweep.

    this.selected = null; // { path, dir } inside the shown folder
    cx.spawn(async cx => {
      if(!apple() || checking()) return;
      const r = await exec("defaults", ["read", "-g", "AppleLanguages"]).catch(() => null);
      const lang = /^\W*"?ru/m.test(r?.stdout?.split("\n").find(l => /\w/.test(l) && !/^\s*\(/.test(l)) ?? "") ? "ru" : "en";
      if (shared(LANG_KEY) !== lang) setShared(LANG_KEY, lang);
    });
    if(!checking())cx.timer.every(1000, cx => this.poll(cx));
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    if(!checking()) {
      this.refresh(cx);
      this.pollSsh(cx);
      cx.timer.every(1200, cx => this.pollSsh(cx));
    }
    if(!checking())cx.timer.every(10000, cx => this.refresh(cx));
  }

  viewLocation() {
    if(this.followTerminalEnabled===false&&this.pinnedLocation)return this.pinnedLocation;
    if(this.ssh && this.ssh.terminal === localTerminal()) {
      return { cwd: this.ssh.cwd, on: this.ssh.on };
    }
    const base=location();
    return {...base,cwd:browserPath(base.cwd)};
  }

  pollSsh(cx) {
    if (this.followTerminalEnabled === false || this.sshPolling) return;
    const terminal = localTerminal();
    if (!terminal) return;
    this.sshPolling = true;
    const stillFollowing = () => this.followTerminalEnabled !== false && localTerminal() === terminal;
    cx.spawn(async cx => {
      try {
        const info = await terminalInfo(["get", "--json", terminal]);
        if (!info || !stillFollowing()) return;
        const connection = sshProcess(info);
        if (!connection) {
          if (this.ssh?.terminal === terminal) {
            this.ssh = null;
            this.refresh(cx);
            cx.notify();
          }
          return;
        }
        const old = this.ssh;
        const same = old?.terminal === terminal && old.pid === connection.pid && old.on === connection.on;
        let serverHome = same ? old.serverHome : null;
        let retryHomeAfter = same ? old.retryHomeAfter : 0;
        if (!serverHome && Date.now() >= retryHomeAfter) {
          const result = await exec("printenv", ["HOME"], {on: connection.on}).catch(() => null);
          const path = result?.stdout.trim();
          if (result?.code === 0 && /^\/[^\x00-\x1f]*$/.test(path)) serverHome = path;
          retryHomeAfter = Date.now() + 10000;
        }
        if (!stillFollowing()) return;
        const screen = await terminalInfo(["read", "--json", terminal]).catch(() => null);
        if (!stillFollowing()) return;
        const lastPrompt = promptPath(screen?.text, serverHome, connection.on) || (same ? old.lastPrompt : null);
        const cwd = browserPath(lastPrompt || serverHome || "/");
        this.ssh = { ...connection, terminal, cwd, serverHome, lastPrompt, retryHomeAfter };
        if (this.viewKey() !== this.context) {
          this.refresh(cx);
          cx.notify();
        }
      } catch {
        // The core can be busy or the terminal can have closed during the read.
      } finally { this.sshPolling = false; }
    });
  }

  initBrowserInputs(cx) {
    this.editorsFocused=new Set();
    const init=(id,placeholder)=>{
      const input=InputState.new({placeholder});
      input.on("focus",()=>this.editorsFocused.add(id));
      input.on("blur",(_e,cx)=>{this.editorsFocused.delete(id);if(id==="path"&&this.editAddress){this.editAddress=false;cx.notify();}});
      return input;
    };
    this.pathInput=init("path","Folder path");
    this.pathInput.on("submit",(_event,cx)=>this.jumpToPath(this.pathInput.value(),cx));
    this.searchInput=init("search","이 폴더 검색  ·  *.zip");
    this.searchInput.on("change",(_event,cx)=>{
      this.search=this.searchInput.value();this.page=0;this.listScroll?.scroll_to_item(0);
      this.clearSelection();
      cx.notify();
    });
    this.localPathInput=init("local","Local folder path");
    this.localPathInput.on("submit",(_event,cx)=>{
      const path=folderAddress(this.localPathInput.value(),windowsHost());
      if(path)this.loadLocal(path,cx);
      else notify({title:"전체 폴더 경로를 입력하세요",level:"warning"});
    });
  }

  jumpToPath(value,cx){
    const current=this.viewLocation();
    const path=folderAddress(value,windowsTarget(current.on,current.cwd));
    if(!path){
      notify({title:"Enter an absolute folder path on the current machine",level:"warning"});
      return;
    }
    this.leavePath(cx);
    if(path===this.root){this.refresh(cx);cx.notify();return;}
    this.navigate(path,cx);
  }

  downloadScope(on=this.on){
    return {on:on??null,project:(on??null)===(this.on??null)?this.repoRoot:null};
  }

  downloadSettings(){
    try{return JSON.parse(localStorage.getItem("download-folders-v1")||"{}")||{};}
    catch{return {};}
  }

  downloadKey(scope,type){
    return JSON.stringify([scope.on,type==="project"?scope.project:null]);
  }

  async downloadDirectory(scope){
    const prefs=this.downloadSettings();
    return (scope.project && prefs[this.downloadKey(scope,"project")]) ||
      prefs[this.downloadKey(scope,"machine")] || this.defaultFolder || (windowsHost()?await win("downloads"):joinPath(home(),"Downloads"));
  }

  async chooseDownloadFolder(req){
    const prefs=this.downloadSettings();
    const key=this.downloadKey(req.scope,req.type);
    if(req.reset)delete prefs[key];
    else {
      const folder=await pickFolder({prompt:"내려받을 폴더 선택"});
      if(!folder)return;
      prefs[key]=folder;
    }
    localStorage.setItem("download-folders-v1",JSON.stringify(prefs));
    notify({title:"내려받을 위치 저장 완료",body:await this.downloadDirectory(req.scope),level:"success"});
  }

  openTerminal(){
    if(!this.root||this.error||this.loading||directSsh(this.on))return;
    const candidates=spaces().filter(space=>(space.machine??null)===(this.on??null));
    const space=candidates.find(space=>space.active)||candidates[0];
    if(space){run("tab.new",{space:space.id,folder:this.root});return;}
    if(this.on){
      run("space.new",{machine:this.on,folder:this.root});
      return;
    }
    // Asking for a local terminal while the active space is remote needs an explicit machine.
    run("space.new",{machine:"",folder:this.root});
  }

  async loadLocal(path,cx){
    if(!path)return;
    const local=this.local;
    if(local.loading&&local.loadingPath===path)return;
    const ticket={};
    local.ticket=ticket;local.loading=true;local.loadingPath=path;local.error=null;
    cx.notify();
    try{
      const entries=await directory(path,null);
      if(local.ticket!==ticket)return;
      if (local.root !== path) {
        if (this.previewSide === "local") this.closePreview(cx);
        local.selection.clear();local.anchor=null;this.localPage=0;
      }
      local.root=path;
      local.entries=entries.filter(entry=>!TEMP.test(entry.name)).slice(0,PER_FOLDER);
      local.selection=new Set([...local.selection].filter(name=>local.entries.some(entry=>entry.name===name)));
      this.localPathInput.set_value(path);
    }catch(error){
      if(local.ticket===ticket)local.error=String(error.message??error);
    }finally{
      if(local.ticket===ticket){local.loading=false;cx.notify();}
    }
  }

  toggleSplit(cx){
    if (this.previewSide === "local") this.closePreview(cx);
    this.split=!this.split;
    const find=node=>node?.id==="panel"?node:node?.children?.map(find).find(Boolean);
    const panel=this.expanded?null:find(layout());
    if(!this.split){
      this.focusedSide = "main";
      this.dragFile = null;
      if(this.panelWidth && panel?.size?.px===this.splitWidth)run("layout.resize",{id:"panel",px:this.panelWidth});
      this.panelWidth=null;cx.notify();return;
    }
    if(panel?.size?.px && panel.size.px<710){
      this.panelWidth=panel.size.px;
      this.splitWidth=Math.min(740,panel.max??740);
      run("layout.resize",{id:"panel",px:this.splitWidth});
    }
    if(!this.local.root){
      const scope=this.downloadScope();
      cx.spawn(async cx=>{
        try{
          const path=browserPath(await this.downloadDirectory(scope));
          await this.loadLocal(path,cx);
          if(!this.local.root){
            const fallback=browserPath(home());
            if(fallback&&fallback!==path)await this.loadLocal(fallback,cx);
          }
        }catch(error){this.local.error=String(error.message??error);cx.notify();}
      });
    }
    cx.notify();
  }

  clearSelection(){
    this.selected=null;this.cursor=null;this.revealNext=null;
    this.selection.clear();
    this.anchor=null;
  }

  visibleEntries(){
    const raw=this.entries.get("")??[],hide=!this.preferences.hidden;
    const key=[this.sortBy,this.sortDirection,hide,this.search].join("|");
    if(this.listCache?.source===raw&&this.listCache.key===key)return this.listCache.rows;
    const filtered=raw.filter(v=>(!hide||(!v.hidden&&!v.name.startsWith(".")))&&matchesName(v.name,this.search));
    const rows=sortedEntries(filtered,this.sortBy,this.sortDirection);
    this.listCache={source:raw,key,rows};return rows;
  }

  selectedEntries(){
    return this.selection.size?this.visibleEntries().filter(entry=>this.selection.has(entry.name)):[];
  }

  queueDownloads(entries,root,on,cx,destination=null,scope=this.downloadScope(on),ask=!destination&&this.preferences.askDestination){
    if(!root||!entries.length)return;
    const chosen=entries.map(({name,dir,size})=>({kind:"download",name,path:joinPath(root,name),isDirectory:dir,total:size??null,on}));
    cx.spawn(async cx=>{
      try{
        const folder=ask?await pickFolder({prompt:"여기에 내려받기"}):destination||await this.downloadDirectory(scope);
        if(!folder)return;
        const to=browserPath(folder);
        if(!on&&!fileOperationAllowed({rootPath:root,on,items:entries},to,null,false))throw Error("하위 폴더로 내려받을 수 없습니다.");
        this.enqueueBatch(chosen.map(j=>({...j,destination:to})),cx);
      }catch(error){notify({title:"내려받기 준비 실패",body:String(error.message??error),level:"error"});}
    });
  }

  uploadLocalSelection(cx){
    const local=this.local,destination=this.root,on=this.on;
    const paths=this.fileBatch("local").items.map(entry=>joinPath(local.root,entry.name));
    if(!paths.length||!destination||this.error||this.loading)return;
    cx.spawn(async cx=>{
      try{this.upload(paths,destination,on,cx);}
      catch(error){notify({title:"Could not queue uploads",body:String(error),level:"error"});}
      cx.notify();
    });
  }
  viewKey(){return JSON.stringify({origin:this.followTerminalEnabled===false?null:key(),...this.viewLocation()});}
  navigate(path,cx,remember=true){
    const next=browserPath(path),current=this.viewLocation();
    if(!next)return;
    if(remember&&this.root&&next!==this.root){recordPath(this.history,this.root);this.forward=[];}
    this.editAddress=false;
    if(this.file)this.closePreview(cx);
    // Pin both machine and folder: switching terminals must not retarget a transfer.
    this.followTerminalEnabled=false;this.pinnedLocation={cwd:next,on:current.on};
    this.refresh(cx);cx.notify();
  }
  closePreview(cx){
    if(!this.file)return false;
    this.show(null);
    this.keys?.focus();
    cx.notify();
    return true;
  }
  goBack(cx){
    if(this.closePreview(cx))return;
    const path=this.history.pop();
    if(path){recordPath(this.forward,this.root);this.navigate(path,cx,false);}
  }
  goUp(cx){
    if(this.closePreview(cx)||!this.root)return;
    const parent=parentPath(this.root);
    if(parent!==this.root){if(this.history.at(-1)===parent)this.goBack(cx);else this.navigate(parent,cx);}
  }
  followTerminal(cx){
    this.originKey=key();this.followTerminalEnabled=true;this.pinnedLocation=null;this.history=[];this.forward=[];
    this.show(null);this.selected=null;this.pollSsh(cx);this.refresh(cx);cx.notify();
  }
  toggleTerminalFollow(cx){
    if(this.followTerminalEnabled!==false){
      this.pinnedLocation=this.viewLocation();this.followTerminalEnabled=false;this.refresh(cx);cx.notify();
    }else this.followTerminal(cx);
  }
  setSort(field,cx){
    this.page=0;this.listScroll.scroll_to_item(0);
    this.sortDirection=this.sortBy===field?-this.sortDirection:field==="name"?1:-1;
    this.sortBy=field;
    localStorage.setItem("browser-sort",JSON.stringify({by:field,direction:this.sortDirection}));cx.notify();
  }
  watch(root,cx){
    if(this.on||this.watched===root||!root)return;
    this.watched=root;const context=this.context;
    cx.spawn(async cx=>{
      try {while(this.context===context&&this.watched===root){this.folderWatch=watchFolder(root);await this.folderWatch;if(this.context===context&&this.watched===root)this.refresh(cx);}}
      catch{if(this.context===context)this.watched=null;}
    });
  }

  async loadFolder(path, context) {
    const on = this.on, root = this.root;
    const entries = (await directory(path ? `${root}/${path}` : root, on)).filter(e => !TEMP.test(e.name));
    if (this.viewKey() !== context || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    if(this.followTerminalEnabled!==false&&this.originKey!==key()){this.originKey=key();this.history=[];this.forward=[];}
    const {cwd,on}=this.viewLocation(),context=this.viewKey();
    if (context !== this.context) {
      this.folderWatch?.cancel?.();this.folderWatch=null;this.loading=false;
      this.recordLocation(cwd,on,cx);this.context = context; this.root = cwd; this.on = on; this.lastArchive=null; this.entries = new Map(); this.folders = new Set();
      this.pending = new Set(); this.marks = {}; this.repoRoot = null; this.clearSelection(); this.search = ""; this.searchInput.set_value(""); this.pathInput.set_value(cwd); this.show(null); this.watched = null; this.error = null; this.limited = false;
    }
    if(!cwd)return;
    if(this.loading){this.reloadAfter=true;return;}
    this.reloadAfter=false;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        for (const path of ["", ...this.folders]) await this.loadFolder(path, context);
        if(this.viewKey()===context&&this.revealNext){
          const i=this.visibleEntries().findIndex(e=>e.name===this.revealNext);
          if(i>=0){this.page=this.pageFor(i);this.revealNext=null;}
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        const marks = {};
        if (top?.code === 0) {
          // Writes nothing under .git (index lock, fsmonitor cookie): the folder watch would refresh again.
          const status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=normal"], { cwd, on }).catch(() => null);
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[`${top.stdout.trim()}/${entry.slice(3)}`] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        }
        if (this.viewKey() !== context) return;
        this.marks = marks; this.repoRoot = top?.code === 0 ? top.stdout.trim() : null; this.error = null; this.watch(cwd, cx);
      } catch (e) { if (this.viewKey() === context) this.error = String(e); }
      finally {
        if(this.context===context){this.loading=false;if(this.reloadAfter)this.refresh(cx);}
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.viewKey() === context) this.error = String(e); }
          finally { this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  togglePreview(cx) {
    if (this.closePreview(cx)) return;
    const batch = this.fileBatch(this.focusedSide);
    if (batch.items.length !== 1 || batch.items[0].dir) return;
    this.show(batch.items[0].name, cx, this.focusedSide);
    cx.notify();
  }

  show(path, cx, side = "main") {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    this.previewSide = path ? side : null;this.zipView=null;
    const ticket = this.previewTicket = {};
    this.md = null; this.source = false;
    if (this.img) { this.cleanPreview(parentOf(this.img.abs)); this.img = null; }
    if (!path || !cx) return;
    const local = side === "local";
    const root = local ? this.local.root : this.root, on = local ? null : this.on;
    const context = this.context;
    this.lastArchive=null;
    const current = () => this.previewTicket === ticket && this.file === path &&
      (local ? this.local.root === root && this.split : this.viewKey() === context);
    if (isZip(path)) return this.showZip(path,root,on,cx,current);
    if (IMAGE.test(path)) return this.showImage(path, cx, root, on, current);
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(joinPath(root, path), { on });
        if (!current()) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        if (MARKDOWN.test(path)) this.md = text.length > 400000 ? text.slice(0, 400000) : text;
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          font_family: settings().font_family, font_size: 12,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (current()) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  // A copy of src (on machine `on`) in this mod's preview folder, here; its absolute path.
  cleanPreview(path) {
    if(windowsHost()) win("preview-clean",{path}).catch(()=>{});
    else exec("rm",["-rf",path]).catch(()=>{});
  }
  async stage(src, on) {
    if(windowsHost()) {
      if(on){
        const size=windowsTarget(on,src)?await win("size",{path:src},on):Number((await exec("sh",["-c",'wc -c < "$1"',"size",src],{on})).stdout.trim());
        if(!Number.isFinite(size)||size>MAX_IMAGE)throw Error(T().imageTooBig(bytesText(size)));
      }
      const dir=`${normalize(appHome())}/${PREVIEW_DIR}/${Date.now().toString(36)}-${Math.random().toString(36).slice(2,7)}`;
      return win("stage",{source:on?`${await sshTarget(on)}:${src}`:src,remote:!!on,destination:dir+"/"+normalize(src).split("/").pop()});
    }
    const size = windowsTarget(on,src)?{code:0,stdout:String(await win("size",{path:src},on))}:await exec("sh", ["-c", 'wc -c < "$1"', "size", src], { on });
    if (size.code !== 0) throw new Error((size.stderr || T().imageFailed).trim());
    const bytes = Number(size.stdout.trim());
    if (bytes > MAX_IMAGE) throw new Error(T().imageTooBig(bytesText(bytes)));
    const dir = `${appHome()}/${PREVIEW_DIR}/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    await exec("mkdir", ["-p", dir]);
    const file = `${dir}/${src.split("/").pop()}`;
    const copy = on
      ? await exec("scp", ["-p", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", `${await sshTarget(on)}:${src}`, file])
      : await exec("cp", [src, file]);
    if (copy.code !== 0) { await exec("rm", ["-rf", dir]).catch(() => {}); throw new Error((copy.stderr || T().imageFailed).trim()); }
    return { file, bytes };
  }

  // Shows the file in the paired Preview Plus; false when it isn't paired or isn't for it.
  handoff(path, cx) {
    const stack = props()?.previewStack, markdown = PP_MARKDOWN.test(path);
    if (!stack || directSsh(this.on) || (!markdown && !PP_MEDIA.test(path))) return false;
    const abs = `${this.root}/${path}`, on = this.on ?? null, root = this.root;
    const go = (target) => {
      const f = focused(), space = f?.space ?? spaces().find(s => s.active)?.id;
      if (!space) return;
      setShared(PP_TARGET, { ...(shared(PP_TARGET) ?? {}), [space]: target });
      run("layout.select", { stack, child: "preview-plus" });
    };
    if (markdown || !on) { go({ file: abs, root, on: markdown ? on : null }); return true; }
    cx.spawn(async () => {
      try { const { file } = await this.stage(abs, on); go({ file, root: parentOf(file), on: null }); }
      catch (e) { notify({ title: T().imageFailed, body: String(e.message ?? e), level: "error" }); }
    });
    return true;
  }

  // An image: copied into the app folder (scp from a remote machine), converted when GPUI
  // can't draw its format, measured with sips, then drawn fitted to the panel.
  showImage(path, cx, root, on, current) {
    const src = joinPath(root, path);
    const ext = path.split(".").pop().toLowerCase(), id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    cx.spawn(async cx => {
      let file = null;
      try {
        const staged = await this.stage(src, on), dir = parentOf(staged.file), bytes = staged.bytes;
        if(windowsHost()) {
          file=staged.file;
          const meta=await win("image",{path:file});file=meta.file;
          if (!current()) { this.cleanPreview(dir); return; }
          this.img={rel:file.slice(normalize(appHome()).length+1),abs:file,local:on?null:src,w:meta.w,h:meta.h,bytes};
          return;
        }
        file = `${dir}/${id}.${ext}`;
        await exec("mv", [staged.file, file]);
        if (apple() && CONVERT.test(path)) {
          const png = `${dir}/${id}.png`;
          const c = await exec("sips", ["-s", "format", "png", file, "--out", png]);
          await exec("rm", ["-f", file]);
          file = png;
          if (c.code !== 0) throw new Error(T().imageFailed);
        }
        let w = null, h = null;
        if (ext !== "svg") {
          const d = !apple()?{stdout:""}:await exec("sips", ["-g", "pixelWidth", "-g", "pixelHeight", file]);
          w = Number(d.stdout.match(/pixelWidth:\s*(\d+)/)?.[1]) || null;
          h = Number(d.stdout.match(/pixelHeight:\s*(\d+)/)?.[1]) || null;
        }
        if (!current()) { await exec("rm", ["-rf", parentOf(file)]); return; }
        this.img = { rel: file.slice(appHome().length + 1), abs: file, local: on ? null : src, w, h, bytes };
      } catch (e) {
        if(file) this.cleanPreview(parentOf(file));
        if (current()) this.fileError = String(e.message ?? e);
      } finally { cx.notify(); }
    });
  }

  // What an open file shows: an image, formatted Markdown, or the read-only code view.
  preview(t) {
    if(this.zipView)return this.zipContents(t);
    const img = this.img;
    if (img) {
      const room = { w: Math.max(1,(this.size?.width ?? 360)/(this.split?2:1) - 32), h: Math.max(1,(this.size?.height ?? 480) - 42 - 32 - 33 - 34 - 32 - (this.split ? 29 : 0) - (this.queueOpen && this.jobs.length ? 132 : 0)) };
      const k = img.w && img.h ? Math.min(1, room.w / img.w, room.h / img.h) : null;
      const info = [img.w && `${img.w}×${img.h}`, bytesText(img.bytes), k !== null && k < 1 && `${Math.round(k * 100)}%`].filter(Boolean).join(" · ");
      return v_flex().flex_1().min_h(0)
        .child(div().id("files-image").flex_1().min_h(0).p(16).flex().items_center().justify_center().overflow_hidden().bg(t.canvas)
          .child(k !== null ? image(img.rel).w(Math.max(1, img.w * k)).h(Math.max(1, img.h * k)) : image(img.rel).size_full()))
        .child(h_flex().h(34).flex_none().px(14).gap(8).items_center().border_t(1).border_color(t.border).text_size(12).text_color(t.dim)
          .child(div().flex_1().min_w(0).truncate().child(info))
          .child(div().id("files-open-preview").px(8).py(3).rounded(6).cursor_pointer().text_color(t.muted)
            .hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click(() => (windowsHost()?win("open",{path:img.local ?? img.abs}):exec(apple()?"open":"xdg-open", [img.local ?? img.abs])).catch(() => {}))
            .child(T().openInPreview)));
    }
    if (this.md !== null && !this.source) {
      return div().id("files-md").flex_1().min_h(0).overflow_y_scrollbar().px(18).py(14).text_size(13.5)
        .child(TextView.markdown(`md-${this.file}`, this.md).selectable(true));
    }
    if (this.code) return Editor.new(this.code).flex_1().min_h(0);
    return div().p(12).text_color(t.dim).child(this.fileError || (IMAGE.test(this.file) ? T().loadingImage : "Loading file…"));
  }

  fileBatch(side, entry = null) {
    const local = side === "local";
    const rootPath = local ? this.local.root : this.root;
    const on = local ? null : this.on ?? null;
    const visibleHidden=this.preferences.hidden;
    const selected = local ? this.local.entries.filter(item => this.local.selection.has(item.name)&&(visibleHidden||!item.hidden&&!item.name.startsWith("."))) : this.selectedEntries();
    const items = entry && !selected.some(item => item.name === entry.name) ? [entry] : selected;
    return { rootPath, on, items };
  }

  openMenu(side, entry, event, cx) {
    const batch = this.fileBatch(side, entry);
    if (!batch.rootPath) return;
    const target = {
      ...batch, path: entry ? joinPath(batch.rootPath, entry.name) : batch.rootPath,
      dir: entry?.dir ?? true, root: !entry, name: entry?.name ?? batch.rootPath.split("/").pop(),
      from: this.me, scope: this.downloadScope(batch.on), side,
      destination: side === "main" && this.split ? this.local.root : null,
      askDestination:this.preferences.askDestination,
    };
    const ticket=target.ticket=this.me+"-"+Date.now()+"-"+Math.random();
    this.clipboardUnavailable=false;
    this.menuTicket=ticket;
    target.pasteFolder=entry?.dir&&batch.items.length<2?target.path:batch.rootPath;
    const held=shared(FILE_CLIPBOARD);
    if(held&&fileOperationAllowed(held,target.pasteFolder,target.on,held.move))target.paste=true;
    openOverlay({mod:"files-transfer-windows",kind:"popup",width:265,
      height:menuHeight(MENU(target))+(!target.root&&target.items.length>1?27:0),at:event.position,props:{menu:target}});
    cx.spawn(async ()=>{
      const clipboard=await this.availablePaste(target.pasteFolder,target.on);
      const current=this.fileBatch(side);
      if(this.menuTicket!==ticket)return;
      setShared(PASTE_STATE,{ticket,unavailable:this.clipboardUnavailable,enabled:!!clipboard&&current.rootPath===batch.rootPath&&sameMachine(current.on,batch.on)});
    });
  }

  async clipboardFiles() {
    try {
      if (windowsHost()) {
        const paths=await win("clipboard-files");
        return Array.isArray(paths)?paths:paths?[paths]:[];
      }
      if(!apple()){
        for(const [app,args] of [["wl-paste",["-t","text/uri-list"]],["xclip",["-selection","clipboard","-target","text/uri-list","-o"]]]){
          const output=await exec(app,args,{timeout:1600}).catch(()=>null);
          if(output?.code===0)return output.stdout.split(/\r?\n/).filter(u=>/^file:\/\/\//.test(u)).map(u=>decodeURIComponent(u.slice(7)));
        }
        return [];
      }
      const r = await exec("osascript", ["-l", "JavaScript", "-e", CLIPBOARD]);
      return r.code === 0 ? JSON.parse(r.stdout.trim() || "[]") : [];
    } catch { return null; }
  }

  saveFileClipboard(batch, move, cx) {
    if (!batch.rootPath || !batch.items.length) return;
    const id = String(Date.now()) + Math.random();
    setShared(FILE_CLIPBOARD,{...batch,move,id,pending:true});
    notify({title:T().items(batch.items.length)+(move?" 잘라내기":" 복사"),level:"info",timeout:1800});
    cx.spawn(async cx => {
      const fileDropBefore = JSON.stringify(await this.clipboardFiles());
      const current=shared(FILE_CLIPBOARD);
      if(current?.id!==id)return;
      setShared(FILE_CLIPBOARD,{...current,pending:false,fileDropBefore});
      cx.notify();
    });
  }

  async availablePaste(folder, on) {
    const heldAtStart=shared(FILE_CLIPBOARD);
    if(heldAtStart?.pending)return fileOperationAllowed(heldAtStart,folder,on,heldAtStart.move)?heldAtStart:null;
    const files = await this.clipboardFiles();
    const held = shared(FILE_CLIPBOARD);
    this.clipboardUnavailable=files===null;
    if (held && (held.pending||files===null||held.fileDropBefore===JSON.stringify(files)||
        (held.fileDropBefore==="null"&&files.length===0))) {
      return fileOperationAllowed(held, folder, on, held.move) ? held : null;
    }
    if (held) setShared(FILE_CLIPBOARD, null);
    return files?.length ? { files } : null;
  }

  performFileOperation(batch, folder, on, move, cx) {
    if (!fileOperationAllowed(batch, folder, on, move)) {
      notify({ title: move ? "Cannot move here" : "Cannot copy here", body: "Choose a different folder.", level: "warning" });
      return;
    }
    if (!move && !batch.on) {
      cx.spawn(async cx => {
        try { this.upload(batch.items.map(item => joinPath(batch.rootPath, item.name)), folder, on,cx); }
        catch (error) { notify({ title: T().uploadFailed(), body: String(error.message ?? error), level: "error" }); }
        cx.notify();
      });
      return;
    }
    if (!sameMachine(batch.on, on)) {
      this.queueDownloads(batch.items, batch.rootPath, batch.on, cx, folder);
      return;
    }
    this.enqueueBatch(batch.items.map(item=>({
      kind:move?"move":"copy",path:joinPath(batch.rootPath,item.name),name:item.name,isDirectory:item.dir,
      total:item.size,dir:folder,on,clipboardId:batch.id
    })),cx);
  }

  async transferEntry(job){
    const {path,dir:destination,on,policy,expected}=job,move=job.kind==="move";
    let result;
    if(windowsTarget(on,path)){
      result=await win(move?"move-entry":"copy-entry",{path,destination,policy,expected},on,600000);
    }else{
      const r=await exec("sh",["-c",POSIX_FILE_OPERATION,"files",path,destination,job.kind,policy,expected||""],{on,timeout:600000});
      if(r.code!==0)throw Error(r.stderr.trim()||"파일 처리 실패");
      result=r.stdout.trimEnd();
    }
    const name=typeof result==="string"&&result?normalize(result).split("/").pop():job.name;
    job.saved=joinPath(destination,name);
    const held=shared(FILE_CLIPBOARD);
    if(move&&job.clipboardId&&held?.id===job.clipboardId){
      const items=held.items.filter(item=>item.name!==job.name);
      setShared(FILE_CLIPBOARD,items.length?{...held,items}:null);
    }
  }

  // A choice made in the menu or the confirmation, for this panel.
  take(cx) {
    const req = shared(REQUEST);
    if (!req || req.from !== this.me || req.id === this.lastRequest) return;
    this.lastRequest = req.id;
    setShared(REQUEST, null);
    const { action, path, name, dir, on } = req;
    if(action==="sort"){this.setSort(req.key,cx);return;}
    if(action==="back"){this.goBack(cx);return;}
    if(action==="forward"){this.goForward(cx);return;}
    if(action==="navigate"){
      if(sameMachine(on,this.on))this.navigate(req.folder,cx);
      return;
    }
    if(action==="open"){
      const b=this.fileBatch(req.side);
      if(!sameMachine(b.on,on)||b.rootPath!==req.rootPath)return;
      if(dir){if(req.side==="local")this.loadLocal(path,cx);else this.navigate(path,cx);}
      else this.show(name,cx,req.side);
      cx.notify();return;
    }
    if(action==="browse"){if(!on)this.openNative(path,cx);return;}
    if(action==="conflict-choice"){this.resolveConflict(req,cx);return;}
    if(["upload","upload-folder"].includes(action)){
      cx.spawn(cx=>this.pickSource(dir?path:req.rootPath,on,cx,action==="upload-folder"));return;
    }
    if(action==="zip"){this.askZip(req,cx);return;}
    if(action==="zip-yes"){this.runArchive("create",req.batch,cx,req.value);return;}
    if(action==="unzip"){this.runArchive("extract",req,cx);return;}
    if (action === "cut-files" || action === "copy-files") {
      this.saveFileClipboard({rootPath:req.rootPath,on,items:req.items}, action === "cut-files", cx);
      return;
    }
    if (action==="copy-path") {
      setShared(FILE_CLIPBOARD,null);
      const paths=menuPaths(req);
      cx.write_to_clipboard(paths.join(windowsHost()?"\r\n":"\n"));
      notify({title:T().pathCopied,body:paths.length>1?paths.length+"개 경로":path,level:"info",timeout:2400});
      return;
    }
    if (action === "move-to") {
      openOverlay({ mod: "files-transfer-windows", kind: "dialog", width: 460, height: 214,
        props: { ask: { kind: "move-to", folder: req.rootPath, on, from: this.me,
          batch: {rootPath:req.rootPath,on,items:req.items} } } });
      return;
    }
    if (action === "move-to-yes") {
      this.performFileOperation(req.batch, req.value, on, true, cx);
      return;
    }
    if(action==="download-settings"){
      cx.spawn(async cx=>{
        try{await this.chooseDownloadFolder(req);}
        catch(error){notify({title:"Could not save download folder",body:String(error),level:"error"});}
        cx.notify();
      });
      return;
    }
    if(action==="download"||action==="download-as"){
      const ask=req.askDestination||action==="download-as";
      this.queueDownloads(req.items??[{name,dir}],req.rootPath??parentOf(path),on,cx,ask?null:req.destination,req.scope,ask);
      return;
    }
    if (action === "delete" || action === "trash") {
      if (!req.items?.length || req.root || (action==="delete")!==!!on) return;
      if (!on && req.items.length===1) this.removeSelection(req,cx);
      else openOverlay({mod:"files-transfer-windows",kind:"dialog",width:466,height:201,
        props:{confirm:{items:req.items,rootPath:req.rootPath,on,side:req.side,from:this.me}}});
      return;
    }
    if (action==="delete-yes") { this.removeSelection(req,cx);return; }
    if (action === "new-file" || action === "new-folder" || action === "rename") {
      // New entries go into the folder clicked, or beside the file clicked.
      const folder = action === "rename" ? parentOf(path) : dir ? path : parentOf(path);
      openOverlay({ mod: "files-transfer-windows", kind: "dialog", width: 440, height: 214,
        props: { ask: { kind: action, folder, path, name, dir, on, side: req.side, from: this.me } } });
      return;
    }
    cx.spawn(async cx => {
      try {
        if (action === "reveal") {
          if(req.items.length>1)this.openNative(req.rootPath,cx);
          else if(windowsHost())await win("reveal",{path});
          else if(apple())await exec("open",["-R",path]);
          else this.openNative(parentPath(path),cx);
        } else if (action === "paste") {
          await this.paste(req.pasteFolder||req.rootPath, on, cx);
        } else if (action === "create-file" || action === "create-folder") {
          const target = joinPath(req.folder,req.value);
          const r = windowsTarget(on,target)?await winResult(action==="create-file"?"new-file":"new-folder",{path:target},on):await exec("sh", ["-c", action === "create-file" ? MAKE_FILE : MAKE_FOLDER, "make", target], { on });
          if (r.code === 17) throw new Error(T().exists(req.value));
          if (r.code !== 0) throw new Error((r.stderr || `exit ${r.code}`).trim());
          notify({ title: T().created(req.value), body: on ? `${on}:${target}` : target.replace(home(), "~"), level: "success", timeout: 3000 });
          if (req.side !== "local") this.reveal(target, action === "create-folder");
          this.refresh(cx);
        } else if (action === "rename-yes") {
          const target = joinPath(parentOf(path),req.value);
          if (target === path) return;
          const r = windowsTarget(on,path)?await winResult("rename",{path,to:target},on):await exec("sh", ["-c", MOVE, "move", path, target], { on });
          if (r.code === 17) throw new Error(T().exists(req.value));
          if (r.code !== 0) throw new Error((r.stderr || `exit ${r.code}`).trim());
          notify({ title: T().renamed(name, req.value), body: on ? `${on}:${target}` : target.replace(home(), "~"), level: "success", timeout: 3000 });
          if (this.file && joinPath(this.root,this.file) === path) this.show(null);
          if (req.side !== "local") this.reveal(target, dir);
          this.refresh(cx);
        }
      } catch (e) {
        const what = { download: T().downloadFailed(name), paste: T().uploadFailed(),
          "create-file": T().createFailed(req.value), "create-folder": T().createFailed(req.value),
          "rename-yes": T().renameFailed(name) }[action] ?? T().failed;
        notify({ title: what, body: String(e.message ?? e), level: "error" });
      }
      if (req.side === "local" && this.split && this.local.root && ["create-file", "create-folder", "rename-yes"].includes(action)) {
        await this.loadLocal(this.local.root, cx);
      }
      cx.notify();
    });
  }

  removeSelection(req,cx) {
    const {rootPath,on,side,items}=req;
    const current=this.fileBatch(side);
    const invalid=!items?.length || !rootPath || current.rootPath!==rootPath || !sameMachine(current.on,on)
      || items.some(({name})=>!validName(name)||joinPath(rootPath,name).split("/").filter(Boolean).length<2);
    if(invalid){
      notify({title:"삭제할 위치를 다시 확인하세요",body:"폴더를 확인한 후 항목을 다시 선택하세요.",level:"warning"});
      return;
    }
    const paths=menuPaths(req);
    cx.spawn(async cx=>{
      let count=0;
      try {
        for(const path of paths){
          const r=windowsTarget(on,path)?await winResult(on?"remove":"trash",{path,root:rootPath},on)
            :on?await exec("rm",["-rf","--",path],{on})
            :apple()?await exec("trash",[path]):await exec("gio",["trash",path]);
          if(r.code!==0)throw Error((r.stderr||"exit "+r.code).trim());
          count++;
          if(this.file && side!=="local" && sameMachine(this.on,on) && this.root===rootPath &&
             (this.file===items[count-1].name || this.file.startsWith(items[count-1].name+"/"))) this.show(null);
        }
        notify({title:count+"개 "+(on?"영구 삭제 완료":"휴지통으로 이동 완료"),body:rootPath,level:"success",timeout:3200});
      }catch(error){
        notify({title:count+"/"+paths.length+"개 처리 후 중단",body:(items[count]?.name||"")+" · "+String(error.message??error),level:"error"});
      }finally{
        if(side==="local"&&this.split&&this.local.root===rootPath)await this.loadLocal(rootPath,cx);
        else if(this.root===rootPath&&sameMachine(this.on,on))this.refresh(cx);
        cx.notify();
      }
    });
  }

  async paste(folder, on, cx) {
    const clipboard = await this.availablePaste(folder, on);
    if (!clipboard) return notify({ title: T().nothingToPaste,
      body: this.clipboardUnavailable?"시스템 클립보드를 읽을 수 없습니다. 파일 올리기 또는 Files 내부 복사를 사용하세요.":shared(FILE_CLIPBOARD)?.move ? "잘라낸 항목을 이동할 다른 폴더를 선택하세요." : T().nothingToPasteBody,
      level: "warning", timeout: 4000 });
    if (clipboard.files) this.upload(clipboard.files, folder, on, cx);
    else this.performFileOperation(clipboard, folder, on, clipboard.move, cx);
  }

  // ⌘V: into the selected folder, beside the selected file, else into the shown folder.
  pasteKey(cx) {
    const batch = this.fileBatch(this.focusedSide);
    if (!batch.rootPath) return;
    const folder = batch.items.length === 1 && batch.items[0].dir ? joinPath(batch.rootPath, batch.items[0].name) : batch.rootPath;
    const on = batch.on;
    cx.spawn(async cx => {
      try { await this.paste(folder, on, cx); }
      catch (e) { notify({ title: T().uploadFailed(), body: String(e.message ?? e), level: "error" }); }
      cx.notify();
    });
  }

  // A new or renamed entry: its folders open in the tree and it is selected.
  reveal(abs, dir) {
    const prefix = this.root.replace(/\/$/,"")+"/";
    if(!abs.startsWith(prefix))return;
    const rel=abs.slice(prefix.length),parts=rel.split("/");
    for (let i = 1; i < parts.length; i++) this.folders.add(parts.slice(0, i).join("/"));
    this.selected = { path: rel, dir };
    this.selection=new Set([rel]);
    this.anchor=rel;this.cursor=rel;this.revealNext=rel;
  }

  upload(files,dir,on,cx){
    if(!files.length||!dir)return;
    const sources=files.map(browserPath);
    if(sources.some(src=>!src||/[\x00-\x1f]/.test(src)||parentPath(src)===src))throw Error("파일과 일반 폴더만 전송할 수 있습니다.");
    if(!on&&sources.some(path=>{
      const fold=p=>windowsHost()?browserPath(p).toLowerCase():browserPath(p);
      const root=fold(path),dest=fold(dir);
      return dest===root||dest.startsWith(root+"/");
    }))throw Error("폴더를 자기 자신이나 하위 폴더로 복사할 수 없습니다.");
    this.enqueueBatch(sources.map(source=>({kind:"upload",source,name:source.split("/").pop(),dir,on})),cx);
  }

  async startUnixJob(job){
    const download=job.kind==="download",destOn=download?null:job.on,dir=download?job.destination:job.dir;
    const ssh=job.on?await sshTarget(job.on):null;
    job.remoteWin=windowsTarget(destOn,dir);
    if(job.remoteWin)job.tmp=await win("stage-create",{path:dir},destOn);
    else {
      const mk=await exec("sh",["-c",'if [ "$2" = download ];then mkdir -p "$1" || exit 1;fi; mktemp -d "$1/.herdr-upload.XXXXXX"',"stage",dir.replace(/\/$/,"")||"/",job.kind],{on:destOn});
      if(mk.code!==0)throw Error(mk.stderr||"임시 폴더를 만들 수 없습니다.");
      job.tmp=mk.stdout.trim();
    }
    try{
      const source=download?(ssh?ssh+":"+job.path:job.path):job.source;
      const target=destOn?ssh+":"+job.tmp+"/":job.tmp+"/";
      const mode=ssh?(download?"receive":"scp"):"cp";
      const r=await exec("sh",["-c",SEND,"send",job.status,mode,target,source]);
      if(r.code!==0)throw Error(r.stderr||"전송 시작 실패");
    }catch(e){
      await this.cleanRemoteStage(job.tmp,dir,destOn,job.remoteWin);
      throw e;
    }
  }

  async cleanRemoteStage(path,dir,on,remoteWin) {
    if(remoteWin) await win("stage-remove",{path,destination:dir},on).catch(()=>{});
    else if(path&&path.startsWith(dir.replace(/\/$/,"")+"/.herdr-upload."))await exec("rm",["-rf","--",path],{on}).catch(()=>{});
  }
  async startJob(job) {
    job.windows=windowsHost();
    if(!job.windows)return this.startUnixJob(job);
    const status=job.status,policy=job.policy,expected=job.expected;
    if(job.kind==="download"){
      let total=job.total;
      if(job.on && !Number.isFinite(total)){
        total=await this.remoteBytes(job.path,job.on,job.isDirectory).catch(()=>null);
      }
      const source=job.on?(await sshTarget(job.on))+":"+job.path:job.path;
      await win("start",{status,kind:"download",source,remote:!!job.on,name:job.name,destination:job.destination,total,policy,expected});
    } else if(!job.on){
      await win("start",{status,kind:"upload-local",sources:[job.source],destination:job.dir,policy,expected});
    } else {
      const ssh=await sshTarget(job.on);
      job.remoteWin=windowsTarget(job.on,job.dir);
      if(job.remoteWin)job.tmp=await win("stage-create",{path:job.dir},job.on);
      else{
        const result=await exec("mktemp",["-d",joinPath(job.dir,".herdr-upload.XXXXXX")],{on:job.on});
        if(result.code!==0)throw Error(result.stderr||"Cannot create remote staging folder");
        job.tmp=result.stdout.trim();
      }
      try{
        await win("start",{status,kind:"upload-remote",sources:[job.source],destination:ssh+":"+job.tmp+"/"});
      }catch(error){
        await this.cleanRemoteStage(job.tmp,job.dir,job.on,job.remoteWin);
        throw error;
      }
    }

  }

  async remoteBytes(path,on,dir=true){
    if(windowsTarget(on,path))return win(dir?"tree-bytes":"size",{path},on);
    // Count payload bytes rather than allocated disk blocks. Cap recursive sampling.
    const script=dir
      ? `if [ -d "$1" ]; then
          if find "$1" -maxdepth 0 -printf "" >/dev/null 2>&1; then
            find "$1" -type f -printf "%s\\n"
          else
            find "$1" -type f -exec stat -f "%z" {} +
          fi | head -n 5001 | awk 'NR<=5000 { sum += $1 } END { if (NR<=5000) printf "%.0f", sum }'
        else printf 0; fi`
      : 'if [ -f "$1" ]; then stat -c "%s" -- "$1" 2>/dev/null || stat -f "%z" "$1"; else printf 0; fi';
    const result=await exec("sh",["-c",script,"measure",path],{on,timeout:5000});
    const value=result.stdout?.trim();
    return result.code===0 && /^\d+$/.test(value)?Number(value):null;
  }

  async pollJob(job){
    let result;
    if(job.windows)result=await win("status",{status:job.status});
    else{
      const code=await readTextFile(job.status);
      result={code:code?.trim()||null};
      if(result.code&&result.code!=="0")result.log=await readTextFile(job.status+".log").catch(()=>null);
    }
    if(!result)throw Error("전송 상태를 읽을 수 없습니다.");
    if(result.code==null){
      let bytes=result.bytes;
      if(job.tmp&&Date.now()-(job.sampled||0)>2400){
        bytes=await this.remoteBytes(job.tmp,job.kind==="download"?null:job.on).catch(()=>null);
        job.sampled=Date.now();
      }
      if(Number.isFinite(bytes))job.bytes=bytes;
      if(Number.isFinite(result.total))job.total=result.total;
      return;
    }
    const cancelled=result.code==="2"||(job.state==="cancelling"&&job.kind==="upload"&&job.on);
    job.state="finalizing";
    const download=job.kind==="download",destOn=download?null:job.on,dir=download?job.destination:job.dir;
    try{
      if(cancelled){job.state="cancelled";return;}
      if(result.code!=="0")throw Error(result.log||"전송 실패");
      if(job.tmp){
        const {policy,expected}=job;
        let name;
        if(job.remoteWin)name=(await win("stage-place",{path:job.tmp,destination:dir,policy,expected},destOn))?.[0];
        else{
          const r=await exec("sh",["-c",PLACE,"place",job.tmp,dir,policy,expected||"",job.kind],{on:destOn,timeout:600000});
          if(r.code!==0)throw Error(r.stderr||"저장 실패");
          name=r.stdout.trimEnd();
        }
        if(!name)throw Error("저장된 파일을 확인할 수 없습니다.");
        job.saved=joinPath(dir,name);
      }else job.saved=result.dest?.[0];
      if(Number.isFinite(job.total))job.bytes=job.total;
      job.state="done";
    }catch(e){
      job.state="failed";job.error=transferMessage(e);
    }finally{
      if(job.tmp)await this.cleanRemoteStage(job.tmp,dir,destOn,job.remoteWin);
      if(job.windows)await win("status-clean",{status:job.status}).catch(()=>{});
      else await exec("rm",["-f","--",job.status,job.status+".log"]).catch(()=>{});
    }
  }

  // Files dragged in from Finder: uploaded into dir (a folder inside the shown one, "" for it).
  drop(paths, dir, cx) {
    if (!paths?.length || !this.root) return;
    this.dropAt(paths,dir?joinPath(this.root,dir):this.root,this.on??null,cx);
  }
  dropAt(paths,target,on,cx){
    if(!paths?.length||!target)return;
    cx.spawn(async cx => {
      try { this.upload(paths, target, on,cx); }
      catch (e) { notify({ title: T().uploadFailed(), body: String(e.message ?? e), level: "error" }); }
      cx.notify();
    });
  }

  beginFileDrag(side, entry, event, cx) {
    cx.stop_propagation();
    this.skipFileClick = false;
    const batch = this.fileBatch(side, entry);
    this.dragFile = { batch, side, start: event.position, active: false, target: null };
  }

  trackFileDrag(event, cx) {
    const drag = this.dragFile;
    if (!drag) return;
    if (event.pressed_button !== "left") {
      this.dragFile = null;
      if (drag.active) cx.notify();
      return;
    }
    if (!drag.active && Math.hypot(event.position.x - drag.start.x, event.position.y - drag.start.y) >= 7) {
      drag.active = true;
      this.skipFileClick = true;
      cx.notify();
    }
    const bounds = drag.target?.bounds;
    if (bounds && (event.position.x < bounds.x || event.position.x >= bounds.x + bounds.width ||
      event.position.y < bounds.y || event.position.y >= bounds.y + bounds.height)) {
      drag.target = null;
      cx.notify();
    }
  }

  hoverFileDrop(side, entry, event, cx, override = null) {
    this.trackFileDrag(event, cx);
    const drag = this.dragFile;
    if (!drag?.active) return;
    cx.stop_propagation();
    const { rootPath, on } = this.fileBatch(side);
    const path = override || (rootPath && entry?.dir ? joinPath(rootPath, entry.name) : rootPath);
    const move = sameMachine(drag.batch.on, on);
    if (!fileOperationAllowed(drag.batch, path, on, move)) {
      if (drag.target) { drag.target = null; cx.notify(); }
      return;
    }
    const changed = drag.target?.path !== path || drag.target?.side !== side;
    drag.target = { path, rootPath, on, move, side, bounds: event.bounds };
    if (changed) cx.notify();
  }

  releaseFileDrag(event, cx) {
    const drag = this.dragFile;
    this.dragFile = null;
    if (!drag?.active) return;
    const target = drag.target, bounds = target?.bounds, point = event.position;
    if (bounds && point.x >= bounds.x && point.x < bounds.x + bounds.width &&
      point.y >= bounds.y && point.y < bounds.y + bounds.height) {
      const source = this.fileBatch(drag.side);
      const destination = this.fileBatch(target.side);
      if (source.rootPath === drag.batch.rootPath && sameMachine(source.on, drag.batch.on) &&
        destination.rootPath === target.rootPath && sameMachine(destination.on, target.on)) {
        this.performFileOperation(drag.batch, target.path, target.on, target.move && !event.modifiers?.control && !event.modifiers?.alt, cx);
      }
    }
    cx.notify();
  }

  menu(t) {
    const model=props().menu,ready=shared(PASTE_STATE);
    const target={...model,paste:ready?.ticket===model.ticket?ready.enabled:model.paste,unavailable:ready?.ticket===model.ticket&&ready.unavailable};
    const list=MENU(target),items=list.filter(it=>it&&!it[3]);
    // Clipboard availability can change while the popup is open.
    const selected=Math.max(0,items.findIndex(it=>it[0]===this.menuAction));
    const choose = it => {
      if(!it||it[3])return;
      setShared(REQUEST, { id: `${Date.now()}-${Math.random()}`, action: it[0], ...target });
      closeOverlay(props().overlay);
    };
    return v_flex().id("files-menu").track_focus(this.handle).w_full().p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.menuAction=items[(selected+1)%items.length][0];
        else if (e.key === "up") this.menuAction=items[(selected+items.length-1)%items.length][0];
        else if (e.key === "enter") choose(items[selected]);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .when(!target.root&&target.items.length>1,v=>v.child(h_flex().h(27).items_center().px(8)
        .child(div().text_size(12).font_semibold().text_color(t.accent).child(target.items.length+"개 선택"))))
      .children(list.map((it, n) => {
        if (!it) return div().mx(7).my(4).h(1).bg(t.border);
        const i=items.indexOf(it),danger=it[0]==="delete";
        if(it[3])return h_flex().id("fm-disabled-"+n).h(MENU_ROW).px(8).gap(9).items_center().opacity(.52)
          .child(svg(DIR+"/"+it[2]).size(14).text_color(t.muted))
          .child(div().text_color(t.muted).child(it[1]));
        return h_flex().id(`fm-${n}`).h(MENU_ROW).px(8).gap(9).rounded(7).items_center().cursor_pointer()
          .when(i === selected, el => el.bg(t.hover)).hover(s => s.bg(t.hover))
          .on_hover((on, cx) => { if (on && this.menuAction !== it[0]) { this.menuAction = it[0]; cx.notify(); } })
          .on_click(() => choose(it))
          .child(svg(`${DIR}/${it[2]}`).size(14).flex_none().text_color(danger ? t.ansi1 : t.muted))
          .child(div().flex_1().min_w(0).truncate().text_color(danger ? t.ansi1 : t.foreground).child(it[1]));
      }));
  }

  // A name for a new file or folder, or a new name: Enter creates or renames, Esc cancels.
  initAsk(cx) {
    const a = props().ask, value = ["zip","rename"].includes(a.kind) ? a.name : a.kind === "move-to" ? a.folder : "";
    this.text = value; this.askError = null;
    this.input = InputState.new({ value });
    // Renaming a file selects its name without the extension, as Finder does.
    const dot = a.kind === "rename" && !a.dir ? value.lastIndexOf(".") : -1;
    if (value) this.input.set_selected_range({ start: 0, end: dot > 0 ? dot : value.length });
    this.input.on("change", (_e, cx) => { this.text = this.input.value(); this.askError = null; cx.notify(); });
    this.input.on("submit", (_e, cx) => { this.submitAsk(); cx.notify(); });
    this.input.focus();
    cx.timer.after(400, () => this.input.focus());
    this.handle = cx.focus_handle();
  }

  submitAsk() {
    const a = props().ask;
    if (a.kind === "move-to") {
      const folder = folderAddress(this.text, windowsTarget(a.on, a.folder));
      if (!folder) { this.askError = "Enter an absolute folder path."; return; }
      if (!fileOperationAllowed(a.batch, folder, a.on, true)) { this.askError = "Choose a different folder."; return; }
      setShared(REQUEST, { id: String(Date.now()) + Math.random(), ...a, action: "move-to-yes", value: folder });
      closeOverlay(props().overlay);
      return;
    }
    const value = this.text.trim();
    if (!validName(value)) { this.askError = T().badName; return; }
    const action = { zip:"zip-yes","new-file": "create-file", "new-folder": "create-folder", rename: "rename-yes" }[a.kind];
    setShared(REQUEST, { id: `${Date.now()}-${Math.random()}`, action, ...a, value });
    closeOverlay(props().overlay);
  }

  ask(t) {
    const a = props().ask;
    const title = a.kind==="zip"?"ZIP으로 압축  ·  "+a.batch.items.length+"개 항목":a.kind === "move-to" ? "다른 폴더로 이동"
      : a.kind === "rename" ? T().renameTitle(a.name) : a.kind === "new-file" ? T().newFileTitle : T().newFolderTitle;
    const where = a.on ? `${a.on}:${a.folder}` : a.folder.replace(home(), "~");
    const button = (id, label, primary, act) => h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1()
      .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .text_size(12.5).cursor_pointer().hover(s => s.opacity(0.88)).on_click(act).child(label);
    return v_flex().id("files-ask").track_focus(this.handle).size_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
      .child(div().text_size(14).font_semibold().truncate().child(title))
      .child(div().pt(4).text_size(12).text_color(t.dim).truncate().child(T().in(where)))
      .child(div().pt(14).pb(6).text_size(11.5).text_color(t.dim).child(a.kind==="zip"?"ZIP 파일 이름 · 같은 이름은 번호를 붙여 보존합니다":a.kind === "move-to" ? "대상 폴더" : "이름"))
      .child(Input.new(this.input).h(36).px(10).rounded(9).border_1().border_color(this.askError ? t.ansi1 : t.accent).bg(t.background).text_size(12.8).text_color(t.foreground))
      .child(div().h(18).pt(4).text_size(11.5).text_color(t.ansi1).child(this.askError ?? ""))
      .child(h_flex().flex_1().items_end().justify_end().gap(8)
        .child(button("ask-cancel", T().cancel, false, () => closeOverlay(props().overlay)))
        .child(button("ask-ok", a.kind==="zip"?"압축":a.kind === "move-to" ? "이동" : a.kind === "rename" ? T().save : T().create, true, (_e, cx) => { this.submitAsk(); cx.notify(); })));
  }

  // "Delete …?" with the path and the machine; Enter deletes, Esc cancels.
  confirm(t) {
    const c = props().confirm, count=c.items.length;
    const names=c.items.map(item=>item.name);
    const summary=count>3?names.slice(0,3).join(", ")+" 외 "+(count-3)+"개":names.join(", ");
    const label=c.on?"영구 삭제":"휴지통으로 이동";
    const yes = () => {
      setShared(REQUEST, { id: `${Date.now()}-${Math.random()}`, action: "delete-yes", ...c });
      closeOverlay(props().overlay);
    };
    const button = (id, label, bg, fg, border, act) => h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1().border_color(border).bg(bg)
      .text_color(fg).cursor_pointer().hover(s => s.opacity(0.88)).on_click(act).child(label);
    return v_flex().id("files-confirm").track_focus(this.handle).size_full().min_h(0).p(18).gap(10).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "enter") yes();
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.stop_propagation();
      })
      .child(div().font_semibold().text_size(14).text_color(t.foreground).child("선택한 항목 "+count+"개를 "+label+"할까요?"))
      .child(div().text_size(12).text_color(t.muted).truncate().child((c.on?machineLabel(c.on)+" · ":"")+c.rootPath))
      .child(div().text_size(13).text_color(t.foreground).truncate().tooltip(names.slice(0,20).join("\n")).child(summary))
      .child(div().text_size(12).text_color(c.on?t.ansi1:t.dim).child(c.on?"원격 장비에서 삭제하며 되돌릴 수 없습니다.":"선택한 폴더 안의 파일도 함께 이동합니다."))
      .child(h_flex().flex_1().items_end().justify_end().gap(8)
        .child(button("no", T().cancel, t.popover, t.foreground, t.input, () => closeOverlay(props().overlay)))
        .child(button("yes", label, t.ansi1, t.background, t.ansi1, yes)));
  }

  select(path, dir) {
    this.selected = { path, dir };
    this.keys?.focus();
  }

  clickRow(entry,event,cx,orderedNames){
    if (this.skipFileClick) { this.skipFileClick = false; return; }
    this.focusedSide = "main";
    const modifiers=event?.modifiers;
    const range=!!modifiers?.shift,toggle=!!(modifiers?.control||modifiers?.platform);
    const state=selectRows(this.selection,this.anchor,entry.name,orderedNames,{range,toggle});
    this.selection=state.selection;this.anchor=state.anchor;this.cursor=entry.name;
    const single=this.selection.size===1?this.selectedEntries()[0]:null;
    this.selected=single?{path:single.name,dir:single.dir}:null;
    this.keys.focus();
    if(range||toggle){cx.notify();return;}
    if(entry.dir){if(this.preferences.oneClick||event?.click_count>=2)this.navigate(joinPath(this.root,entry.name),cx);}
    else if (event?.click_count >= 2) this.handoff(entry.name,cx) || this.show(entry.name,cx);
    cx.notify();
  }

  inputBox(state,t){
    return Input.new(state).w_full().h(25).px(7).rounded(5).border_1()
      .border_color(t.border).bg(t.background).text_size(11).text_color(t.foreground);
  }

  sortLabel(field,label){
    return label+(this.sortBy===field?(this.sortDirection===1?" ↑":" ↓"):"");
  }

  browserPane(t,dark){
    const selected=this.selectedEntries();
    const pane=v_flex().flex_1().h_full().min_w(0).min_h(0)
      .when(this.split,x=>x.child(barHeader(machineLabel(this.on)||"이 PC",this.navButton("files-split-download","← 내려받기","왼쪽 폴더로 복사",!!selected.length&&!!this.local.root&&!this.local.loading&&!this.error,(_e,cx)=>this.downloadSelected(cx),t),t)));
    pane.child(this.pathBar(t,this.measureColumns().available));
    if(this.file&&this.previewSide!=="local")return pane.child(this.preview(t));
    return pane.child(this.directoryView(t));
  }

  localPane(t,dark){
    const local=this.local,hidden=this.preferences.hidden,entries=sortedEntries(local.entries.filter(v=>hidden||(!v.hidden&&!v.name.startsWith("."))));
    const order=entries.map(entry=>entry.name);
    const canSend=entries.some(e=>local.selection.has(e.name))&&!!this.root&&!this.loading&&!this.error&&!local.loading;
    const page=Math.min(this.localPage,this.pageFor(entries.length-1));
    const rows=this.pageItems(entries,page).map(entry=>{
      const dropTarget = entry.dir && this.dragFile?.target?.side === "local" &&
        this.dragFile.target.path === joinPath(local.root, entry.name);
      return h_flex().id("local-file-"+entry.name).h(28).flex_none().px(8).gap(7).items_center().rounded(6)
      .hover(style=>style.bg(dropTarget ? t.accent : t.hover)).when(local.selection.has(entry.name),el=>el.bg(t.selected))
      .when(dropTarget,el=>el.bg(t.accent).text_color(t.accent_foreground))
      .cursor_pointer()
      .on_drop((e,cx)=>{cx.stop_propagation();this.dropAt(e.paths,entry.dir?joinPath(local.root,entry.name):local.root,null,cx)})
      .on_mouse_down("left",(event,cx)=>this.beginFileDrag("local",entry,event,cx))
      .on_mouse_move((event,cx)=>this.hoverFileDrop("local",entry,event,cx))
      .on_mouse_down("right",(event,cx)=>{
        cx.stop_propagation();
        this.focusedSide = "local";
        this.keys.focus();
        if (!local.selection.has(entry.name)) {
          local.selection = new Set([entry.name]); local.anchor = entry.name;
        }
        this.openMenu("local",entry,event,cx);
        cx.notify();
      })
      .on_click((event,cx)=>{
        if (this.skipFileClick) { this.skipFileClick = false; return; }
        this.focusedSide = "local";
        this.keys.focus();
        const range=!!event?.modifiers?.shift,toggle=!!event?.modifiers?.control;
        const next=selectRows(local.selection,local.anchor,entry.name,order,{range,toggle});
        local.selection=next.selection;local.anchor=next.anchor;
        if (entry.dir && !range && !toggle && (this.preferences.oneClick||event?.click_count>=2)) this.loadLocal(joinPath(local.root,entry.name),cx);
        else if (!entry.dir && event?.click_count >= 2 && !range && !toggle) this.show(entry.name,cx,"local");
        else cx.notify();
      })
      .child(image(icon(entry.name,entry.dir,false,dark)).size(16).flex_none())
      .child(div().flex_1().min_w(0).truncate().tooltip(entry.name).child(entry.name))
      .child(div().w(62).flex_none().text_size(10.5).text_color(t.dim).child(entry.dir?"—":bytesText(entry.size)));
    });
    const pane = v_flex().flex_1().h_full().min_w(0).min_h(0).border_r(1).border_color(t.border)
      .child(h_flex().h(29).flex_none().items_center().px(8).bg(t.surface)
        .child(div().flex_1().text_size(11).child("내 컴퓨터"))
        .child(this.navButton("files-split-upload","올리기 →","오른쪽 폴더로 복사",canSend,
          (_e,cx)=>this.uploadLocalSelection(cx),t)))
      .child(h_flex().gap(4).px(7).py(4).items_center()
        .child(this.navButton("files-local-up","↑","Local parent folder",!!local.root&&parentPath(local.root)!==local.root,
          (_e,cx)=>this.previewSide==="local"?this.closePreview(cx):this.loadLocal(parentPath(local.root),cx),t))
        .child(div().flex_1().min_w(0).child(this.inputBox(this.localPathInput,t))));
    if (this.file && this.previewSide === "local") return pane.child(this.preview(t));
    return pane.child(v_flex().id("files-local-list").flex_1().min_h(0).overflow_y_scrollbar().p(5)
        .on_mouse_down("left",(_event,cx)=>{this.focusedSide="local";local.selection.clear();local.anchor=null;this.keys.focus();cx.notify();})
        .on_mouse_down("right",(event,cx)=>{this.focusedSide="local";this.openMenu("local",null,event,cx);})
        .on_mouse_move((event,cx)=>this.hoverFileDrop("local",null,event,cx))
        .when(!!local.error||local.loading||!entries.length,el=>el.child(div().p(7).text_size(11).text_color(t.dim)
          .child(local.error||(local.loading?"불러오는 중…":"빈 폴더입니다"))))
        .on_drop((e,cx)=>{if(local.root)this.dropAt(e.paths,local.root,null,cx)})
        .children(rows)).when(this.pageFor(entries.length-1)>0,x=>x.child(this.pager(entries.length,page,true)));
  }

  navButton(id,label,tip,enabled,action,t,active=false){
    return div().id(id).h(25).px(7).flex_none().flex().items_center().rounded(5).text_size(11).text_color(enabled?t.foreground:t.dim)
      .when(active,el=>el.bg(t.selected).border_1().border_color(t.accent))
      .when(enabled,el=>el.cursor_pointer().hover(s=>s.bg(t.hover))).tooltip(tip)
      .on_click((event,cx)=>{if(enabled)action(event,cx);}).child(label);
  }

  render(cx) {
    if(props()?.collision)return this.conflictDialog(theme());
    if(props()?.places)return this.locations(theme(),true);
    if(props()?.sortPicker)return this.sortPicker(theme());
    if (props()?.downloadSettings) return this.downloadFolderDialog(theme());
    if (props()?.menu) return this.menu(theme());
    if (props()?.confirm) return this.confirm(theme());
    if (props()?.ask) return this.ask(theme());
    this.take(cx);
    if (!checking() && this.viewKey() !== this.context) this.refresh(cx);
    const t = theme(), dark = Boolean(settings().dark);
    const previewOpen=!!this.file;
    const width=this.size?.width??370;
    let view = v_flex().id("files").track_focus(this.keys).size_full().min_h(0);
    if (typeof view.on_window_mouse_move === "function" && typeof view.on_window_mouse_up === "function") {
      view = view.on_window_mouse_move((event,cx)=>this.trackFileDrag(event,cx))
        .on_window_mouse_up("left",(event,cx)=>this.releaseFileDrag(event,cx));
    }
    return view
      .on_key_down((e, cx) => {
        if(this.handleKeys(e,cx)){cx.stop_propagation();return;}
        if(this.editorsFocused.size)return;
        if (e.keystroke === "space" || e.keystroke === " ") {
          cx.stop_propagation();
          if (!e.is_held) this.togglePreview(cx);
          return;
        }
        if (e.keystroke === "enter" && !this.file) {
          const { items, rootPath } = this.fileBatch(this.focusedSide);
          if (items.length !== 1) return;
          cx.stop_propagation();
          if (!items[0].dir) this.togglePreview(cx);
          else if (this.focusedSide === "local") this.loadLocal(joinPath(rootPath, items[0].name), cx);
          else this.navigate(joinPath(rootPath, items[0].name), cx);
          return;
        }
        if (e.keystroke === "cmd-v" || e.keystroke === "ctrl-v") { cx.stop_propagation(); this.pasteKey(cx); }
        else if (["cmd-x","cmd-c"].includes(e.keystroke) || ["ctrl-x","ctrl-c"].includes(e.keystroke)) {
          const batch = this.fileBatch(this.focusedSide);
          if (!previewOpen && batch.items.length) {
            cx.stop_propagation();
            this.saveFileClipboard(batch, e.keystroke.endsWith("-x"), cx);
          }
        }
        else if (e.keystroke === "escape" && this.dragFile) { cx.stop_propagation(); this.dragFile=null; cx.notify(); }
        else if (e.keystroke === "escape" && this.selection.size) { cx.stop_propagation(); this.clearSelection(); cx.notify(); }
      })
      // Sizes arrive in window points; element sizes are given at zoom 1.
      .on_size_change((size, cx) => {
        const z = settings().zoom || 1, w = size.width / z, h = size.height / z;
        if (w !== this.size?.width || h !== this.size?.height) { this.size = { width: w, height: h }; cx.notify(); }
      })
      .rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(this.header(t,width))
      .when(!previewOpen,x=>x.child(this.commands(t,width)))
      .when(previewOpen,x=>x.child(h_flex().h(34).flex_none().px(10).items_center().gap(6)
        .child(image(icon(this.file,false,false,dark)).size(17).flex_none())
        .child(div().flex_1().min_w(0).truncate().text_size(12).child(this.file))
        .when(this.md!=null,r=>r.child(this.navButton("files-source",this.source?"미리보기":"원문","Markdown 보기 전환",true,(_e,cx)=>{this.source=!this.source;cx.notify()},t)))
        .when(this.previewSide==="local",r=>r.child(this.navButton("local-close","닫기","미리보기 닫기",true,(_e,cx)=>this.closePreview(cx),t)))))
      .child(this.body(t,dark))
      .child(this.statusBar(t))
      .when(this.queueOpen,el=>el.child(this.queuePanel(t)));
  }
}
