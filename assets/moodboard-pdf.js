// Reads a creative direction / moodboard PDF (saved from Illustrator, InDesign…) right in the browser.
// Nothing is sent anywhere: pdf.js gives us the text, the placed images, the shapes and their positions,
// and the rules below work out what each thing is.
//
//   const doc = await readMoodboardPdf(file, { onProgress })
//   doc = { pages, meta, cover, overview, learned, framework, concepts, recommended, thanks, notes }
import * as pdfjs from "../vendor/pdfjs/pdf.min.mjs";
const BASE = new URL("../vendor/pdfjs/", import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = BASE + "pdf.worker.min.mjs";

const MAX_PAGES = 60;
const TILE_PX = 1000;
export const TILE_COUNTS = [8, 11, 14]; // boxes in the grid (one spot is the palette), in rows of three

/* ---------- small geometry helpers (all in page points, top-left origin) ---------- */
const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
const box = (m, x0, y0, x1, y1) => {
  const xs = [], ys = [];
  for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) { xs.push(m[0] * x + m[2] * y + m[4]); ys.push(m[1] * x + m[3] * y + m[5]); }
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
};
const cut = (a, b) => ({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
const W = (r) => r.x1 - r.x0, H = (r) => r.y1 - r.y0;
const area = (r) => Math.max(0, W(r)) * Math.max(0, H(r));
const cx = (r) => (r.x0 + r.x1) / 2, cy = (r) => (r.y0 + r.y1) / 2;
const inside = (r, x, y, pad = 0) => x >= r.x0 - pad && x <= r.x1 + pad && y >= r.y0 - pad && y <= r.y1 + pad;
const union = (a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });

const tidy = (s) => s.replace(/\u00ad/g, "").replace(/\s+/g, " ").replace(/ ([,.;:!?])/g, "$1").trim();
const joinLines = (ls) => tidy(ls.map((l) => l.text).join(" "));

/* Reading order: rows top to bottom, then left to right */
function readingOrder(list) {
  const rest = [...list].sort((a, b) => a.y0 - b.y0), out = [];
  while (rest.length) {
    const first = rest[0];
    const row = rest.filter((r) => cy(r) < first.y1 && r.y0 < cy(first) + H(first) * 0.1 || Math.abs(r.y0 - first.y0) < H(first) * 0.25);
    if (!row.includes(first)) row.push(first);
    row.sort((a, b) => a.x0 - b.x0).forEach((r) => { out.push(r); rest.splice(rest.indexOf(r), 1); });
  }
  return out;
}

/* ---------- one page -> lines of text, images, shapes ---------- */
async function scanPage(page) {
  const view = page.getViewport({ scale: 1 });
  const pageBox = { x0: 0, y0: 0, x1: view.width, y1: view.height };

  // Text
  const items = (await page.getTextContent()).items.filter((i) => i.str && i.str.trim()).map((i) => {
    const m = mul(view.transform, i.transform);
    const size = Math.hypot(m[2], m[3]) || 1;
    return { text: i.str, x0: m[4], x1: m[4] + i.width, y: m[5], size };
  });
  items.sort((a, b) => a.y - b.y || a.x0 - b.x0);
  const rows = [];
  for (const it of items) {
    const row = rows.find((r) => Math.abs(r.y - it.y) < Math.min(r.size, it.size) * 0.35);
    if (row) row.items.push(it); else rows.push({ y: it.y, size: it.size, items: [it] });
  }
  const lines = [];
  for (const r of rows) {
    r.items.sort((a, b) => a.x0 - b.x0);
    let cur = null;
    for (const it of r.items) {
      const same = cur && Math.abs(cur.size - it.size) < Math.max(cur.size, it.size) * 0.3;
      const gap = cur ? it.x0 - cur.x1 : 0;
      if (cur && same && gap < it.size * 2.5) {
        cur.text += (gap > it.size * 0.12 && !/\s$/.test(cur.text) ? " " : "") + it.text; cur.x1 = Math.max(cur.x1, it.x1);
      } else { cur = { text: it.text, x0: it.x0, x1: it.x1, size: it.size, y: it.y }; lines.push(cur); }
    }
  }
  for (const l of lines) { l.text = tidy(l.text); l.y0 = l.y - l.size * 0.75; l.y1 = l.y + l.size * 0.2; }

  // Images and shapes
  const ops = await page.getOperatorList();
  const O = pdfjs.OPS;
  const FILL = new Set([O.fill, O.eoFill, O.fillStroke, O.eoFillStroke, O.closeFillStroke, O.closeEOFillStroke]);
  const STROKE = new Set([O.stroke, O.closeStroke]);
  const images = [], fills = [], strokes = [];
  let st = { m: view.transform, clip: pageBox, fill: "#000000" }, pendingClip = false;
  const stack = [];
  ops.fnArray.forEach((fn, i) => {
    const a = ops.argsArray[i];
    switch (fn) {
      case O.save: stack.push({ ...st }); break;
      case O.restore: if (stack.length) st = stack.pop(); break;
      case O.transform: st.m = mul(st.m, a); break;
      case O.paintFormXObjectBegin:
        stack.push({ ...st });
        if (a?.[0]) st.m = mul(st.m, a[0]);
        if (a?.[1]) st.clip = cut(st.clip, box(st.m, ...a[1]));
        break;
      case O.paintFormXObjectEnd: if (stack.length) st = stack.pop(); break;
      case O.setFillRGBColor: st.fill = typeof a[0] === "string" ? a[0] : null; break;
      case O.setFillColorN: st.fill = null; break;
      case O.clip: case O.eoClip: pendingClip = true; break;
      case O.constructPath: {
        const mm = a[2];
        if (mm) {
          const b = box(st.m, mm[0], mm[1], mm[2], mm[3]);
          const shown = cut(b, st.clip);
          if (FILL.has(a[0])) fills.push({ ...shown, color: st.fill });
          else if (STROKE.has(a[0])) strokes.push(shown);
          if (pendingClip) st.clip = shown;
        }
        pendingClip = false;
        break;
      }
      case O.paintImageXObject: case O.paintInlineImageXObject:
        images.push(cut(cut(box(st.m, 0, 0, 1, 1), st.clip), pageBox));
        break;
    }
  });
  return { page, box: pageBox, lines, images: images.filter((r) => W(r) > 1 && H(r) > 1), fills: fills.filter((r) => W(r) > 0.5 && H(r) > 0.5), strokes };
}

/* ---------- the boxes of a moodboard ---------- */
function findTiles(p) {
  const total = area(p.box);
  let list = p.images.filter((r) => W(r) > p.box.x1 * 0.03 && H(r) > p.box.y1 * 0.03 && area(r) > total * 0.004);
  if (list.length > 1) list = list.filter((r) => area(r) < total * 0.85); // a full-page background isn't a tile
  // Pictures layered on top of each other (stickers, overlays) count as one box
  for (let again = true; again;) {
    again = false;
    outer: for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const small = Math.min(area(list[i]), area(list[j]));
      const c = cut(list[i], list[j]);
      if (W(c) > 0 && H(c) > 0 && area(c) > small * 0.6) {
        const big = area(list[i]) >= area(list[j]) ? list[i] : list[j];
        list = list.filter((_, k) => k !== i && k !== j); list.push(big); again = true; break outer;
      }
    }
  }
  return list;
}

