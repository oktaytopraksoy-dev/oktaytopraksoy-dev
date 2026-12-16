// Draws every profile card as an animated SVG (light + dark) into profile/cards/ and writes README.md.
// Edit profile/config.json, not this file, to change what the cards say.
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import * as icons from "simple-icons";
import subsetFont from "subset-font";

const DIR = new URL("./", import.meta.url);
const ROOT = new URL("../", DIR);
const config = JSON.parse(await readFile(new URL("config.json", DIR), "utf8"));

// ---------- data ----------

let data;
let sample = false;
try {
  data = JSON.parse(await readFile(new URL("data/github.json", DIR), "utf8"));
} catch {
  data = sampleData();
  sample = true;
}

function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const seedOf = (s) => createHash("sha1").update(String(s)).digest().readUInt32LE(0);

function sampleData() {
  const rnd = mulberry32(7);
  const end = new Date();
  end.setUTCHours(0, 0, 0, 0);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 364 - end.getUTCDay());
  const days = [];
  for (const d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const count = rnd() < 0.4 ? 0 : Math.floor(rnd() * 12);
    days.push({ date: d.toISOString().slice(0, 10), count });
  }
  for (let i = 220; i < 244 && i < days.length; i++) days[i].count ||= 1 + Math.floor(rnd() * 8);
  for (const d of days) d.level = d.count === 0 ? 0 : d.count < 3 ? 1 : d.count < 6 ? 2 : d.count < 9 ? 3 : 4;
  return {
    stats: { commits: 412, prs: 28, issues: 9, stars: 3, repos: 7, followers: 5 },
    languages: { JavaScript: 62000, TypeScript: 31000, HTML: 15000, CSS: 12000, Swift: 9000, SCSS: 4000 },
    calendar: { total: days.reduce((s, d) => s + d.count, 0), days },
  };
}

function streaks(days) {
  let longest = { start: 0, end: -1, len: 0 };
  let run = null;
  days.forEach((d, i) => {
    if (d.count > 0) {
      run ??= { start: i, len: 0 };
      run.len++;
      if (run.len > longest.len) longest = { start: run.start, end: i, len: run.len };
    } else run = null;
  });
  let i = days.length - 1;
  if (i >= 0 && days[i].count === 0) i--; // today not done yet still counts as a streak
  const end = i;
  while (i >= 0 && days[i].count > 0) i--;
  return { longest, current: { start: i + 1, end, len: end - i } };
}

// ---------- look ----------

function ramp(colors, n) {
  const rgb = colors.map((c) => [1, 3, 5].map((o) => Number.parseInt(c.slice(o, o + 2), 16)));
  return Array.from({ length: n }, (_, i) => {
    const t = (i / (n - 1)) * (rgb.length - 1);
    const a = rgb[Math.floor(t)];
    const b = rgb[Math.min(Math.ceil(t), rgb.length - 1)];
    const f = t - Math.floor(t);
    return `#${a.map((v, k) => Math.round(v + (b[k] - v) * f).toString(16).padStart(2, "0")).join("")}`;
  });
}

const THEMES = {
  light: {
    bg: "#FBF3EC", border: "#EAD3CC", text: "#1E0B0C", muted: "#7A5E5A",
    sq: ["#F1E2DD", "#F7C6BF", "#F08A80", "#E1141A", "#9A0B10"],
    hi: "#E1141A", sweep: "#FFFFFF", sweepOpacity: 0.55,
  },
  dark: {
    bg: "#140A0B", border: "#2E1A1C", text: "#FBF3EC", muted: "#A98F8B",
    sq: ["#24100F", "#5A0D12", "#9A1218", "#E1141A", "#FF5A5E"],
    hi: "#FF5A5E", sweep: "#FFFFFF", sweepOpacity: 0.3,
  },
};
for (const T of Object.values(THEMES)) {
  T.face = ramp(T.sq.slice(1), 7);
  T.lang = [T.sq[4], T.sq[3], T.sq[2], T.sq[1], T.muted, T.text];
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fmt = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(n));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (s) => new Date(`${s}T00:00:00Z`);
const short = (s) => `${MONTHS[day(s).getUTCMonth()]} ${day(s).getUTCDate()}`;
const range = (a, b) => (a === b ? short(a) : `${short(a)} - ${short(b)}, ${day(b).getUTCFullYear()}`);

function wrapText(s, max) {
  const lines = [""];
  for (const w of s.split(" ")) {
    const cur = lines[lines.length - 1];
    if (cur && `${cur} ${w}`.length > max) lines.push(w);
    else lines[lines.length - 1] = cur ? `${cur} ${w}` : w;
  }
  return lines;
}

// ---------- animation ----------
// Every element loops on the same cycle. A ripple delay d shifts it; the delay is
// negative so the loop is already running at load. Keep d inside each keyframe's
// hidden tail (the % after it clears) or the element blinks early.
class Anim {
  constructor(D) {
    this.D = D;
    this.kf = new Map();
    this.rules = new Map();
  }
  frames(name, body) {
    this.kf.set(name, body);
    return this;
  }
  cls(name, d = 0, ease = "cubic-bezier(.2,.8,.2,1)") {
    const q = Math.round(d * 50);
    const key = `${name}-${q}`;
    if (!this.rules.has(key)) {
      this.rules.set(key, `.${key}{animation:${name} ${this.D}s ${ease} ${(q / 50 - this.D).toFixed(2)}s infinite}`);
    }
    return `a ${key}`;
  }
  css() {
    return [...this.kf].map(([n, b]) => `@keyframes ${n}{${b}}`).join("") + [...this.rules.values()].join("");
  }
}
const POP = (at, hs, he) =>
  `0%,${at}%{opacity:0;transform:scale(.3)}${at + 3}%{opacity:1;transform:scale(1.12)}${at + 5}%,${hs}%{opacity:1;transform:scale(1)}${he}%,100%{opacity:0;transform:scale(.3)}`;
