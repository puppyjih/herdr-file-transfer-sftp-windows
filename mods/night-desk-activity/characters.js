import { div } from "gpui-kit";

const INK = "#111427";
const BABY_COLORS = [
  { light: "#c9f6ff", mid: "#79bedf", shade: "#486b9b", trim: "#ffe59c" },
  { light: "#ffe0ed", mid: "#e499bc", shade: "#995d89", trim: "#a9efd3" },
  { light: "#d8f9dc", mid: "#95d5ad", shade: "#4f897b", trim: "#fff0a5" },
  { light: "#fff1c8", mid: "#f5bd71", shade: "#ae735f", trim: "#b7e6ff" },
  { light: "#e8dfff", mid: "#b2a0e7", shade: "#7462a8", trim: "#ffcba3" },
];
const ANIMALS = [
  {
    type: "rabbit", light: "#eddcff", mid: "#b69af0", shade: "#6b51ac", trim: "#a3f1ff", blush: "#ff9ec5",
    crown: ["..oo......oo..", ".ohho....ohho.", ".ohto....otho.", ".omto....otmo.", ".ommo....ommo.", "..omo....omo..", "..omoooooomo.."],
  },
  {
    type: "panda", light: "#fff0db", mid: "#dcdfed", shade: "#43466e", trim: "#a7e6b0", blush: "#ffa7c0",
    crown: ["..............", "..............", "...oo....oo...", "..osso..osso..", "..ossoooosso..", "...ommmmmmo...", "..ohhhhhhhho.."],
  },
  {
    type: "fox", light: "#ffe6bb", mid: "#ec9d56", shade: "#ae584a", trim: "#a6eeff", blush: "#ff9ba3",
    crown: [".oo........oo.", ".omo......omo.", ".omto....otmo.", ".omhto..othmo.", ".ommho..ohmmo.", "..ommooommmo..", "..ommmmmmmmo.."],
  },
  {
    type: "penguin", light: "#dff7ff", mid: "#849be0", shade: "#465280", trim: "#ffe174", blush: "#ffadd1",
    crown: ["..............", ".......o......", "......oso.....", ".....osso.....", "....ossssso...", "...ossmmssso..", "..ossmmmmssso."],
  },
  {
    type: "frog", light: "#e4ffbd", mid: "#90d780", shade: "#509b70", trim: "#ffe17d", blush: "#ffabb9",
    crown: ["..............", "..............", "...oo....oo...", "..ohho..ohho..", "..ohhoooohho..", "..ommmmmmmmo..", ".ommmmmmmmmmo."],
  },
  {
    type: "lion", light: "#ffeda8", mid: "#efb86a", shade: "#b56a68", trim: "#a9e6ff", blush: "#ff9eab",
    crown: ["..............", "...oo....oo...", "..ohmo..omho..", ".osmmsoosmmso.", ".osssssssssso.", "osssssssssssso", "osssmmmmmmssso"],
  },
  {
    type: "koala", light: "#f4ebf6", mid: "#afafcf", shade: "#65719f", trim: "#aef2cf", blush: "#f3accb",
    crown: ["..............", "..............", ".ooo......ooo.", "omhto....othmo", "omhto....othmo", "ommoooooooommo", ".ommmmmmmmmmo."],
  },
  {
    type: "giraffe", light: "#ffedb3", mid: "#f5bc69", shade: "#af6b53", trim: "#c5b0fb", blush: "#f9a0ac",
    crown: ["...oo....oo...", "...oso..oso...", "....m....m....", ".oo.m....m.oo.", ".omto....otmo.", "..ommmoommmo..", "..ommssmsmmo.."],
  },
];

const ANIMAL_COUNT = ANIMALS.length;

export function animalIndex(address) {
  const terminal = address.match(/(?:^|:)t([\da-z]+)$/i);
  if (terminal) return parseInt(terminal[1], 36) % ANIMAL_COUNT;
  let hash = 0;
  for (const char of address) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return hash % ANIMAL_COUNT;
}

