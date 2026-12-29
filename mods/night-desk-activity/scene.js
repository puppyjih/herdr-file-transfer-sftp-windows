import { div } from "gpui-kit";

const U = 4;
const snap = (v) => Math.round(v / U) * U;
const r = (x, y, w, h, c) => div().absolute().left(x).top(y).w(w).h(h).bg(c);
const rnd = (i) => { const v = Math.sin(i * 12.9898 + 78.233) * 43758.5453; return v - Math.floor(v); };

function ellipse(cx, cy, rx, ry, c) {
  const out = [];
  for (let dy = -ry; dy < ry; dy += U) {
    const half = snap(rx * Math.sqrt(Math.max(0, 1 - ((dy + U / 2) / ry) ** 2)));
    if (half > 0) out.push(r(cx - half, cy + dy, half * 2, U, c));
  }
  return out;
}

// Static workstation. Its lights and monitor do not flash when agents update.
function ledWall(x,w,base) {
  const out=[], rack=w<64?w-4:22, rackH=60;
  const box=(dx,dy,b,h,c)=>out.push(r(x+dx,base+dy,b,h,c));
  box(0,-rackH,rack,rackH,"#17152c");
  box(2,-rackH+2,rack-4,rackH-4,"#393657");
  for(let i=0;i<5;i++){
    const y=-rackH+6+i*10;
    box(4,y,rack-8,8,"#211e38");box(6,y+2,2,2,i===2?"#eaa66d":"#72bcb7");
    box(10,y+2,rack-16,2,"#4a4869");
  }
  if (w<64) return out;
  const desk=w-rack-2, dx=rack+2, mx=dx+4, mw=desk-10;
  box(dx,-17,desk,3,"#c2897a");box(dx,-14,desk,2,"#6e4d62");
  box(dx+2,-12,3,12,"#241a31");box(dx+desk-6,-12,3,12,"#241a31");
  box(mx+Math.floor(mw/2)-2,-24,4,7,"#231932");
  box(mx,-48,mw,26,"#18152c");box(mx+2,-46,mw-4,22,"#27304d");
  box(mx+4,-44,mw-8,2,"#43517b");
  for(let i=0;i<3;i++){
    box(mx+4+i*2,-39+4*i,Math.max(2,mw-14-i*2),2,["#7596bd","#b98ea9","#7ba9a4"][i]);
  }
  box(dx+3,-19,Math.floor(desk*.53),2,"#827897");
  box(dx+desk-7,-23,5,6,"#e8b787");box(dx+desk-2,-22,2,3,"#b88478");
  return out;
}


// The wall is laid out in 2px tiles. The room grows sideways with the rail.
// These tones follow the office clock without changing the terminal colors.
export const yHorizon = H => Math.round(Math.min(208, Math.max(100,H*.32))/2)*2;
const LIGHT = {
  Morning:{ wall:"#514265",
    sky:["#6064ae","#837dd5","#b09ce4","#efacc2","#ffc89f","#ffe8b3"], far:"#b080a3", mid:"#785f99", near:"#4d487a" },
  Day:{ wall:"#37355b",
    sky:["#435aba","#547bd6","#6ea5ec","#90c9f0","#bfdff2","#ffe5c5"], far:"#839bd0", mid:"#586ea8", near:"#42487c" },
  Sunset:{ wall:"#4a2c50",
    sky:["#584496","#975da0","#d97596","#ff987b","#ffb870","#ffdc92"], far:"#bf657f", mid:"#84426f", near:"#4d305d" },
  Night:{ wall:"#252441",
    sky:["#12143f","#1d2059","#2e3374","#4e478d","#8160a4","#cd82ac"], far:"#584883", mid:"#393466", near:"#202247" }
};
const ink="#151329", edge="#251a33";
const round = Math.round;