const FADE = (at, hs, he, move = "translateY(6px)") =>
  `0%,${at}%{opacity:0;transform:${move}}${at + 4}%,${hs}%{opacity:1;transform:none}${he}%,100%{opacity:0;transform:${move}}`;
const FILL = (at, from, to, hs, he) => `0%,${at}%{fill:${from}}${at + 3}%,${hs}%{fill:${to}}${he}%,100%{fill:${from}}`;

// ---------- font ----------

const RANGES = {
  latin: "U+0000-00FF,U+0131,U+0152-0153,U+2000-206F",
  "latin-ext": "U+0100-0130,U+0132-0151,U+0154-024F,U+1E00-1EFF",
};
const isLatin = (c) => {
  const n = c.codePointAt(0);
  return n <= 0xff || n === 0x131 || n === 0x152 || n === 0x153 || (n >= 0x2000 && n <= 0x206f);
};
const fontFiles = new Map();
async function fontFile(subset, weight) {
  const key = `${subset}-${weight}`;
  if (!fontFiles.has(key)) {
    const url = new URL(`node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-${subset}-${weight}-normal.woff2`, ROOT);
    fontFiles.set(key, await readFile(url));
  }
  return fontFiles.get(key);
}
async function fontCss(text) {
  const unique = [...new Set(text)];
  let css = "";
  for (const subset of ["latin", "latin-ext"]) {
    const chars = unique.filter((c) => isLatin(c) === (subset === "latin")).join("");
    if (!chars.trim()) continue;
    for (const weight of [400, 700]) {
      const buf = await subsetFont(await fontFile(subset, weight), chars, { targetFormat: "woff2" });
      css += `@font-face{font-family:JBM;font-weight:${weight};src:url(data:font/woff2;base64,${buf.toString("base64")}) format("woff2");unicode-range:${RANGES[subset]}}`;
    }
  }
  return css;
}

// ---------- shared pieces ----------

function heading(T, label, x = 40, y = 58, size = 22) {
  return `<rect x="${x}" y="${y - 17}" width="8" height="8" rx="2" fill="${T.sq[3]}"/><rect x="${x + 10}" y="${y - 17}" width="8" height="8" rx="2" fill="${T.sq[2]}"/><rect x="${x}" y="${y - 7}" width="8" height="8" rx="2" fill="${T.sq[4]}"/><rect x="${x + 10}" y="${y - 7}" width="8" height="8" rx="2" fill="${T.sq[1]}"/><text x="${x + 30}" y="${y}" font-size="${size}" font-weight="700" fill="${T.text}">${esc(label)}</text>`;
}
function sampleTag(T, w) {
  if (!sample) return "";
  return `<rect x="${w - 156}" y="34" width="116" height="26" rx="13" fill="none" stroke="${T.border}"/><text x="${w - 98}" y="51.5" text-anchor="middle" font-size="13" fill="${T.muted}">Sample data</text>`;
}
function icon(T, slug, x, y, size, color) {
  const ic = icons[slug];
  if (ic) return `<path transform="translate(${x} ${y}) scale(${size / 24})" d="${ic.path}" fill="${color}"/>`;
  // ponytail: plain line icon for anything simple-icons doesn't ship
  const s = size;
  return `<g fill="none" stroke="${color}" stroke-width="${s / 14}"><rect x="${x + s * 0.08}" y="${y + s * 0.08}" width="${s * 0.84}" height="${s * 0.84}" rx="${s * 0.18}"/><path d="M${x + s * 0.35} ${y + s * 0.35}h${s * 0.3}M${x + s * 0.35} ${y + s * 0.5}h${s * 0.3}M${x + s * 0.35} ${y + s * 0.65}h${s * 0.18}"/></g>`;
}

// ---------- cards ----------