// Use the address as a preference. Retain existing pets before letting new
// tasks claim their preferred animal, regardless of status or desk position.
export function assignAnimals(previous, addresses, visible, lastVisible = new Set()) {
  const result = new Map();
  const counts = Array(ANIMAL_COUNT).fill(0);
  const ids = [...new Set(addresses)].sort((a,b) =>
    Number(lastVisible.has(b)) - Number(lastVisible.has(a)) ||
    Number(a.includes("/")) - Number(b.includes("/")) || a.localeCompare(b));
  const shown = ids.filter(id => visible.has(id));
  const hidden = ids.filter(id => !visible.has(id));
  function allocate(group) {
    // With N tasks, each pet gets floor(N / 8) uses, and N % 8 pets
    // get one extra. Reserve old assignments within that budget first.
    const total = result.size + group.length;
    const base = Math.floor(total / ANIMAL_COUNT);
    let extra = total % ANIMAL_COUNT - counts.filter(n => n > base).length;
    function take(id, index) {
      if (!Number.isInteger(index) || index < 0 || index >= ANIMAL_COUNT) return;
      if (counts[index] > base || (counts[index] === base && !extra)) return;
      if (counts[index] === base) extra--;
      result.set(id, index);
      counts[index]++;
    }
    for (const id of group) {
      take(id, previous[id]);
    }
    for (const id of group) {
      if (!result.has(id)) take(id, animalIndex(id));
    }
    for (const id of group) {
      if (!result.has(id)) take(id, counts.indexOf(Math.min(...counts)));
    }
  }
  // When there are more agents than designs, idle agents outside the
  // current view must not consume a design needed by a visible desk.
  if (ids.length <= ANIMAL_COUNT) allocate([...shown, ...hidden]);
  else {
    allocate(shown);
    allocate(hidden);
  }
  return Object.fromEntries(result);
}

// Each letter is a pixel. Adjacent pixels of the same color are one rectangle.
function drawGrid(grid, x, y, colors, rect) {
  const parts = [];
  grid.forEach((row, at) => {
    let start = 0;
    while (start < row.length) {
      const key = row[start];
      let end = start + 1;
      while (row[end] === key && end < row.length) end++;
      if (colors[key]) parts.push(rect(x + start, y + at, end - start, 1, colors[key]));
      start = end;
    }
  });
  return parts;
}

function drawHead(palette, rect) {
  const { type } = palette;
  const head = drawGrid(palette.crown, 8, 1, {
    o: INK, m: palette.mid, h: palette.light, t: palette.blush, s: palette.shade,
  }, rect);
  if (type === "lion") {
    head.push(rect(6, 8, 18, 11, palette.shade), rect(7, 18, 16, 2, palette.shade));
  }
  head.push(
    // Rounded face, rim light and lower cheek shading.
    rect(9, 7, 12, 13, INK), rect(7, 9, 16, 9, INK),
    rect(9, 9, 12, 2, palette.light), rect(8, 11, 14, 6, palette.mid),
    rect(10, 17, 10, 2, palette.shade), rect(9, 13, 12, 4, palette.light),
    rect(9, 15, 2, 1, palette.blush), rect(19, 15, 2, 1, palette.blush),
    rect(14, 16, 2, 1, "#5a4269"),
  );
  if (type === "panda") {
    head.push(rect(10, 11, 4, 4, palette.shade), rect(16, 11, 4, 4, palette.shade));
  }
  head.push(rect(11, 12, 2, 3, INK), rect(17, 12, 2, 3, INK),
    rect(11, 12, 1, 1, "#fff8f7"), rect(17, 12, 1, 1, "#fff8f7"));
  if (type === "penguin") {
    head.push(rect(13, 15, 4, 1, "#ffbf61"), rect(14, 16, 2, 1, "#ef9851"));
  } else if (type === "koala") {
    head.push(rect(14, 12, 2, 4, palette.shade), rect(14, 13, 1, 1, "#e5e0ef"));
  } else if (type === "giraffe") {
    head.push(rect(9, 10, 2, 1, palette.shade), rect(18, 10, 2, 1, palette.shade), rect(14, 8, 2, 2, palette.shade));
  } else if (type === "fox") {
    head.push(rect(8, 15, 2, 1, "#fff0dc"), rect(20, 15, 2, 1, "#fff0dc"));
  }
  return head;
}

