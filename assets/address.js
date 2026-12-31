// The studio's own address. The github.io pages stay up, because clients have links to them.
const STUDIO_HOME = "https://raghavvv-studio.vercel.app", OLD_HOME = "https://raghavvvdesign.github.io";
// On Vercel the pages have short names (see vercel.json); on github.io they keep .html
const SHORT = location.hostname.endsWith(".vercel.app");
const pagePath = (file) => (SHORT ? { "studio.html": "studio", "builder.html": "questionnaires", "moodboard-builder.html": "moodboards", "moodboard.html": "moodboard", "index.html": "form", "": "form" }[file] ?? file : file);

// Old address: move over as soon as the new one answers. Its API only says ok to us, so a stranger's site can't pass for it.
if (location.origin === OLD_HOME) {
  const file = location.pathname.split("/").pop();
  fetch(STUDIO_HOME + "/api/upload", { signal: AbortSignal.timeout(4000) }).then((r) => r.json()).then((j) => {
    if (j.ok && j.mode) location.replace(`${STUDIO_HOME}/${{ "studio.html": "studio", "builder.html": "questionnaires", "moodboard-builder.html": "moodboards" }[file]}${location.search}`);
  }).catch(() => {});
}
if (SHORT) document.addEventListener("DOMContentLoaded", () => document.querySelectorAll('a[href$=".html"]').forEach((a) => { const h = a.getAttribute("href"); if (!h.includes("/")) a.setAttribute("href", pagePath(h)); }));