const faceGrid = await (async () => {
  const { file, crop, mask, contrast = 0, background = 256 } = config.photo;
  let img = sharp(fileURLToPath(new URL(file, DIR)))
    .flatten({ background: "#ffffff" })
    .extract({ left: crop.left, top: crop.top, width: crop.size, height: crop.size })
    .resize(40, 40)
    .greyscale();
  // ponytail: local contrast only for busy photos; plain-background photos read fine without it
  if (contrast) img = img.clahe({ width: 25, height: 25, maxSlope: contrast });
  const buf = await img.raw().toBuffer();
  const plain = await sharp(fileURLToPath(new URL(file, DIR)))
    .flatten({ background: "#ffffff" })
    .extract({ left: crop.left, top: crop.top, width: crop.size, height: crop.size })
    .resize(40, 40)
    .greyscale()
    .raw()
    .toBuffer();
  // backdrop = squares brighter than `background` (0-255) reachable from the edge (flood fill),
  // so bright spots inside the face (forehead highlights) stay and the halo at the hair edge goes.
  const inEllipse = (i) => {
    const x = ((i % 40) + 0.5) / 40;
    const y = (Math.floor(i / 40) + 0.5) / 40;
    return ((x - mask.cx) / mask.rx) ** 2 + ((y - mask.cy) / mask.ry) ** 2 <= 1;
  };
  const bg = new Uint8Array(1600);
  const queue = [];
  for (let i = 0; i < 1600; i++) {
    const x = i % 40;
    const y = Math.floor(i / 40);
    if (!inEllipse(i) || ((x === 0 || y === 0 || x === 39 || y === 39) && plain[i] >= background)) {
      bg[i] = 1;
      queue.push(i);
    }
  }
  while (queue.length) {
    const i = queue.pop();
    const x = i % 40;
    for (const j of [x > 0 ? i - 1 : -1, x < 39 ? i + 1 : -1, i - 40, i + 40]) {
      if (j >= 0 && j < 1600 && !bg[j] && plain[j] >= background) {
        bg[j] = 1;
        queue.push(j);
      }
    }
  }
  // one cleanup pass on the silhouette edge: drop lone squares and light fringe squares
  const nb = (i) => [i % 40 > 0 ? i - 1 : -1, i % 40 < 39 ? i + 1 : -1, i - 40, i + 40].filter((j) => j >= 0 && j < 1600);
  const edge = [];
  for (let i = 0; i < 1600; i++) {
    if (bg[i]) continue;
    const bgN = nb(i).filter((j) => bg[j]).length;
    if (bgN >= 3 || (bgN && plain[i] >= background - 40)) edge.push(i);
  }
  for (const i of edge) bg[i] = 1;
  const inside = (i) => !bg[i];
  const vals = [...buf].filter((_, i) => inside(i)).sort((a, b) => a - b);
  const lo = vals[Math.floor(vals.length * 0.03)];
  const hi = vals[Math.floor(vals.length * 0.97)];
  return [...buf].map((g, i) => (inside(i) ? Math.min(1, Math.max(0, (g - lo) / (hi - lo || 1))) : -1));
})();

const FONT5x7 = {
  A: [" ### ", "#   #", "#   #", "#####", "#   #", "#   #", "#   #"],
  B: ["#### ", "#   #", "#   #", "#### ", "#   #", "#   #", "#### "],
  C: [" ### ", "#   #", "#    ", "#    ", "#    ", "#   #", " ### "],
  D: ["#### ", "#   #", "#   #", "#   #", "#   #", "#   #", "#### "],
  E: ["#####", "#    ", "#    ", "#### ", "#    ", "#    ", "#####"],
  F: ["#####", "#    ", "#    ", "#### ", "#    ", "#    ", "#    "],
  G: [" ### ", "#   #", "#    ", "# ###", "#   #", "#   #", " ####"],
  H: ["#   #", "#   #", "#   #", "#####", "#   #", "#   #", "#   #"],
  I: ["#####", "  #  ", "  #  ", "  #  ", "  #  ", "  #  ", "#####"],
  J: ["  ###", "   # ", "   # ", "   # ", "   # ", "#  # ", " ##  "],
  K: ["#   #", "#  # ", "# #  ", "##   ", "# #  ", "#  # ", "#   #"],
  L: ["#    ", "#    ", "#    ", "#    ", "#    ", "#    ", "#####"],
  M: ["#   #", "## ##", "# # #", "# # #", "#   #", "#   #", "#   #"],
  N: ["#   #", "##  #", "# # #", "#  ##", "#   #", "#   #", "#   #"],
  O: [" ### ", "#   #", "#   #", "#   #", "#   #", "#   #", " ### "],
  P: ["#### ", "#   #", "#   #", "#### ", "#    ", "#    ", "#    "],
  Q: [" ### ", "#   #", "#   #", "#   #", "# # #", "#  # ", " ## #"],
  R: ["#### ", "#   #", "#   #", "#### ", "# #  ", "#  # ", "#   #"],
  S: [" ####", "#    ", "#    ", " ### ", "    #", "    #", "#### "],
  T: ["#####", "  #  ", "  #  ", "  #  ", "  #  ", "  #  ", "  #  "],
  U: ["#   #", "#   #", "#   #", "#   #", "#   #", "#   #", " ### "],
  V: ["#   #", "#   #", "#   #", "#   #", "#   #", " # # ", "  #  "],
  W: ["#   #", "#   #", "#   #", "# # #", "# # #", "# # #", " # # "],
  X: ["#   #", "#   #", " # # ", "  #  ", " # # ", "#   #", "#   #"],
  Y: ["#   #", "#   #", " # # ", "  #  ", "  #  ", "  #  ", "  #  "],
  Z: ["#####", "    #", "   # ", "  #  ", " #   ", "#    ", "#####"],
};

