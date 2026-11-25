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

function drawHead(palette, status, rect) {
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
  if (status === "idle") {
    head.push(rect(11, 13, 2, 1, INK), rect(17, 13, 2, 1, INK));
  } else if (status === "done") {
    head.push(rect(11, 13, 2, 1, INK), rect(10, 14, 1, 1, INK),
      rect(17, 13, 2, 1, INK), rect(19, 14, 1, 1, INK), rect(14, 16, 2, 1, "#ad6088"));
  } else {
    head.push(rect(11, 12, 2, 3, INK), rect(17, 12, 2, 3, INK),
      rect(11, 12, 1, 1, "#fff8f7"), rect(17, 12, 1, 1, "#fff8f7"));
  }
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
  return drawHead(ANIMALS[index], "working", (x, y, width, height, ink) => [x - 5, y, width, height, ink]);
}

export function character(address, status, color, scale = 3, baby = null) {
  const animal = ANIMALS[animalIndex(address)];
  const palette = baby === null ? animal : { ...animal, ...BABY_COLORS[baby % BABY_COLORS.length] };
  const rect = (x, y, w, h, ink) => div().absolute().left(x * scale).top(y * scale)
    .w(w * scale).h(h * scale).bg(ink);
  const glide = (part, property, from, to, period) => part.loop(property, {
    from: from * scale, to: to * scale, period, easing: "ease-in-out",
  });
  const parts = [
    // Wide floor shadow and stool.
    rect(4, 29, 22, 2, "#14172b"), rect(7, 28, 17, 4, "#14172b"),
    rect(11, 18, 9, 10, INK), rect(12, 19, 7, 7, "#4c4669"),
    rect(13, 20, 5, 6, palette.shade), rect(14, 21, 3, 3, palette.trim),
    rect(16, 22, 1, 1, "#fff5d5"),
  ];
  const head = drawHead(palette, status, rect);
  const face = div().absolute().left(0).top(0).w(30 * scale).h(21 * scale).children(head);
  if (status === "idle") glide(face, "top", 0, 1, 2000);
  if (status === "done") glide(face, "top", 0, -2, 760);
  parts.push(face);

  parts.push(
    // Legs and the colorful edge of the miniature desk.
    rect(5, 24, 3, 5, INK), rect(23, 24, 3, 5, INK),
    rect(6, 25, 1, 4, "#675477"), rect(24, 25, 1, 4, "#675477"),
    rect(4, 22, 23, 4, INK), rect(5, 22, 21, 1, "#c0aaca"),
    rect(5, 23, 21, 2, "#82618a"), rect(6, 24, 19, 1, "#5f496f"),
    rect(10, 22, 3, 2, palette.shade), rect(11, 22, 2, 1, palette.light),
    rect(18, 22, 3, 2, palette.shade), rect(18, 22, 2, 1, palette.light),
  );

  if (status === "working") {
    parts.push(glide(rect(11, 22, 2, 1, palette.light), "top", 21, 22, 360),
      glide(rect(19, 22, 2, 1, palette.light), "top", 22, 21, 470));
  }
  if (status === "working" || status === "blocked") {
    // A tiny open laptop, with a blue keyboard reflection.
    parts.push(rect(13, 19, 7, 5, INK), rect(14, 19, 5, 3, "#5b7291"),
      rect(15, 19, 3, 1, "#a5d4f8"), rect(15, 21, 3, 1, "#80dbdf"), rect(13, 23, 7, 1, "#d1e2ff"));
  } else {
    // A folded note on the table.
    parts.push(rect(14, 21, 6, 3, "#eee4ca"), rect(15, 21, 3, 1, "#7d9ec5"), rect(15, 22, 4, 1, "#a88baa"));
  }
  // Mug and one status accent each. Work uses one soft pulse.
  parts.push(rect(6, 19, 3, 3, INK), rect(7, 19, 2, 2, palette.trim), rect(9, 20, 1, 1, palette.trim));
  if (status === "done") {
    for (const [x, y, ink, period] of [[4, 6, "#ffd777", 850], [24, 7, "#ffabcf", 1010], [27, 11, "#a4e9ff", 1380], [7, 8, "#b2f3be", 1050]]) {
      parts.push(glide(rect(x, y, 1, 1, ink), "top", y, y - 4, period)
        .loop("opacity", { from: 1, to: 0.3, period }));
    }
    parts.push(rect(24, 4, 3, 1, "#ffe597"), rect(25, 3, 1, 3, "#ffe597"));
  } else if (status === "blocked") {
    parts.push(rect(25, 3, 1, 3, color), rect(25, 7, 1, 1, color));
  } else if (status === "working") {
    parts.push(rect(25, 5, 2, 2, color).loop("opacity", { from: 0.4, to: 1, period: 1050 }),
      rect(27, 4, 1, 1, "#b7f4ff"));
  } else {
    const z = div().absolute().left(24 * scale).top(9 * scale).w(4 * scale).h(4 * scale)
      .children([rect(0, 0, 3, 1, "#cfb9ff"), rect(1, 1, 1, 1, "#cfb9ff"), rect(0, 2, 3, 1, "#cfb9ff")]);
    parts.push(glide(z, "top", 9, 4, 1900).loop("opacity", { from: 1, to: 0.25, period: 1900 }));
  }
  return div().relative().flex_none().w(30 * scale).h(32 * scale).children(parts);
}