function findPalette(p, tiles) {
  const total = area(p.box);
  const cand = p.fills.filter((f) => f.color && area(f) > total * 0.0004 && area(f) < total * 0.05 && W(f) / H(f) < 8 && H(f) / W(f) < 8 && !tiles.some((t) => inside(t, cx(f), cy(f))));
  let best = null;
  for (const f of cand) {
    const group = cand.filter((g) => Math.abs(W(g) - W(f)) < W(f) * 0.15 && Math.abs(H(g) - H(f)) < H(f) * 0.15);
    const seen = new Set(), uniq = group.filter((g) => !seen.has(g.color) && seen.add(g.color));
    if (uniq.length >= 3 && (!best || uniq.length > best.length || (uniq.length === best.length && area(uniq[0]) > area(best[0])))) best = uniq;
  }
  if (!best) return null;
  const ordered = readingOrder(best).slice(0, 8);
  return { colors: ordered.map((s) => s.color.toUpperCase()), box: ordered.reduce(union) };
}

/* In a neat grid, a missing spot that isn't the palette is usually a box drawn in Illustrator itself (a logo, type) */
function addDrawnTiles(p, tiles, palette) {
  if (tiles.length < 4) return tiles;
  const w = W(tiles[0]), h = H(tiles[0]);
  if (!tiles.every((t) => Math.abs(W(t) - w) < w * 0.12 && Math.abs(H(t) - h) < h * 0.12)) return tiles;
  const group = (vals, tol) => vals.sort((a, b) => a - b).reduce((o, v) => (o.length && v - o.at(-1) < tol ? o : [...o, v]), []);
  const xs = group(tiles.map((t) => t.x0), w * 0.3), ys = group(tiles.map((t) => t.y0), h * 0.3);
  if (xs.length * ys.length > 16 || xs.length * ys.length - tiles.length > 4) return tiles;
  const out = [...tiles];
  for (const y of ys) for (const x of xs) {
    const cell = { x0: x, y0: y, x1: x + w, y1: y + h };
    if (tiles.some((t) => inside(t, cx(cell), cy(cell)))) continue;
    if (palette && inside(cell, cx(palette.box), cy(palette.box))) continue;
    const hasArt = p.fills.some((f) => area(f) < area(p.box) * 0.5 && inside(cell, cx(f), cy(f)));
    if (hasArt) out.push(cell);
  }
  return out;
}