function header(T) {
  const W = 1280;
  const H = 420;
  const A = new Anim(12).frames("hpop", POP(0, 84, 88)).frames("hfade", FADE(26, 84, 88));
  let body = "";

  // face: 40x40 squares; light mode maps dark pixels to dark shades, dark mode flips it
  const P = 9;
  for (let i = 0; i < 1600; i++) {
    const x = i % 40;
    const y = Math.floor(i / 40);
    const v = faceGrid[i];
    const fill = v < 0 ? T.sq[0] : T.face[Math.round((T === THEMES.light ? 1 - v : v) * 6)];
    body += `<rect class="${A.cls("hpop", (x + y) * 0.018)}" x="${36 + x * P}" y="${30 + y * P}" width="7.6" height="7.6" rx="1.8" fill="${fill}"/>`;
  }

  // name: random contribution graph, then the letters light up left to right
  const name = config.name.toUpperCase().slice(0, 8);
  const cols = name.length * 6 - 1 + 4;
  const rows = 9;
  const gx = 440;
  const gy = 40;
  const pitch = Math.min(26, 800 / cols);
  const cell = pitch * 0.82;
  const step = Math.min(0.04, 1.3 / cols);
  const rnd = mulberry32(seedOf(name));
  for (let k = 0; k < 5; k++) {
    A.frames(`hon${k}`, FILL(22, T.sq[k], T.hi, 86, 88));
    A.frames(`hoff${k}`, FILL(22, T.sq[k], T.sq[0], 86, 88));
  }
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      const li = Math.floor((c - 2) / 6);
      const lc = (c - 2) % 6;
      const on = c >= 2 && li < name.length && lc < 5 && r >= 1 && r <= 7 && FONT5x7[name[li]]?.[r - 1][lc] === "#";
      const roll = rnd();
      const k = roll < 0.35 ? 0 : roll < 0.6 ? 1 : roll < 0.8 ? 2 : roll < 0.93 ? 3 : 4;
      const cls = on ? A.cls(`hon${k}`, c * step) : k ? A.cls(`hoff${k}`, c * step) : "";
      body += `<g class="${A.cls("hpop", c * 0.02)}"><rect class="${cls}" x="${(gx + c * pitch).toFixed(1)}" y="${(gy + r * pitch).toFixed(1)}" width="${cell.toFixed(1)}" height="${cell.toFixed(1)}" rx="${(cell * 0.2).toFixed(1)}" fill="${on ? T.hi : T.sq[0]}"/></g>`;
    }
  }
  const gw = cols * pitch;
  const gh = rows * pitch;
  A.frames(
    "hsweep",
    `0%,30%{opacity:0;transform:translateX(0)}31%{opacity:1}46%{opacity:1;transform:translateX(${gw + 180}px)}47%,100%{opacity:0;transform:translateX(${gw + 180}px)}`,
  );
  body += `<defs><linearGradient id="sw"><stop offset="0" stop-color="${T.sweep}" stop-opacity="0"/><stop offset=".5" stop-color="${T.sweep}" stop-opacity="${T.sweepOpacity}"/><stop offset="1" stop-color="${T.sweep}" stop-opacity="0"/></linearGradient><clipPath id="gc"><rect x="${gx}" y="${gy}" width="${gw}" height="${gh}"/></clipPath></defs>`;
  body += `<g clip-path="url(#gc)"><rect class="${A.cls("hsweep", 0, "linear")}" style="opacity:0" x="${gx - 180}" y="${gy}" width="180" height="${gh}" fill="url(#sw)"/></g>`;

  const ty = gy + gh + 50;
  body += `<text class="${A.cls("hfade")}" x="${gx}" y="${ty}" font-size="34" font-weight="700" fill="${T.text}">${esc(config.role)}</text>`;
  body += `<g class="${A.cls("hfade", 0.15)}"><rect x="${gx}" y="${ty + 22}" width="12" height="12" rx="3" fill="${T.hi}"/><text x="${gx + 22}" y="${ty + 33}" font-size="19" fill="${T.muted}">${esc(config.location)}  ·  github.com/${esc(config.username)}</text></g>`;
  return { name: "header", w: W, h: H, alt: `${config.name}: ${config.role} in ${config.location}`, body, anim: A };
}

function about(T) {
  const W = 1280;
  const items = config.about;
  const n = items.length;
  const pitch = 58;
  const top = 116;
  const H = top + n * pitch;
  const step = Math.min(0.4, 1.4 / Math.max(1, n - 1));
  const A = new Anim(12).frames("apop", POP(2, 82, 85)).frames("afade", FADE(2, 82, 85, "translateX(-10px)"));
  let body = heading(T, "about");
  body += `<text x="${W - 40}" y="58" text-anchor="end" font-size="15" fill="${T.muted}">git log --graph</text>`;
  const y0 = top - 6;
  const y1 = top + (n - 1) * pitch - 6;
  const L = y1 - y0;
  const end = Math.round(((0.3 + (n - 1) * step) / 12) * 100);
  A.frames("adraw", `0%,2%{stroke-dashoffset:${L}}${end}%,82%{stroke-dashoffset:0}85%,100%{stroke-dashoffset:${L}}`);
  if (n > 1) {
    body += `<line class="${A.cls("adraw", 0, "linear")}" x1="60" y1="${y0}" x2="60" y2="${y1}" stroke="${T.sq[2]}" stroke-width="3" stroke-dasharray="${L}"/>`;
  }
  items.forEach((item, i) => {
    const y = top + i * pitch;
    const d = 0.3 + i * step;
    const hash = createHash("sha1").update(item.message).digest("hex").slice(0, 7);
    body += `<rect class="${A.cls("apop", d)}" x="52" y="${y - 14}" width="16" height="16" rx="4" fill="${i === 0 ? T.hi : T.sq[3]}" stroke="${T.bg}" stroke-width="3"/>`;
    let x = 92;
    let line = `<text x="${x}" y="${y}" font-size="18" fill="${T.hi}">${hash}</text>`;
    x += 8 * 18 * 0.6 + 4;
    if (i === 0) {
      line += `<text x="${x}" y="${y}" font-size="18" font-weight="700" fill="${T.hi}">(HEAD -&gt; main)</text>`;
      x += 15 * 18 * 0.6 + 4;
    }
    line += `<text x="${x}" y="${y}" font-size="18" fill="${T.text}">${esc(item.message)}</text>`;
    line += `<text x="${W - 40}" y="${y}" text-anchor="end" font-size="15" fill="${T.muted}">${esc(item.date)}</text>`;
    body += `<g class="${A.cls("afade", d + 0.05)}">${line}</g>`;
  });
  return { name: "about", w: W, h: H, alt: `About: ${items.map((i) => i.message).join("; ")}`, body, anim: A };
}

