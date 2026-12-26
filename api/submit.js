// Public: the client form posts one response here.
import { put } from "@vercel/blob";
import { cors, cleanName, readBody } from "../lib/shared.js";

const str = (v, max) => String(v ?? "").slice(0, max);

export default async function handler(req, res) {
  if (cors(req, res, "POST")) return;
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "POST only" });
  let body;
  try { body = await readBody(req); } catch { return res.status(400).json({ ok: false, error: "Bad request" }); }
  if (body.botcheck) return res.status(200).json({ ok: true });

  const form = cleanName(body.form);
  if (!form) return res.status(400).json({ ok: false, error: "Missing form" });
  if (!Array.isArray(body.answers) || !body.answers.length || body.answers.length > 300) return res.status(400).json({ ok: false, error: "Missing answers" });

  const submittedAt = new Date().toISOString();
  const id = Math.random().toString(36).slice(2, 10);
  const record = {
    id,
    form,
    submittedAt,
    name: str(body.name, 200),
    brand: str(body.brand, 200),
    email: str(body.email, 200),
    answers: body.answers.map((a) => {
      const out = { section: str(a.section, 300), q: str(a.q, 1000), a: str(a.a, 20000) };
      // Uploaded files: keep only ones in this form's upload folder
      const files = (Array.isArray(a.files) ? a.files : [])
        .filter((f) => typeof f?.path === "string" && f.path.startsWith(`uploads/${form}/`) && !f.path.includes(".."))
        .slice(0, 10)
        .map((f) => ({ name: str(f.name, 200), size: Number(f.size) || 0, path: str(f.path, 300) }));
      if (files.length) out.files = files;
      return out;
    }),
  };
  // Sortable file name: newest first is just a reverse sort
  const pathname = `responses/${form}/${submittedAt.replace(/[:.]/g, "-")}-${id}.json`;
  await put(pathname, JSON.stringify(record), { access: "private", contentType: "application/json", addRandomSuffix: false });
  res.status(200).json({ ok: true, id });
}