/* ---------- sliders: a long line, a dot on it, a label above ---------- */
function findTraits(p) {
  const pw = p.box.x1, ph = p.box.y1;
  const long = [...p.strokes, ...p.fills].filter((r) => W(r) > pw * 0.12 && H(r) < ph * 0.012);
  const dots = p.fills.filter((r) => W(r) > pw * 0.003 && W(r) < pw * 0.04 && Math.abs(W(r) - H(r)) < W(r) * 0.25);
  const out = [];
  for (const t of long) {
    const dot = dots.find((d) => Math.abs(cy(d) - cy(t)) < ph * 0.012 && inside({ ...t, y0: -1e9, y1: 1e9 }, cx(d), 0, W(d)));
    if (!dot || out.some((o) => Math.abs(cy(o.track) - cy(t)) < ph * 0.01 && Math.abs(o.track.x0 - t.x0) < pw * 0.02)) continue;
    const label = p.lines.filter((l) => l.y1 < cy(t) + ph * 0.005 && cy(t) - l.y1 < ph * 0.09 && l.x0 >= t.x0 - pw * 0.03 && l.x0 < t.x0 + W(t) * 0.5).sort((a, b) => b.y - a.y)[0];
    if (!label && p.lines.length) continue; // outlined text: keep the slider, the builder names it
    out.push({ label: label || { text: "" }, track: t, value: Math.round(Math.min(1, Math.max(0, (cx(dot) - t.x0) / W(t))) * 100) });
  }
  return out.sort((a, b) => a.track.y0 - b.track.y0);
}