function stack(T) {
  const W = 1280;
  const list = config.stack.slice(0, 16);
  const gap = 14;
  const tw = (W - 80 - 7 * gap) / 8;
  const th = 118;
  const rows = Math.ceil(list.length / 8);
  const H = 92 + rows * (th + gap) + 26;
  const step = Math.min(0.1, 1.4 / list.length);
  const A = new Anim(12).frames(
    "sflip",
    "0%{opacity:0;transform:scaleX(0)}4%,84%{opacity:1;transform:scaleX(1)}88%,100%{opacity:0;transform:scaleX(0)}",
  );
  let body = heading(T, "stack");
  body += `<text x="${W - 40}" y="58" text-anchor="end" font-size="15" fill="${T.muted}">${list.length} tools</text>`;
  list.forEach((t, i) => {
    const x = 40 + (i % 8) * (tw + gap);
    const y = 92 + Math.floor(i / 8) * (th + gap);
    body += `<g class="${A.cls("sflip", i * step)}"><rect x="${x.toFixed(1)}" y="${y}" width="${tw.toFixed(1)}" height="${th}" rx="12" fill="${T.sq[0]}" stroke="${T.border}"/>${icon(T, t.icon, x + tw / 2 - 20, y + 22, 40, T.hi)}<text x="${(x + tw / 2).toFixed(1)}" y="${y + 94}" text-anchor="middle" font-size="15" fill="${T.text}">${esc(t.name)}</text></g>`;
  });
  return { name: "stack", w: W, h: H, alt: `Stack: ${list.map((t) => t.name).join(", ")}`, body, anim: A };
}

function stats(T) {
  const W = 630;
  const H = 400;
  const s = data.stats;
  const towers = [
    ["commits", s.commits],
    ["PRs", s.prs],
    ["issues", s.issues],
    ["stars", s.stars],
    ["repos", s.repos],
  ];
  const max = Math.max(1, ...towers.map(([, v]) => v));
  const maxRows = 8;
  const A = new Anim(12)
    .frames("sdrop", "0%{opacity:0;transform:translateY(-36px)}4%,84%{opacity:1;transform:translateY(0)}88%,100%{opacity:0;transform:translateY(-36px)}")
    .frames("snum", FADE(4, 84, 88));
  let body = heading(T, "stats") + sampleTag(T, W);
  towers.forEach(([label, v], i) => {
    const cx = 95 + i * 110;
    const rows = v > 0 ? Math.max(1, Math.round((Math.log(v + 1) / Math.log(max + 1)) * maxRows)) : 0;
    for (let r = 0; r < Math.max(rows, 1); r++) {
      const fill = rows === 0 ? T.sq[0] : T.sq[1 + Math.min(3, Math.floor((r / maxRows) * 4))];
      for (let c = 0; c < 3; c++) {
        body += `<rect class="${A.cls("sdrop", i * 0.12 + r * 0.08)}" x="${cx - 31 + c * 22}" y="${330 - (r + 1) * 22}" width="18" height="18" rx="4" fill="${fill}"/>`;
      }
    }
    const top = 330 - Math.max(rows, 1) * 22;
    body += `<text class="${A.cls("snum", i * 0.12 + rows * 0.08 + 0.1)}" x="${cx}" y="${top - 14}" text-anchor="middle" font-size="22" font-weight="700" fill="${T.text}">${fmt(v)}</text>`;
    body += `<text x="${cx}" y="362" text-anchor="middle" font-size="14" fill="${T.muted}">${label}</text>`;
  });
  const alt = `GitHub stats: ${towers.map(([l, v]) => `${v} ${l}`).join(", ")}${sample ? " (sample data)" : ""}`;
  return { name: "stats", w: W, h: H, alt, body, anim: A };
}

