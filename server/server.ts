import { join } from "node:path";
import { homedir } from "node:os";
import { timingSafeEqual } from "node:crypto";
// The installer prefixes payload filenames. Bundle backend imports once at
// release time, then resolve that single sibling on both installation shapes.
const backendFile = import.meta.file.startsWith("ob-plugin-linked-notes-") ? "./ob-plugin-linked-notes-api-bundle.ts" : "./api-bundle.ts";
const { createService } = await import(backendFile) as typeof import("./api");

const port = Number(process.env.OPEN_BOT_PAGE_PORT ?? 4740);
const pageToken = process.env.OPEN_BOT_PAGE_TOKEN ?? "";
const ownerToken = process.env.OPEN_BOT_PAGE_OWNER_TOKEN ?? "";
const dataDir = process.env.LINKED_NOTES_DATA_DIR || join(homedir(), ".open-bot/pages-data/linked-notes");
const service = createService({ dataDir, pageToken, ownerToken });
const development = !pageToken || pageToken === "dev-preview";
function equal(value: string | null, expected: string): boolean {
  if (!value || !expected) return false;
  const a = Buffer.from(value), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
const headers = {
  "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};
async function clientURL(): Promise<Response> {
  const binary = Bun.which("ob-plugin");
  if (!binary) return Response.json({ url: null }, { headers });
  const child = Bun.spawn([binary, "endpoint", "linked-notes", "url"], { stdout: "pipe", stderr: "ignore" });
  const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
  try {
    const text = (await new Response(child.stdout).text()).trim();
    if (await child.exited !== 0 || text.length > 2048) return Response.json({ url: null }, { headers });
    const url = new URL(text);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return Response.json({ url: null }, { headers });
    url.pathname = url.pathname.replace(/\/$/, "") + "/client/";
    return Response.json({ url: url.href }, { headers });
  } catch { return Response.json({ url: null }, { headers }) }
  finally { clearTimeout(timeout) }
}

// No notes or credentials are embedded in the public shell. All data APIs
// enforce the page/owner proof or an independently authenticated client session.
const html = process.env.OPEN_BOT_PAGE_UI || join(import.meta.dir,
  import.meta.file.startsWith("ob-plugin-linked-notes-") ? "ob-plugin-linked-notes-frozen.html" : "frozen.html");
const frozen = (req: Request) => {
  if (req.method !== "GET" && req.method !== "HEAD") return new Response("method not allowed", { status: 405, headers });
  return new Response(Bun.file(html), { headers: { ...headers, "content-type": "text/html; charset=utf-8" } });
};
const routes = { "/": frozen, "/client/": frozen };
const server = Bun.serve({
  port, routes, maxRequestBodySize: 2 * 1024 * 1024,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/healthz") return Response.json({ ok: true }, { headers });
    if (path === "/client") return new Response(null, { status: 307, headers: { ...headers, location: "client/" } });
    if (path === "/api/admin/client-url" && req.method === "GET") {
      if (!development && (!equal(req.headers.get("x-open-bot-page-token"), pageToken) || !equal(req.headers.get("x-open-bot-owner-token"), ownerToken))) return Response.json({ error: "unauthorized" }, { status: 401, headers });
      return clientURL();
    }
    return service.fetch(req);
  },
});
console.log(JSON.stringify({ plugin: "linked-notes", port: server.port }));
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => { server.stop(true); service.close(); process.exit(0) });
