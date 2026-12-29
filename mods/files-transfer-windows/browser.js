// Explorer navigation and ordering additions, 2026-11-17. Apache-2.0.
export function browserPath(path) {
  const value=String(path??"").replace(/\\/g,"/");
  if(/^\/$/.test(value))return "/";
  if(/^[A-Za-z]:\/*$/.test(value))return value.slice(0,2)+"/";
  return value.replace(/\/+$/,"");
}
export function parentPath(path) {
  const value=browserPath(path);
  if(!value||value==="/"||/^[A-Za-z]:\/$/.test(value)||/^\/\/[^/]+\/[^/]+$/.test(value))return value;
  const cut=value.lastIndexOf("/");
  return cut<0?value:browserPath(value.slice(0,cut)||"/");
}
export const joinPath=(root,name)=>`${browserPath(root).replace(/\/$/,"")}/${name}`;
export const sameMachine = (left, right) => (left ?? null) === (right ?? null);
function comparedPath(path) {
  const value = browserPath(path);
  return /^(?:[A-Za-z]:\/|\/\/)/.test(value) ? value.toLowerCase() : value;
}
export function fileOperationAllowed(batch, destination, on, move) {
  if (!batch?.rootPath || !batch.items?.length || !destination) return false;
  if (/[\x00-\x1f]/.test(batch.rootPath + destination) || batch.items.some(item =>
    !item.name || item.name === "." || item.name === ".." || /[/\\\x00-\x1f]/.test(item.name))) return false;
  if (!sameMachine(batch.on, on)) return !move && (!batch.on || !on);
  const target = comparedPath(destination);
  if (move && target === comparedPath(batch.rootPath)) return false;
  return !batch.items.some(item => {
    if (!item.dir) return false;
    const from = comparedPath(joinPath(batch.rootPath, item.name));
    return target === from || target.startsWith(from + "/");
  });
}
export function folderAddress(text, windows) {
  const path=text.trim();
  if(/[\x00-\x1f]/.test(path))return null;
  if(windows){
    const normalized=path.replace(/\\/g,"/");
    return /^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+)/.test(normalized)?browserPath(normalized):null;
  }
  return path.startsWith("/")?browserPath(path):null;
}

export function sortedEntries(entries, field="name", direction=1) {
  const name=(a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:"base"});
  return [...entries].sort((a,b)=>{
    const folderOrder=Number(b.dir)-Number(a.dir);
    if(folderOrder)return folderOrder;
    if (field === "type") return kind(a).localeCompare(kind(b))*direction || name(a,b);
    if(field==="mtime" || field==="size"){
      const validA=Number.isFinite(a[field]),validB=Number.isFinite(b[field]);
      if(validA!==validB)return validA?-1:1;
      if(validA&&a[field]!==b[field])return (a[field]-b[field])*direction;
      return name(a,b);
    }
    return name(a,b)*direction;
  });
}

export function matchesName(name, query) {
  const term=query.trim().toLowerCase();
  const value=name.toLowerCase();
  if(!term.includes("*")&&!term.includes("?"))return value.includes(term);
  // Wildcards match the whole name. Backtrack only to the most recent star.
  let i=0,j=0,star=-1,matched=0;
  while(i<value.length){
    if(term[j]==="?" || term[j]===value[i]){i++;j++;}
    else if(term[j]==="*"){star=j++;matched=i;}
    else if(star>=0){j=star+1;i=++matched;}
    else return false;
  }
  while(term[j]==="*")j++;
  return j===term.length;
}

export function selectRows(selection, anchor, name, orderedNames, {toggle=false, range=false}={}) {
  const next=new Set(selection);
  if(range && orderedNames.includes(anchor)){
    const first=orderedNames.indexOf(anchor), last=orderedNames.indexOf(name);
    for(const item of orderedNames.slice(Math.min(first,last),Math.max(first,last)+1))next.add(item);
    return {selection:next,anchor};
  }
  if(toggle){
    if(next.has(name))next.delete(name);else next.add(name);
    return {selection:next,anchor:name};
  }
  return {selection:new Set([name]),anchor:name};
}
export function modifiedLabel(stamp) {
  if(!Number.isFinite(stamp))return "—";
  const date=new Date(stamp),pad=n=>String(n).padStart(2,"0");
  if(!Number.isFinite(date.getTime()))return "—";
  return `${String(date.getFullYear()).slice(-2)}-${pad(date.getMonth()+1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function trail(path) {
  const value = browserPath(path);
  if (!value) return [];
  const root = value.match(/^\/\/[^/]+\/[^/]+|^[a-z]:\/|^\//i)?.[0] ?? "";
  const rows = root ? [{ path:root, name:root.replace(/:\/$/,":") }] : [];
  let parent = root;
  for (const name of value.slice(root.length).split("/").filter(Boolean)) {
    parent = joinPath(parent,name);
    rows.push({name,path:parent});
  }
  return rows;
}

export function kind(entry) {
  if (entry.dir) return "파일 폴더";
  const dot = entry.name.lastIndexOf(".");
  if (dot <= 0 || dot === entry.name.length-1) return "파일";
  const ext = entry.name.slice(dot+1).toUpperCase();
  return ext==="ZIP" ? "ZIP 압축 파일" : ext+" 파일";
}

export function recordPath(values, path, limit=60) {
  if (path && path!==values[values.length-1]) values.push(path);
  if (values.length>limit) values.shift();
}