/* ---------- text helpers ---------- */
const CONCEPT = /^(concept|direction|moodboard|mood board|route|option)\s*(no\.?|n°|#)?\s*0?(\d{1,2}|one|two|three)\b[\s:.|–-]*(.*)$/i;
const REC = /[([]?\s*recommended\s*[)\]]?/i;
const DASHES = /^[\s─—–_-]{4,}$/;
const BULLET = /^[•●▪·‣*-]\s*/;
function splitHeading(lines) {
  if (!lines.length) return { heading: [], body: [] };
  const top = Math.max(...lines.map((l) => l.size));
  return { heading: lines.filter((l) => l.size > top * 0.85), body: lines.filter((l) => l.size <= top * 0.85) };
}
// The running text is whatever size holds the most letters
function bodyLines(lines) {
  const by = new Map();
  for (const l of lines) { const k = Math.round(l.size); by.set(k, (by.get(k) || 0) + l.text.length); }
  const size = [...by].sort((a, b) => b[1] - a[1])[0]?.[0];
  return lines.filter((l) => Math.abs(Math.round(l.size) - size) <= Math.max(1, size * 0.06));
}

function readConcept(p) {
  let tiles = findTiles(p);
  const palette = findPalette(p, tiles);
  tiles = readingOrder(addDrawnTiles(p, tiles, palette));
  const traits = findTraits(p);
  let title = null;
  let lines = p.text.filter((l) => !tiles.some((t) => inside(t, cx(l), cy(l))) && !traits.some((t) => t.label === l));
  title = lines.find((l) => CONCEPT.test(l.text));
  lines = lines.filter((l) => l !== title);
  const hexes = lines.flatMap((l) => l.text.match(/#[0-9a-f]{6}\b/gi) || []);
  lines = lines.filter((l) => !/^#?[0-9a-f]{6}$/i.test(l.text));
  let name = "", desc = "", recommended = false;
  const inline = title && CONCEPT.exec(title.text)[4];
  const para = bodyLines(lines);
  const isPara = joinLines(para).length > 60;
  let nameLines = lines.filter((l) => !isPara || l.size > para[0].size * 1.15);
  if (nameLines.length) {
    const top = Math.max(...nameLines.map((l) => l.size));
    const first = nameLines.filter((l) => l.size > top * 0.85).sort((a, b) => a.y - b.y);
    name = joinLines(first.filter((l) => l.y - first[0].y < top * 3));
  }
  if (inline && !name) name = tidy(inline);
  if (REC.test(name)) { recommended = true; name = tidy(name.replace(REC, " ")); }
  if (isPara) desc = joinLines(para);
  if (name.length > 90) { if (!desc) desc = name; name = ""; }
  return {
    page: p.n, titled: !!title, name, desc, recommended,
    colors: palette ? palette.colors : [...new Set(hexes.map((h) => h.toUpperCase()))].slice(0, 6),
    traits: traits.map((t) => ({ label: t.label.text, value: t.value })),
    boxes: tiles,
  };
}

/* ---------- cut a box out of the page, as it looks in the PDF ---------- */
async function cropTile(page, r) {
  const scale = Math.min(6, TILE_PX / Math.max(W(r), H(r)));
  const inset = Math.min(W(r), H(r)) * 0.003;
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round((W(r) - inset * 2) * scale)); c.height = Math.max(1, Math.round((H(r) - inset * 2) * scale));
  const viewport = page.getViewport({ scale, offsetX: -(r.x0 + inset) * scale, offsetY: -(r.y0 + inset) * scale });
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvas: c, viewport }).promise;
  return c;
}
const toBlob = (c) => new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("Couldn’t save a picture"))), "image/jpeg", 0.86));

/* No swatches in the file? Take the main colours of the pictures. */
export function mainColors(canvases, n = 6) {
  const bins = new Map();
  for (const c of canvases) {
    const s = document.createElement("canvas"); s.width = s.height = 48;
    const x = s.getContext("2d", { willReadFrequently: true }); x.drawImage(c, 0, 0, 48, 48);
    const d = x.getImageData(0, 0, 48, 48).data;
    for (let i = 0; i < d.length; i += 4) {
      const k = (d[i] >> 5) * 64 + (d[i + 1] >> 5) * 8 + (d[i + 2] >> 5);
      const b = bins.get(k) || { n: 0, r: 0, g: 0, b: 0 };
      b.n++; b.r += d[i]; b.g += d[i + 1]; b.b += d[i + 2]; bins.set(k, b);
    }
  }
  const cols = [...bins.values()].map((b) => ({ n: b.n, c: [b.r / b.n, b.g / b.n, b.b / b.n] })).map((b) => ({ ...b, w: b.n * (1 + (Math.max(...b.c) - Math.min(...b.c)) / 90) })).sort((a, b) => b.w - a.w);
  const out = [];
  for (let gap = 70; gap >= 20 && out.length < n; gap -= 25) for (const b of cols) {
    if (out.length >= n) break;
    if (out.every((o) => Math.hypot(o[0] - b.c[0], o[1] - b.c[1], o[2] - b.c[2]) > gap)) out.push(b.c);
  }
  return out.map((c) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("").toUpperCase());
}

