// Public: lets the client form upload files straight to the private Blob store.
//   GET  /api/upload  -> { mode: "token" | "presigned" } so the form knows which uploader to use
//   POST /api/upload  -> the @vercel/blob client upload handshake
// Files land in uploads/<form>/<name>-<random>.<ext>. Only the owner can read them (see /api/responses?file=).
import { issueSignedToken } from "@vercel/blob";
import { handleUpload, handleUploadPresigned } from "@vercel/blob/client";
import { cors, cleanName, readBody } from "../lib/shared.js";

const MAX_BYTES = 25 * 1024 * 1024; // 25 MB per file

function checkPath(pathname, clientPayload) {
  let form = "";
  try { form = cleanName(JSON.parse(clientPayload || "{}").form); } catch {}
  if (!form) throw new Error("Missing form");
  const prefix = `uploads/${form}/`;
  const rest = String(pathname || "").slice(prefix.length);
  if (!pathname.startsWith(prefix) || !rest || rest.length > 160 || rest.includes("/") || rest.startsWith(".")) throw new Error("Bad file name");
}

export default async function handler(req, res) {
  if (cors(req, res, "GET, POST")) return;
  res.setHeader("Cache-Control", "no-store");
  const presigned = !process.env.BLOB_READ_WRITE_TOKEN;
  if (req.method === "GET") return res.json({ ok: true, mode: presigned ? "presigned" : "token", maxBytes: MAX_BYTES });
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "POST only" });

  try {
    const body = await readBody(req);
    const validUntil = Date.now() + 15 * 60_000;
    const result = presigned
      ? await handleUploadPresigned({
          body,
          request: req,
          getSignedToken: async (pathname, clientPayload) => {
            checkPath(pathname, clientPayload);
            const token = await issueSignedToken({ pathname, operations: ["put"], validUntil, maximumSizeInBytes: MAX_BYTES });
            return { token, urlOptions: { addRandomSuffix: true, maximumSizeInBytes: MAX_BYTES, validUntil } };
          },
        })
      : await handleUpload({
          body,
          request: req,
          onBeforeGenerateToken: async (pathname, clientPayload) => {
            checkPath(pathname, clientPayload);
            return { addRandomSuffix: true, maximumSizeInBytes: MAX_BYTES, validUntil };
          },
        });
    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(400).json({ ok: false, error: err.message || "Upload refused" });
  }
}