// Short boards recede towards the wall. The seed belongs to the plank, never
// to the active agent, the time or the order in which the view redraws.
function walnutFloor(tile, W, H, Y, wx, ww, sections, shift) {
  const tones = ["#664346","#684748","#604047","#6b4848","#654448"];
  const depth = H-Y;
  tile(0,Y,W,depth,"#482f39");
  for (let y=Y,row=0; y<H; row++) {
    const course = Math.min(19,11+Math.floor(row*.8));
    const height = Math.min(course,H-y);
    const length = 57+course*2;
    let x = -Math.floor(rnd(row+320)*length);
    for (let n=0; x<W; n++) {
      const seed = 431+row*83+n*11;
      const width = length+Math.floor(rnd(seed)*20);
      tile(x,y,width-1,height-1,tones[Math.floor(rnd(seed+1)*tones.length)]);
      if (height>2) tile(x,y,width-1,1,"#ffc99e16");
      if (height>7) {
        // Fine, broken grain and a few knots inset from the ends.
        const a=x+5+Math.floor(rnd(seed+2)*(width-34));
        const b=y+3+Math.floor(rnd(seed+3)*(height-7));
        tile(a,b,13,1,"#29172e38");
        tile(a+15,b-1,6,1,"#29172e2a");
        tile(a+4,b+1,8,1,"#ffc39612");
        const grainY = y + (b-y>height/2 ? 3 : height-4);
        const start = x + (a-x>width/2 ? 3 : Math.floor(width*.45));
        tile(start,grainY,24,1,"#ffc58c12");
        tile(start+18,grainY-1,13,1,"#ffc58c13");
        tile(start+29,grainY-2,6,1,"#26112624");
        tile(x+2,y+height-3,8+Math.floor(rnd(seed+6)*11),1,"#26112622");
        if (rnd(seed+4)>.69) {
          tile(a+13,b,4,2,"#311c333c");
          tile(a+11,b+2,8,1,"#29172e2a");
          tile(a+19,b+1,6,1,"#29172e26");
        }
      }
      x+=width;
    }
    // A cool shadow gradually covers the boards away from the window.
    const alpha=round(36+106*(y-Y)/depth).toString(16).padStart(2,"0");
    tile(0,y,W,height,"#17142c"+alpha);
    y+=course;
  }
  // A fixed, stepped reflection follows the mullions. No animated lighting.
  const light={Morning:"#ffbe88",Day:"#ffdfb0",Sunset:"#ffa268",Night:"#adbeff"}[shift] || "#adbeff";
  const span=Math.min(90,Math.floor(depth*.58));
  for (let dy=0; dy<span; dy+=4) {
    if (dy===32) continue;
    const k=dy/span;
    const alpha=round((shift==="Night"?16:34)*(1-k)).toString(16).padStart(2,"0");
    for (let i=0;i<sections;i++) {
      const dx=wx+round(ww*i/sections)+round(dy*.45);
      tile(dx+1,Y+dy,Math.min(W-dx-1,Math.floor(ww/sections)-2),4,light+alpha);
    }
  }
  tile(0,Y,W,2,"#2113279c");
  tile(0,Y+2,W,3,"#21132745");
}