export function portraitPixels(index) {
  return drawHead(ANIMALS[index], (x, y, width, height, ink) => [x - 5, y, width, height, ink]);
}

export function character(address, { scale = 3, baby = null, action = "", index } = {}) {
  const animal = ANIMALS[index] ?? ANIMALS[animalIndex(address)];
  const palette = baby === null ? animal : { ...animal, ...BABY_COLORS[baby % BABY_COLORS.length] };
  const rect = (x, y, w, h, ink) => div().absolute().left(x * scale).top(y * scale)
    .w(w * scale).h(h * scale).bg(ink);
  const parts = [
    // Wide floor shadow and stool.
    rect(4, 29, 22, 2, "#14172b"), rect(7, 28, 17, 4, "#14172b"),
    rect(11, 18, 9, 10, INK), rect(12, 19, 7, 7, "#4c4669"),
    rect(13, 20, 5, 6, palette.shade), rect(14, 21, 3, 3, palette.trim),
    rect(16, 22, 1, 1, "#fff5d5"),
  ];
  parts.push(...drawHead(palette, rect));

  parts.push(
    // Legs and the colorful edge of the miniature desk.
    rect(5, 24, 3, 5, INK), rect(23, 24, 3, 5, INK),
    rect(6, 25, 1, 4, "#675477"), rect(24, 25, 1, 4, "#675477"),
    rect(4, 22, 23, 4, INK), rect(5, 22, 21, 1, "#c0aaca"),
    rect(5, 23, 21, 2, "#82618a"), rect(6, 24, 19, 1, "#5f496f"),
    rect(10, 22, 3, 2, palette.shade), rect(11, 22, 2, 1, palette.light),
    rect(18, 22, 3, 2, palette.shade), rect(18, 22, 2, 1, palette.light),
  );

  const sprite = (x, y, w, h, parts) => div().absolute().left(x*scale).top(y*scale)
    .w(w*scale).h(h*scale).children(parts);
  // All work modes share the same desk and display. Only the hands or the
  // small reading lens move, by one pixel each way.
  const coding = action === "coding", reading = action === "reading";
  parts.push(rect(9,18,12,7,INK), rect(10,19,10,5,"#273654"),
    rect(11,19,5,1,"#89abcd"), rect(12,21,6,1,coding?"#8bd5c2":"#7a96b9"),
    rect(11,23,4,1,"#7c719f"), rect(9,24,12,1,"#adadcc"));
  if(coding) {
    parts.push(rect(17,19,2,1,"#f4b3b6"),rect(16,23,2,1,"#a2d7cc"));
    for (const x of [7,20]) {
      const from=x===7?21:22;
      parts.push(sprite(x,from,3,2,[rect(0,0,3,2,palette.shade),rect(0,0,2,1,palette.light)])
        .loop("top",{from:from*scale,to:(43-from)*scale,period:1340,easing:"ease-in-out"}));
    }
  } else if(reading) {
    const lens=drawGrid([".ooo...","obwbo..","owbbo..","obbbo..",".oooo..",".....o.","......o"],0,0,
      {o:"#e7bb83",b:"#426084",w:"#b7ebec"},rect);
    parts.push(sprite(16,18,7,7,lens)
      .loop("left",{from:15*scale,to:17*scale,period:4200,easing:"ease-in-out"}));
  }
  if(action==="blocked") {
    parts.push(sprite(10,-1,10,11,drawGrid(["..oooooo..",".ohhhhhho.","oyyywwyyyo","oyyywwyyyo",
      "oyyywwyyyo","oyyywwyyyo","oyyyyyyyyo","oyyywwyyyo",".oyyyyyyo.","..ooyyoo..","....oo...."],0,0,
      {o:INK,h:"#fff6b9",y:"#ffb643",w:"#451627"},rect)));
  }

  return div().relative().flex_none().w(30 * scale).h(32 * scale).children(parts);
}