function languages(T) {
  const W = 630;
  const H = 400;
  const entries = Object.entries(data.languages).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((s, [, v]) => s + v, 0);
  const top = entries.slice(0, 5);
  const rest = entries.slice(5).reduce((s, [, v]) => s + v, 0);
  if (rest) top.push(["Other", rest]);
  // largest remainder, so the squares always add up to exactly 100
  const raw = top.map(([, v]) => (total ? (v / total) * 100 : 0));
  const pct = raw.map(Math.floor);
  const order = raw.map((v, i) => [v - Math.floor(v), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; total && k < 100 - pct.reduce((a, b) => a + b, 0); k++) pct[order[k % order.length][1]]++;

  const A = new Anim(12).frames("lpop", POP(0, 84, 88)).frames("lfade", FADE(2, 84, 88, "translateX(-8px)"));
  let body = heading(T, "languages") + sampleTag(T, W);
  const owner = pct.flatMap((p, i) => Array(p).fill(i));
  for (let i = 0; i < 100; i++) {
    const x = 40 + (i % 10) * 27;
    const y = 100 + Math.floor(i / 10) * 27;
    const fill = owner[i] === undefined ? T.sq[0] : T.lang[owner[i]];
    body += `<rect class="${A.cls("lpop", i * 0.013)}" x="${x}" y="${y}" width="23" height="23" rx="5" fill="${fill}"/>`;
  }
  top.forEach(([name], i) => {
    const y = 124 + i * 40;
    body += `<g class="${A.cls("lfade", 0.2 + i * 0.12)}"><rect x="345" y="${y - 14}" width="16" height="16" rx="4" fill="${T.lang[i]}"/><text x="372" y="${y}" font-size="16" fill="${T.text}">${esc(name)}</text><text x="590" y="${y}" text-anchor="end" font-size="16" font-weight="700" fill="${T.muted}">${pct[i]}%</text></g>`;
  });
  const alt = `Languages: ${top.map(([n], i) => `${n} ${pct[i]}%`).join(", ")}${sample ? " (sample data)" : ""}`;
  return { name: "languages", w: W, h: H, alt, body, anim: A };
}

function streak(T) {
  const W = 1280;
  const H = 320;
  const days = data.calendar.days;
  const { longest, current } = streaks(days);
  const offset = days.length ? day(days[0].date).getUTCDay() : 0;
  const lit = Math.max(1, longest.len);
  const step = Math.min(0.15, 1.6 / lit);
  const A = new Anim(14).frames("kpop", POP(0, 86, 88)).frames("kfade", FADE(20, 86, 88));
  for (let k = 0; k < 5; k++) {
    A.frames(`klit${k}`, `0%,20%{fill:${T.sq[k]};stroke-opacity:0}23%,86%{fill:${T.text};stroke-opacity:1}88%,100%{fill:${T.sq[k]};stroke-opacity:0}`);
  }
  let body = heading(T, "streak") + sampleTag(T, W);
  let lastMonth = -1;
  days.forEach((d, i) => {
    const col = Math.floor((i + offset) / 7);
    const row = (i + offset) % 7;
    const x = 40 + col * 16;
    const y = 108 + row * 16;
    const m = day(d.date).getUTCMonth();
    if (row === 0 || i === 0) {
      if (m !== lastMonth && col < 52) body += `<text x="${x}" y="98" font-size="12" fill="${T.muted}">${MONTHS[m]}</text>`;
      lastMonth = m;
    }
    const inStreak = i >= longest.start && i <= longest.end;
    const k = Math.min(4, d.level ?? 0);
    const rect = inStreak
      ? `<rect class="${A.cls(`klit${k}`, (i - longest.start) * step)}" x="${x}" y="${y}" width="12.5" height="12.5" rx="2.5" fill="${T.text}" stroke="${T.hi}" stroke-width="1.2"/>`
      : `<rect x="${x}" y="${y}" width="12.5" height="12.5" rx="2.5" fill="${T.sq[k]}"/>`;
    body += `<g class="${A.cls("kpop", col * 0.03)}">${rect}</g>`;
  });
  // legend
  body += `<text x="40" y="262" font-size="12" fill="${T.muted}">less</text>`;
  T.sq.forEach((c, k) => {
    body += `<rect x="${78 + k * 16}" y="252" width="12.5" height="12.5" rx="2.5" fill="${c}"/>`;
  });
  body += `<text x="${78 + 5 * 16 + 4}" y="262" font-size="12" fill="${T.muted}">more</text>`;
  body += `<rect x="232" y="252" width="12.5" height="12.5" rx="2.5" fill="${T.text}" stroke="${T.hi}" stroke-width="1.2"/><text x="252" y="262" font-size="12" fill="${T.muted}">longest streak</text>`;

  const sx = 950;
  const cur = current.len > 0 ? range(days[current.start].date, days[current.end].date) : "start one today";
  const lng = longest.len > 0 ? range(days[longest.start].date, days[longest.end].date) : "-";
  body += `<g class="${A.cls("kfade")}"><text x="${sx}" y="122" font-size="40" font-weight="700" fill="${T.text}">${fmt(data.calendar.total)}</text><text x="${sx}" y="146" font-size="14" fill="${T.muted}">contributions in the last year</text></g>`;
  body += `<g class="${A.cls("kfade", 0.15)}"><text x="${sx}" y="196" font-size="26" font-weight="700" fill="${T.text}">${current.len} <tspan font-size="16" font-weight="400" fill="${T.muted}">${current.len === 1 ? "day" : "days"} current streak</tspan></text><text x="${sx}" y="218" font-size="13" fill="${T.muted}">${esc(cur)}</text></g>`;
  body += `<g class="${A.cls("kfade", 0.3)}"><text x="${sx}" y="264" font-size="26" font-weight="700" fill="${T.hi}">${longest.len} <tspan font-size="16" font-weight="400" fill="${T.muted}">${longest.len === 1 ? "day" : "days"} longest streak</tspan></text><text x="${sx}" y="286" font-size="13" fill="${T.muted}">${esc(lng)}</text></g>`;
  const alt = `${data.calendar.total} contributions in the last year. Current streak ${current.len} days, longest streak ${longest.len} days${sample ? " (sample data)" : ""}`;
  return { name: "streak", w: W, h: H, alt, body, anim: A };
}

function projectsHead(T) {
  const W = 1280;
  const H = 120;
  const A = new Anim(12).frames("ppop", POP(0, 84, 88));
  let body = heading(T, "projects");
  body += `<text x="70" y="90" font-size="15" fill="${T.muted}">things I built and shipped</text>`;
  const rnd = mulberry32(11);
  for (let c = 0; c < 18; c++) {
    for (let r = 0; r < 3; r++) {
      const k = Math.floor(rnd() * 5);
      body += `<rect class="${A.cls("ppop", (c + r) * 0.05)}" x="${W - 40 - 18 * 18 + c * 18}" y="${32 + r * 18}" width="14" height="14" rx="3" fill="${T.sq[k]}"/>`;
    }
  }
  return { name: "projects", w: W, h: H, alt: "Projects", body, anim: A };
}

function project(T, p, i) {
  const W = 630;
  const H = 210;
  const A = new Anim(12).frames("ppop", POP(0, 84, 88)).frames("pfade", FADE(2, 84, 88));
  let body = heading(T, p.name, 40, 62, 24);
  const rnd = mulberry32(seedOf(p.name));
  for (let c = 0; c < 6; c++) {
    for (let r = 0; r < 3; r++) {
      const k = Math.floor(rnd() * 5);
      body += `<rect class="${A.cls("ppop", (c + r) * 0.06)}" x="${W - 40 - 6 * 14 + c * 14}" y="${36 + r * 14}" width="11" height="11" rx="2.5" fill="${T.sq[k]}"/>`;
    }
  }
  const lines = wrapText(p.description, 56).slice(0, 2);
  body += `<g class="${A.cls("pfade", 0.2)}">${lines.map((l, k) => `<text x="40" y="${106 + k * 24}" font-size="16" fill="${T.muted}">${esc(l)}</text>`).join("")}</g>`;
  let x = 40;
  let row = `<rect x="${x}" y="164" width="12" height="12" rx="3" fill="${T.hi}"/><text x="${x + 20}" y="175" font-size="14" fill="${T.text}">${esc(p.language)}</text>`;
  x += 20 + p.language.length * 14 * 0.6 + 18;
  for (const tag of p.tags.slice(0, 3)) {
    const w = tag.length * 13 * 0.6 + 22;
    row += `<rect x="${x}" y="157" width="${w}" height="26" rx="13" fill="none" stroke="${T.border}"/><text x="${x + w / 2}" y="174" text-anchor="middle" font-size="13" fill="${T.muted}">${esc(tag)}</text>`;
    x += w + 8;
  }
  body += `<g class="${A.cls("pfade", 0.35)}">${row}</g>`;
  return { name: `project-${i + 1}`, w: W, h: H, alt: `${p.name}: ${p.description}`, body, anim: A };
}

const LINKS = {
  instagram: { label: "Instagram", icon: "siInstagram", handle: (u) => `@${u.replace(/\/+$/, "").split("/").pop()}` },
  github: { label: "GitHub", icon: "siGithub", handle: (u) => `@${u.replace(/\/+$/, "").split("/").pop()}` },
  linkedin: { label: "LinkedIn", icon: null, handle: (u) => `in/${u.replace(/\/+$/, "").split("/").pop()}` },
  email: { label: "Email", icon: null, handle: (u) => u.replace(/^mailto:/, "") },
};
const linkHref = (key, url) => (key === "email" && !url.startsWith("mailto:") ? `mailto:${url}` : url);

function link(T, key, url) {
  const W = 300;
  const H = 96;
  const meta = LINKS[key];
  const handle = meta.handle(url);
  const A = new Anim(12).frames("bpop", POP(0, 84, 88)).frames("bfade", FADE(2, 84, 88, "translateX(-8px)"));
  const x = 26;
  const y = 31;
  let logo;
  if (key === "linkedin") {
    logo = `<rect x="${x + 1}" y="${y + 1}" width="32" height="32" rx="7" fill="none" stroke="${T.hi}" stroke-width="2.4"/><text x="${x + 17}" y="${y + 24}" text-anchor="middle" font-size="17" font-weight="700" fill="${T.hi}">in</text>`;
  } else if (key === "email") {
    logo = `<g fill="none" stroke="${T.hi}" stroke-width="2.4" stroke-linejoin="round"><rect x="${x + 1}" y="${y + 6}" width="32" height="22" rx="4"/><path d="M${x + 3} ${y + 9}l14 10 14-10"/></g>`;
  } else logo = icon(T, meta.icon, x, y, 34, T.hi);
  let body = `<g class="${A.cls("bpop")}">${logo}</g>`;
  body += `<g class="${A.cls("bfade", 0.15)}"><text x="78" y="45" font-size="20" font-weight="700" fill="${T.text}">${meta.label}</text><text x="78" y="68" font-size="${Math.min(13, (W - 98) / (handle.length * 0.6)).toFixed(1)}" fill="${T.muted}">${esc(handle)}</text></g>`;
  return { name: `link-${key}`, w: W, h: H, alt: `${meta.label}: ${meta.handle(url)}`, body, anim: A };
}

function footer(T) {
  const W = 1280;
  const H = 200;
  const A = new Anim(12)
    .frames("fch", "0%{opacity:0}1%,84%{opacity:1}88%,100%{opacity:0}")
    .frames("fbar", POP(14, 84, 88))
    .frames("ffade", FADE(26, 84, 88))
    .frames("fdone", FADE(34, 84, 88));
  let body = "";
  const cmd = "git push origin main";
  body += `<text x="40" y="66" font-size="20" font-weight="700" fill="${T.hi}">$</text>`;
  [...cmd].forEach((ch, i) => {
    if (ch !== " ") body += `<text class="${A.cls("fch", i * 0.05, "steps(1)")}" x="${64 + i * 12}" y="66" font-size="20" fill="${T.text}">${esc(ch)}</text>`;
  });
  body += `<text x="40" y="112" font-size="16" fill="${T.muted}">Writing objects:</text>`;
  for (let i = 0; i < 40; i++) {
    const x = 210 + i * 16;
    body += `<rect x="${x}" y="99" width="12" height="12" rx="2.5" fill="${T.sq[0]}"/><rect class="${A.cls("fbar", i * 0.03)}" x="${x}" y="99" width="12" height="12" rx="2.5" fill="${i > 34 ? T.hi : T.sq[2 + Math.floor((i / 40) * 2)]}"/>`;
  }
  body += `<text class="${A.cls("ffade")}" x="${210 + 40 * 16 + 8}" y="112" font-size="16" font-weight="700" fill="${T.text}">100%</text>`;
  body += `<g class="${A.cls("fdone")}"><rect x="40" y="144" width="12" height="12" rx="2.5" fill="${T.hi}"/><text x="62" y="156" font-size="18" fill="${T.text}">Everything up-to-date</text></g>`;
  body += `<text x="${W - 40}" y="156" text-anchor="end" font-size="13" fill="${T.muted}">cards redraw themselves every day</text>`;
  return { name: "footer", w: W, h: H, alt: "git push origin main: Everything up-to-date", body, anim: A };
}

// ---------- output ----------

async function toSvg(card, T) {
  const chars = card.body.replace(/<[^>]+>/g, "").replace(/&(amp|lt|gt|quot);/g, (m) => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"' })[m]);
  const css = `${await fontCss(chars)}text{font-family:JBM,ui-monospace,Menlo,monospace;font-variant-ligatures:none;font-feature-settings:"liga" 0,"calt" 0}.a{transform-box:fill-box;transform-origin:center}${card.anim.css()}@media (prefers-reduced-motion:reduce){*{animation:none!important}}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${card.w}" height="${card.h}" viewBox="0 0 ${card.w} ${card.h}" role="img" aria-labelledby="title"><title id="title">${esc(card.alt)}</title><style>${css}</style><rect x=".5" y=".5" width="${card.w - 1}" height="${card.h - 1}" rx="14" fill="${T.bg}" stroke="${T.border}"/>${card.body}</svg>`;
}

const links = Object.entries(config.links).filter(([k, v]) => v && LINKS[k]);
const builders = [
  header, about, stack, stats, languages, streak, projectsHead,
  ...config.projects.slice(0, 4).map((p, i) => (T) => project(T, p, i)),
  ...links.map(([k, v]) => (T) => link(T, k, v)),
  footer,
];

const CARDS = new URL("cards/", DIR);
await rm(CARDS, { recursive: true, force: true });
await mkdir(CARDS, { recursive: true });
const meta = {};
for (const build of builders) {
  for (const [mode, T] of Object.entries(THEMES)) {
    const card = build(T);
    const svg = await toSvg(card, T);
    await sharp(Buffer.from(svg)).metadata(); // throws if the SVG is not valid XML
    await writeFile(new URL(`${card.name}-${mode}.svg`, CARDS), svg);
    meta[card.name] = { alt: card.alt, kb: Math.round(svg.length / 1024) };
  }
}

// README: <picture> swaps light/dark. Preview: same layout, one theme per column.
function layout(mode, prefix) {
  const pic = (name, width, href) => {
    const alt = esc(meta[name].alt);
    const img = mode
      ? `<img src="${prefix}${name}-${mode}.svg" width="${width}" alt="${alt}">`
      : `<picture><source media="(prefers-color-scheme: dark)" srcset="${prefix}${name}-dark.svg"><img src="${prefix}${name}-light.svg" width="${width}" alt="${alt}"></picture>`;
    return href ? `<a href="${esc(href)}">${img}</a>` : img;
  };
  const p = (...items) => `<p align="center">\n${items.join("\n")}\n</p>`;
  return [
    p(pic("header", "100%", `https://github.com/${config.username}`)),
    p(pic("about", "100%")),
    p(pic("stack", "100%")),
    p(pic("stats", "49%"), pic("languages", "49%")),
    p(pic("streak", "100%")),
    p(pic("projects", "100%")),
    p(...config.projects.slice(0, 2).map((pr, i) => pic(`project-${i + 1}`, "49%", pr.url))),
    p(...config.projects.slice(2, 4).map((pr, i) => pic(`project-${i + 3}`, "49%", pr.url))),
    links.length ? p(...links.map(([k, v]) => pic(`link-${k}`, "23%", linkHref(k, v)))) : "",
    p(pic("footer", "100%")),
  ]
    .filter(Boolean)
    .join("\n\n");
}

await writeFile(
  new URL("README.md", ROOT),
  `<!-- Generated by profile/render.mjs. Edit profile/config.json instead. -->\n\n${layout(null, "profile/cards/")}\n`,
);
await mkdir(new URL("data/", DIR), { recursive: true });
const col = (mode, bg, fg) =>
  `<section style="background:${bg};color:${fg}"><h2>${mode}</h2><article>${layout(mode, "../cards/")}</article></section>`;
await writeFile(
  new URL("data/preview.html", DIR),
  `<!doctype html><meta charset="utf-8"><title>Profile preview</title><style>body{margin:0;display:flex;flex-wrap:wrap;font-family:system-ui}section{flex:1;min-width:860px;padding:24px 0}h2{width:830px;margin:0 auto 12px;font-size:14px;opacity:.6}article{width:830px;margin:0 auto}p{margin:0 0 16px}img{max-width:100%;vertical-align:top}</style>${col("light", "#ffffff", "#1f2328")}${col("dark", "#0d1117", "#e6edf3")}`,
);

const missing = Object.entries(config.links).filter(([, v]) => !v).map(([k]) => k);
console.log(`render: ${Object.keys(meta).length} cards x 2 themes${sample ? " (sample data)" : ""}`);
for (const [n, m] of Object.entries(meta)) console.log(`  ${n.padEnd(16)} ${m.kb} KB`);
if (missing.length) console.log(`render: no link card for ${missing.join(", ")} (empty in config.json)`);
