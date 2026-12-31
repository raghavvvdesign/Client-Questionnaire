// Shared helpers for the responses API (Vercel Functions).
// Responses are stored as private JSON files in Vercel Blob: responses/<form>/<time>-<id>.json

export const REPO = "raghavvvdesign/Client-Questionnaire";
const ALLOWED_ORIGINS = [
  "https://raghavvvdesign.github.io",
  "https://raghavvv-studio.vercel.app",
  "https://questionnaire.raghavvv.design",
  "http://localhost:8765",
];

export function cors(req, res, methods) {
  const origin = req.headers.origin || "";
  if (ALLOWED_ORIGINS.includes(origin) || /^https:\/\/client-questionnaire[a-z0-9-]*\.vercel\.app$/.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", methods + ", OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Max-Age", "86400");
  if (req.method === "OPTIONS") { res.status(204).end(); return true; }
  return false;
}

// Same rule the builder uses for questionnaire names
export const cleanName = (s) => String(s || "").toLowerCase().trim().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

export async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return JSON.parse(req.body);
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 200_000) throw new Error("Too large"); chunks.push(c); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

// The builder's GitHub key doubles as the login here: it must be able to push to the repo.
const okKeys = new Map();
export async function isOwner(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || "");
  if (!m) return false;
  const key = m[1];
  const hit = okKeys.get(key);
  if (hit && hit > Date.now()) return true;
  const r = await fetch(`https://api.github.com/repos/${REPO}`, {
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${key}`, "User-Agent": "client-questionnaire" },
  });
  if (!r.ok) return false;
  const j = await r.json();
  if (!j.permissions?.push) return false;
  okKeys.set(key, Date.now() + 10 * 60_000);
  return true;
}
