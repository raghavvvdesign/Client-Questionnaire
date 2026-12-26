// Owner only (builder's GitHub key):
//   GET    /api/responses              -> { counts: { form: n } }
//   GET    /api/responses?form=velyx   -> { responses: [...] } newest first
//   GET    /api/responses?file=uploads/velyx/brief-x1y2.pdf -> the uploaded file itself (download)
//   DELETE /api/responses?path=...     -> delete one response and the files uploaded with it
//   POST   /api/responses {action:"move", from, to}  -> move a form's responses after a rename
import { list, get, del, copy, issueSignedToken, presignUrl } from "@vercel/blob";
import { cors, cleanName, readBody, isOwner } from "../lib/shared.js";

async function listAll(prefix) {
  const out = [];
  let cursor;
  do {
    const page = await list({ prefix, cursor, limit: 1000 });
    out.push(...page.blobs);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return out;
}

async function readJson(pathname) {
  const r = await get(pathname, { access: "private", useCache: false });
  if (!r || r.statusCode !== 200) return null;
  return JSON.parse(await new Response(r.stream).text());
}

export default async function handler(req, res) {
  if (cors(req, res, "GET, POST, DELETE")) return;
  res.setHeader("Cache-Control", "no-store");
  if (!(await isOwner(req))) return res.status(401).json({ ok: false, error: "Not logged in" });

  try {
    if (req.method === "GET" && req.query.file) {
      const path = String(req.query.file);
      if (!/^uploads\/[a-z0-9-]+\/[^/]+$/.test(path) || path.includes("..")) return res.status(400).json({ ok: false, error: "Bad path" });
      if (!req.query.raw) {
        // A link that works for 10 minutes, so big files skip the function's size limit
        try {
          const validUntil = Date.now() + 10 * 60_000;
          const token = await issueSignedToken({ pathname: path, operations: ["get"], validUntil });
          const { presignedUrl } = await presignUrl(token, { operation: "get", pathname: path, access: "private", validUntil });
          return res.json({ ok: true, url: presignedUrl });
        } catch (err) {
          console.error("presign failed, sending the file through the function", err);
        }
      }
      const r = await get(path, { access: "private" });
      if (!r || r.statusCode !== 200) return res.status(404).json({ ok: false, error: "File not found" });
      res.setHeader("Content-Type", r.blob.contentType || "application/octet-stream");
      const buf = Buffer.from(await new Response(r.stream).arrayBuffer());
      return res.status(200).end(buf);
    }

    if (req.method === "GET") {
      const form = cleanName(req.query.form);
      const blobs = await listAll(form ? `responses/${form}/` : "responses/");
      if (!form) {
        const counts = {};
        for (const b of blobs) { const f = b.pathname.split("/")[1]; counts[f] = (counts[f] || 0) + 1; }
        return res.json({ ok: true, counts });
      }
      blobs.sort((a, b) => (a.pathname < b.pathname ? 1 : -1));
      const responses = (await Promise.all(blobs.map(async (b) => {
        const r = await readJson(b.pathname).catch(() => null);
        return r && { ...r, path: b.pathname };
      }))).filter(Boolean);
      return res.json({ ok: true, responses });
    }

    if (req.method === "DELETE") {
      const path = String(req.query.path || "");
      if (!/^responses\/[a-z0-9-]+\/[\w.-]+\.json$/.test(path)) return res.status(400).json({ ok: false, error: "Bad path" });
      const record = await readJson(path).catch(() => null);
      const files = (record?.answers || []).flatMap((a) => a.files || []).map((f) => f.path).filter((p) => /^uploads\/[a-z0-9-]+\//.test(p));
      await del([path, ...files]);
      return res.json({ ok: true });
    }

    if (req.method === "POST") {
      const body = await readBody(req);
      if (body.action !== "move") return res.status(400).json({ ok: false, error: "Unknown action" });
      const from = cleanName(body.from), to = cleanName(body.to);
      if (!from || !to || from === to) return res.json({ ok: true, moved: 0 });
      const blobs = await listAll(`responses/${from}/`);
      for (const b of blobs) {
        const name = b.pathname.slice(`responses/${from}/`.length);
        await copy(b.pathname, `responses/${to}/${name}`, { access: "private", contentType: "application/json", addRandomSuffix: false });
        await del(b.pathname);
      }
      return res.json({ ok: true, moved: blobs.length });
    }
    res.status(405).json({ ok: false, error: "Method not allowed" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: err.message || "Server error" });
  }
}