/* ============================================================
   The whole document
   ============================================================ */
export async function readMoodboardPdf(file, { onProgress = () => {} } = {}) {
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), wasmUrl: BASE + "wasm/", iccUrl: BASE + "iccs/", isEvalSupported: false });
  const pdf = await task.promise;
  const count = Math.min(pdf.numPages, MAX_PAGES);
  const pages = [];
  for (let n = 1; n <= count; n++) {
    onProgress(`Reading page ${n} of ${count}`, (n / count) * 0.4);
    const p = await scanPage(await pdf.getPage(n)); p.n = n; pages.push(p);
  }

  // Header and footer lines sit in the same spot on several pages
  const spot = (l) => `${l.text.toLowerCase()}|${Math.round(l.y / 12)}`;
  const seen = new Map();
  for (const p of pages) for (const k of new Set(p.lines.map(spot))) seen.set(k, (seen.get(k) || 0) + 1);
  const edge = (p, l) => l.y < p.box.y1 * 0.08 || l.y > p.box.y1 * 0.9;
  const running = [];
  for (const p of pages) {
    p.text = p.lines.filter((l) => {
      const run = edge(p, l) && (seen.get(spot(l)) >= 2 || /^(designer|prepared (for|by))\b/i.test(l.text) || (/^\d{1,3}$/.test(l.text)));
      if (run) running.push({ ...l, page: p });
      return !run;
    });
  }

  const doc = { pageCount: pdf.numPages, meta: {}, learned: [], concepts: [], framework: null, notes: [] };
  const hasText = pages.some((p) => p.lines.length);

  // Client, version, year, who it's for
  const all = [...running, ...pages[0].text];
  const meta = doc.meta;
  const prep = all.find((l) => /^prepared for\b/i.test(l.text));
  if (prep) {
    meta.person = tidy(prep.text.replace(/^prepared for\s*:?/i, ""));
    const under = running.filter((l) => l.page === prep.page && l !== prep && Math.abs(l.x0 - prep.x0) < 6 && l.y > prep.y && l.y - prep.y < prep.size * 2.2)[0];
    if (under) { const [role, brand] = under.text.split(/\s*[|·]\s*/); meta.role = role; if (brand) meta.brand = brand; }
  }
  const topLine = running.filter((l) => l.y < l.page.box.y1 * 0.08 && !/^(v\.?\s*\d|(19|20)\d\d$)/i.test(l.text)).sort((a, b) => a.x0 - b.x0)[0];
  if (topLine && !meta.brand) meta.brand = topLine.text;
  // Headers are often in capitals: if the text spells the name another way ("AL Ventuno"), use that
  if (meta.brand) {
    const words = pages.map((p) => p.text.map((l) => l.text).join(" ")).join(" ");
    const spelled = words.match(new RegExp(meta.brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+"), "gi")) || [];
    meta.brand = spelled.find((w) => w !== w.toUpperCase() && w !== w.toLowerCase()) || meta.brand;
  }
  meta.version = all.find((l) => /^v(ersion)?\.?\s*\d+(\.\d+)?$/i.test(l.text))?.text;
  meta.year = all.find((l) => /^(19|20)\d\d$/.test(l.text))?.text;

  // What each page is
  const conceptPages = [];
  for (const p of pages) {
    const words = p.text.map((l) => l.text).join(" ");
    const tiles = findTiles(p).length;
    const { heading, body } = splitHeading(p.text);
    const head = joinLines(heading);
    if ((p.text.some((l) => CONCEPT.test(l.text) && l.size > p.box.y1 * 0.02) && (tiles || findTraits(p).length)) || tiles >= 3) { conceptPages.push(p); continue; }
    if (/what we.{0,12}learn|learned|insights|discovery/i.test(head)) {
      const size = bodyLines(body)[0]?.size || 0;
      const groups = body.filter((l) => l.size > size * 1.05 && !BULLET.test(l.text)).map((l) => ({ title: l.text, x: l.x0, y: l.y, items: [] }));
      for (const l of body.filter((l) => l.size <= size * 1.05).sort((a, b) => a.y - b.y)) {
        const g = groups.filter((g) => g.y < l.y && Math.abs(g.x - l.x0) < p.box.x1 * 0.09).sort((a, b) => b.y - a.y)[0];
        if (!g) continue;
        if (BULLET.test(l.text) || !g.items.length) g.items.push(l.text.replace(BULLET, "")); else g.items[g.items.length - 1] = tidy(g.items.at(-1) + " " + l.text);
      }
      doc.learned = groups.filter((g) => g.items.length).map(({ title, items }) => ({ title, items }));
    } else if (/framework/i.test(head)) {
      const lines = body.filter((l) => !DASHES.test(l.text));
      const th = lines.find((l) => /^direction$/i.test(l.text));
      const before = lines.filter((l) => !th || l.y < th.y - 2);
      const rows = [];
      if (th) for (const l of lines.filter((l) => l.y > th.y + 2 && l.x0 < p.box.x1 * 0.75)) {
        const right = lines.find((r) => r !== l && Math.abs(r.y - l.y) < l.size * 0.5 && r.x0 > l.x1);
        if (right) rows.push({ short: l.text.replace(/\s*:$/, ""), position: right.text });
      }
      doc.framework = { text: joinLines(before), rows };
    } else if (/recommend/i.test(head) || /recommended direction/i.test(words)) {
      const para = bodyLines(p.text);
      const name = joinLines(p.text.filter((l) => !para.includes(l))).replace(/recommended\s+direction\s*:?/i, "");
      doc.recommended = { name: tidy(name), text: joinLines(para) };
    } else if (/overview|objective|introduction/i.test(head)) doc.overview = { text: joinLines(bodyLines(body)) };
    else if (/thank/i.test(head)) doc.thanks = { title: head, text: joinLines(body) };
    else if (p.n === 1 && head) doc.cover = { title: head };
  }

  // The concepts, with every box cut out as a picture
  const read = conceptPages.map((p) => [p, readConcept(p)]);
  // If some pages say "Concept 01", trust those over other pages that just hold pictures
  const chosen = read.some(([, c]) => c.titled) ? read.filter(([, c]) => c.titled) : read;
  const totalTiles = chosen.reduce((n, [, c]) => n + c.boxes.length, 0);
  let done = 0;
  for (const [p, c] of chosen) {
    const canvases = [];
    c.tiles = [];
    for (const b of c.boxes.slice(0, TILE_COUNTS.at(-1))) {
      const canvas = await cropTile(p.page, b);
      canvases.push(canvas); c.tiles.push(await toBlob(canvas));
      onProgress("Cutting out your pictures", 0.4 + (++done / Math.max(1, totalTiles)) * 0.6);
    }
    if (!c.colors.length && canvases.length) { c.colors = mainColors(canvases); c.colorsGuessed = true; }
    const row = doc.framework?.rows[doc.concepts.length];
    c.short = row?.short || ""; c.position = row?.position || "";
    delete c.boxes;
    doc.concepts.push(c);
  }
  if (doc.recommended?.name) {
    const key = (s) => s.toLowerCase().replace(/[^a-z]/g, "");
    const hit = doc.concepts.find((c) => c.name && (key(c.name) === key(doc.recommended.name) || key(doc.recommended.name).includes(key(c.name))));
    if (hit) { doc.concepts.forEach((c) => (c.recommended = c === hit)); }
  }
  if (!hasText) doc.notes.push("The text in this PDF is outlined, so I could only read pictures, colours and sliders. Export it with live text and I’ll fill in the words too.");
  if (pdf.numPages > MAX_PAGES) doc.notes.push(`I read the first ${MAX_PAGES} pages.`);
  await task.destroy();
  return doc;
}