export function scene(width, height, shift="Night", date=new Date()) {
  const p = LIGHT[shift] || LIGHT.Night, night = shift==="Night";
  const W = Math.ceil(width/2), H = Math.ceil(height/2), Y = yHorizon(height)/2, base = Y-4;
  const parts=[];
  const tile = (x,y,w,h,c)=>{
    if (w>0 && h>0) parts.push(r(2*round(x),2*round(y),2*round(w),2*round(h),c));
  };
  function stamp(x,y,rows,palette) {
    rows.forEach((row,j)=>{
      for(let a=0,b; a<row.length; a=b){
        b=a+1;
        while(row[b]===row[a]) b++;
        if(palette[row[a]]) tile(x+a,y+j,b-a,1,palette[row[a]]);
      }
    });
  }
  function glow(x,y,w,h,color) {
    tile(x+3,y,w-6,h,color); tile(x,y+3,w,h-6,color);
  }
  // Wainscoting, dark joists, lit top edge.
  tile(0,0,W,H,ink); tile(1,1,W-2,Y-2,p.wall);
  for(let i=3;i<W-2;i+=9) tile(i,2,1,Y-4,"#22172e36");
  tile(0,0,W,4,edge); tile(0,4,W,1,"#926079"); tile(0,5,W,2,"#16122470");
  tile(0,base-13,W,13,"#33213e"); tile(0,base-14,W,1,"#995b68");
  for(let i=1;i<W;i+=9) tile(i,base-12,2,12,"#4e2f49");
  tile(0,base,W,3,"#24192f"); tile(0,base,W,1,"#895269");
  // The broad central window has three depths of skyline and backlit clouds.
  const wide=W>=94, rack=wide?Math.min(52,Math.floor(W*.31)):23;
  const wx=wide?14:5, right=W-rack-7, ww=right-wx;
  const top=10, sill=base-10, wh=sill-top;
  tile(wx-4,top-3,ww+8,wh+8,ink);
  tile(wx-3,top-2,ww+6,wh+4,"#976179");
  tile(wx-2,top-1,ww+4,wh+2,"#422c51");
  p.sky.forEach((c,i)=>tile(wx,top+Math.floor(i*wh/6),ww,Math.floor((i+1)*wh/6)-Math.floor(i*wh/6),c));
  const sun = wx+round(ww*.74), sy=top+round(wh*(shift==="Sunset" ? .43 : shift==="Morning" ? .37 : .25));
  if (ww>=24) {
    glow(sun-7,sy-7,15,15,night?"#c5caff0e":"#ffe5a814");
    stamp(sun-4,sy-4,night?["...xx....","..xx.....",".xxx.....",".xxx.....",".xxxx...x",".xxxxxxx.","..xxxxx..","...xxx..."]:
      ["...xxx...","..xxxxx..",".xxxxxxx.","xxxxxxxxx","xxxxxxxxx","xxxxxxxxx",".xxxxxxx.","..xxxxx..","...xxx..."],{x:night?"#fdf3cd":"#fff4ab"});
  }
  if(night) {
    for(let i=0;i<Math.floor(ww/4);i++){
      const x=wx+1+Math.floor(rnd(i)*Math.max(1,ww-3)),y=top+2+round(rnd(i+4)*wh*.35);
      tile(x,y,1,1,i%2?"#f7c2c4":"#d6f8ff");
      if(i%6===1) { tile(x-1,y,3,1,"#ffddb384"); tile(x,y-1,1,3,"#ffddb384"); }
    }
  } else {
    for (const [a,b,len] of [[.05,.22,.34],[.24,.4,.35],[.68,.48,.27]]) {
      const x=wx+round(ww*a),y=top+round(wh*b),l=round(ww*len);
      tile(x,y,l,2,"#fff9e5ce");tile(x+2,y-2,Math.max(2,l-6),2,"#fff9e5b0");
      tile(x+4,y-3,Math.max(2,l*.35),1,"#fff9e5a6");tile(x+3,y+2,l*.65,1,"#eed4ed9e");
    }
  }
  for(let k=0;k<3;k++) {
    let i=0;
    for(let x=wx;x<right;){
      const seed=(i++)+21*k, w=Math.min(right-x,4+Math.floor(rnd(seed)*7));
      const h=round(wh*(.39-k*.1+rnd(seed+7)*.22)),y=sill-h,c=[p.far,p.mid,p.near][k];
      tile(x,y,w,h,c);
      if(w>=5){
        tile(x+1,y-2,w-3,2,c);
        if(seed%4===1) {tile(x+2,y-5,1,4,c);tile(x+2,y-6,1,1,"#ffadb7");}
        tile(x,y,1,h,"#ffc9bb31");
        if(k>0) for(let j=2;j<w-1;j+=3) for(let dy=2;dy<h-1;dy+=4) {
          if (rnd(seed*12+j+dy)<.46) tile(x+j,y+dy,1,2,(seed+dy)%3===1?"#ffcc85":night?"#fc9594":"#a4d7ed");
        }
      }
      x+=w;
    }
  }
  for(let x=wx+3;x<right-3;x+=28) {
    tile(x,top+1,1,wh-1,"#fff9f521");tile(x+2,top+1,2,wh-1,"#fff9f510");
  }
  const sections=ww>88?4:ww>=44?3:2;
  for(let i=1;i<sections;i++) {
    const x=wx+round(i*ww/sections);
    tile(x-1,top,2,wh,edge); tile(x+1,top,1,wh,"#ffc7b250");
  }
  tile(wx,top+round(.61*wh),ww,2,edge);
  tile(wx,top+round(.61*wh)+2,ww,1,"#fbcbb07a");
  tile(wx-5,sill+1,ww+10,4,ink); tile(wx-5,sill+1,ww+10,1,"#ffb77d");tile(wx-4,sill+2,ww+8,1,"#9a5564");
  // Side drapes, folds and brass ties.
  for(let j=0;j<4;j++){
    const len=round(wh*(1-j*.225));
    tile(wx-4+2*j,top-2,2,len,["#512c55","#874061","#b65c71","#e6807c"][j]);
    tile(right+2-2*j,top-2,2,len,["#512c55","#874061","#b65c71","#e6807c"][j]);
  }
  tile(wx-4,top+round(wh*.52),6,2,"#f4ab73"); tile(right-2,top+round(wh*.52),6,2,"#f4ab73");
  // Warm pendant lights and hand-pixeled trailing vines.
  function pendant(x,y){
    tile(x,2,1,y-2,ink);
    glow(x-9,y-2,19,17,"#ffab5211"); glow(x-6,y,13,11,"#ffb3421d");
    stamp(x-5,y,["....ooo....","...ohhho...","..oabbbao..",".oabbbbbao.","ohhhhhhhhho","..yywwwyy..","....yyy...."],
      {o:edge,b:"#b7504b",a:"#eb8460",h:"#ffbc71",y:"#ffdc89",w:"#fff9d4"});
  }
  function vine(x,y,n){
    for(let i=0;i<n;i++){
      tile(x,y+3*i,1,4,"#24434b");const xx=x+(i%2?1:-3);
      tile(xx,y+3*i,3,2,i%3?"#327064":"#4c9472");tile(xx+1,y+3*i+2,2,1,"#24545b");
      tile(xx+1,y+3*i,1,1,"#a9d775");
    }
  }
  if (wide) { vine(5,4,7);vine(9,4,4);pendant(wx+7,10); }
  if(Y>=75 && wide) {
    const x=right+6,y=Math.min(31,base-49);
    tile(x,y,rack,3,ink);tile(x,y,rack,1,"#d2896b");
    for(let i=0;i<Math.min(6,Math.floor((rack-11)/3));i++){
      const h=6+round(rnd(i)*5);
      tile(x+2+i*3,y-h,2,h,["#82b8bb","#d67b6a","#dcaa71","#9180bd"][i%4]);
      tile(x+2+i*3,y-h+2,2,1,"#ffe9ba");
    }
    vine(W-5,y,4);pendant(W-10,7);
  }
  // The wall clock still tracks local time.
  if (wide && Y>=85) {
    const x=right+14,y=11;
    parts.push(...ellipse(x*2,y*2,10,10,ink),...ellipse(x*2,y*2,8,8,"#ffe2aa"));
    for(const [angle,len] of [[date.getMinutes()/60,3],[(date.getHours()+date.getMinutes()/60)/12,2]]) {
      for(let i=0;i<=len;i++)tile(x+i*Math.sin(angle*Math.PI*2),y-i*Math.cos(angle*Math.PI*2),1,1,"#523852");
    }
    tile(x,y,1,1,"#bd4950");
  }
  const pot=["........g......",".....g.glg.....","...gglgllg.....",".ggllgdgg...gg.",".gdlllgdg.ggllg","..gdgggsgglldg.","gggg..gsgddgg..","gdllgggsggg....",".ggdlgdsdgllgg.","...gggdsdglddg.",".....gdsdgggg..","..ooooooooooo..","..ohhhhhhhhho..","..oaaaaaaaaao..","...oabbaabao...","...oabbaabao...","...oaaaaaaao...","....ooooooo...."];
  stamp(wide?2:0,base-18,pot,{g:"#347269",d:"#204151",l:"#79c57c",s:"#ba9858",o:ink,h:"#ffbc7e",a:"#bb5c55",b:"#884154"});
  if(ww>42) {
    for(let i=0;i<3;i++) tile(right-15+(i%2)*2,sill-1-i*2,10,2,["#bb6173","#ffd790","#579eaf"][i]);
    tile(right-14,sill-4,8,1,"#fff0ba");
  }
  parts.push(...ledWall((W-rack-3)*2,rack*2,base*2));
  walnutFloor(tile,W,H,Y,wx,ww,sections,shift);
  return div().absolute().left(0).top(0).w(width).h(height).overflow_hidden().children(parts);
}
