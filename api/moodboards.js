// Moodboards. Stored in the same private Blob store as the responses:
//   moodboards/boards/<id>.json      the board
//   moodboards/img/<id>/<name>.jpg   its pictures
// Public (the id has a random part, so only people with the link can find a board):
//   GET    /api/moodboards?id=<id>               -> { board }
//   GET    /api/moodboards?img=<id>/<name>.jpg   -> the picture
// Owner only (builder's GitHub key):
//   GET    /api/moodboards?list=1                -> { boards: [...] } newest first
//   POST   /api/moodboards?upload=<id>           -> body = the picture (application/octet-stream) -> { img }
//   POST   /api/moodboards { board }             -> save
//   DELETE /api/moodboards?id=<id>               -> delete the board and the pictures no other board uses
import { list, get, put, del } from "@vercel/blob";
import { cors, isOwner } from "../lib/shared.js";

const BOARDS = "moodboards/boards/", IMGS = "moodboards/img/";
const ID = /^[a-z0-9][a-z0-9-]{2,59}$/;
const IMG = /^[a-z0-9][a-z0-9-]{2,59}\/[a-z0-9]{6,40}\.(jpg|png|webp)$/;
const MAX_IMG = 4 * 1024 * 1024, MAX_BOARD = 200_000;

async function rawBody(req, max) {
  if (Buffer.isBuffer(req.body)) { if (req.body.length > max) throw new Error("Too large"); return req.body; }
  if (req.body && typeof req.body === "object") return Buffer.from(JSON.stringify(req.body));
  if (typeof req.body === "string") return Buffer.from(req.body);
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw new Error("Too large"); chunks.push(c); }
  return Buffer.concat(chunks);
}
// Trust the bytes, not the name
function imageType(b) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ["jpg", "image/jpeg"];
  if (b.subarray(0, 4).toString("latin1") === "\x89PNG") return ["png", "image/png"];
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return ["webp", "image/webp"];
  return null;
}
async function listAll(prefix) {
  const out = []; let cursor;
  do { const page = await list({ prefix, cursor, limit: 1000 }); out.push(...page.blobs); cursor = page.hasMore ? page.cursor : undefined; } while (cursor);
  return out;
}
async function readBoard(pathname) {
  const r = await get(pathname, { access: "private", useCache: false });
  if (!r || r.statusCode !== 200) return null;
  return JSON.parse(await new Response(r.stream).text());
}
async function allBoards() {
  const blobs = await listAll(BOARDS);
  return (await Promise.all(blobs.map((b) => readBoard(b.pathname).catch(() => null)))).filter(Boolean);
}
const picturesOf = (b) => (b.concepts || []).flatMap((c) => c.tiles || []).filter((t) => typeof t === "string" && IMG.test(t));

export default async function handler(req, res) {
  if (cors(req, res, "GET, POST, DELETE")) return;
  const fail = (code, error) => res.status(code).json({ ok: false, error });
  try {
    // Pictures: they never change, so browsers and Vercel's network can keep them
    if (req.method === "GET" && req.query.img) {
      const path = String(req.query.img);
      if (!IMG.test(path)) return fail(400, "Bad path");
      const r = await get(IMGS + path, { access: "private" }).catch(() => null);
      if (!r || r.statusCode !== 200) { res.setHeader("Cache-Control", "no-store"); return fail(404, "Picture not found"); }
      const buf = Buffer.from(await new Response(r.stream).arrayBuffer());
      res.setHeader("Content-Type", imageType(buf)?.[1] || "application/octet-stream");
      res.setHeader("Access-Control-Allow-Origin", "*"); // one cached copy works for every page
      res.removeHeader("Vary");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable");
      return res.status(200).end(buf);
    }

    res.setHeader("Cache-Control", "no-store");
    if (req.method === "GET" && req.query.id) {
      const id = String(req.query.id);
      const board = ID.test(id) ? await readBoard(`${BOARDS}${id}.json`) : null;
      return board ? res.json({ ok: true, board }) : fail(404, "Moodboard not found");
    }

    if (!(await isOwner(req))) return fail(401, "Not logged in");

    if (req.method === "GET") {
      const boards = await allBoards();
      boards.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      return res.json({ ok: true, boards });
    }

    if (req.method === "POST" && req.query.upload) {
      const id = String(req.query.upload);
      if (!ID.test(id)) return fail(400, "Bad moodboard id");
      const buf = await rawBody(req, MAX_IMG);
      const type = imageType(buf);
      if (!type) return fail(400, "That isn’t a picture I can use");
      const img = `${id}/${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}.${type[0]}`;
      await put(IMGS + img, buf, { access: "private", contentType: type[1], addRandomSuffix: false });
      return res.json({ ok: true, img });
    }

    if (req.method === "POST") {
      const text = (await rawBody(req, MAX_BOARD)).toString("utf8");
      if (text.length > MAX_BOARD) return fail(400, "Too large");
      const { board } = JSON.parse(text);
      if (!board || !ID.test(String(board.id)) || !Array.isArray(board.concepts)) return fail(400, "Bad moodboard");
      board.updatedAt = new Date().toISOString();
      await put(`${BOARDS}${board.id}.json`, JSON.stringify(board), { access: "private", contentType: "application/json", addRandomSuffix: false, allowOverwrite: true });
      return res.json({ ok: true, updatedAt: board.updatedAt });
    }

    if (req.method === "DELETE") {
      const id = String(req.query.id || "");
      if (!ID.test(id)) return fail(400, "Bad moodboard id");
      // A copied board shares pictures with the original, so keep those
      const used = new Set((await allBoards()).filter((b) => b.id !== id).flatMap(picturesOf));
      const pics = (await listAll(`${IMGS}${id}/`)).map((b) => b.pathname).filter((p) => !used.has(p.slice(IMGS.length)));
      await del([`${BOARDS}${id}.json`, ...pics]);
      return res.json({ ok: true });
    }
    fail(405, "Method not allowed");
  } catch (err) {
    console.error(err);
    fail(err.message === "Too large" ? 413 : 500, err.message || "Server error");
  }
}
