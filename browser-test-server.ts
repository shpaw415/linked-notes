// Opt-in, loopback-test fixture ONLY. This file is not a plugin payload.
// Never attach this server to an endpoint or point it at real data.
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const base = await mkdtemp(join(tmpdir(), "linked-notes-browser-"));
if (!base.startsWith(join(tmpdir(), "linked-notes-browser-"))) throw new Error("unsafe_test_path");
const installed = process.argv.includes("--installed");
let source = import.meta.dir;
if (installed) {
  source = join(base, "payload"); const manifest = await Bun.file(new URL("open-bot.plugin.json", import.meta.url)).json();
  for (const file of manifest.files) {
    const path = join(source, file.source); await mkdir(join(path, ".."), { recursive: true });
    const bytes = await readFile("/usr/local/bin/ob-plugin-linked-notes-" + file.name);
    if (!bytes.equals(await readFile(new URL(file.source, import.meta.url)))) throw new Error("stale_installed_payload:" + file.name);
    await writeFile(path, bytes);
  }
}
const html = join(base, "frozen.html"), dataDir = join(base, "data");
await mkdir(dataDir, { mode: 0o700 });
const manifest = await Bun.file(new URL("open-bot.plugin.json", import.meta.url)).json();
const bundle = Bun.spawn(["bun", "build", "--compile", "--target=browser", join(source, installed ? manifest.dashboard.pages.ui : "server/index.html"), "--outfile", html], { stdout: "ignore", stderr: "inherit" });
if (await bundle.exited) throw new Error("fixture_bundle_failed");
const page = randomBytes(32).toString("hex"), owner = randomBytes(32).toString("hex");
const backend = installed ? "/usr/local/bin/ob-plugin-linked-notes-api-bundle.ts" : join(source, "server/api-bundle.ts");
const { createService } = await import(backend);
const seed = createService({ dataDir, pageToken: page, ownerToken: owner });
async function admin(path: string, body?: unknown) {
  const r = await seed.fetch(new Request("http://fixture/api/" + path, { method: body ? "POST" : "GET", headers: { "x-open-bot-page-token": page, "x-open-bot-owner-token": owner, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  if (!r.ok) throw new Error("fixture_seed_failed"); return r.json();
}
const vault = (await admin("admin/vaults", { name: "Atelier · Démonstration" })).vault;
const privateVault = (await admin("admin/vaults", { name: "Coffre privé de démonstration" })).vault;
const notes = [
  { path: "Accueil.md", content: "# L’espace des idées\n\nUn endroit calme pour réfléchir, écrire et relier ce qui compte.\n\n## Par où commencer ?\n\n- Explorer [[Projets/Lancement]]\n- Préparer les [[Réunions/Prochaine rencontre]]\n- Cultiver nos [[Idées/À explorer]]\n\n> Une note ne vit pas seule : elle fait partie d’une conversation.\n\n#équipe #bienvenue\n" },
  { path: "Projets/Lancement.md", content: "# Lancement du projet\n\nDe la première idée au prochain pas.\n\n## Une direction claire\n\nNous construisons un **espace de travail partagé**, simple et ouvert. Les notes s’organisent en dossiers et se connectent avec des liens.\n\nVoir aussi [[Accueil]] et [[Idées/À explorer]].\n\n## Les prochains pas\n\n- [x] Définir les intentions\n- [x] Relier les premières notes\n- [ ] Préparer la prochaine rencontre\n- [ ] Recueillir les idées de l’équipe\n\n> Le meilleur système est celui qui laisse de la place aux idées.\n\n#projet #équipe\n" },
  { path: "Réunions/Prochaine rencontre.md", content: "# Prochaine rencontre\n\n## Ordre du jour\n\n1. Faire le point sur [[Projets/Lancement]].\n2. Partager les [[Idées/À explorer]].\n3. Choisir le prochain petit pas.\n\n#équipe #réunion\n" },
  { path: "Idées/À explorer.md", content: "# À explorer\n\n- Une bibliothèque de ressources communes\n- Un carnet de décisions\n- Un espace pour les questions ouvertes\n\nRetour à [[Accueil]].\n\n#idées\n" },
];
for (const note of notes) await admin(`vaults/${vault.id}/notes`, note);
await admin(`vaults/${privateVault.id}/notes`, { path: "Isolé.md", content: "Donnée fictive : ne doit jamais apparaître pour les clients invités à l’autre coffre." });
const editorInvite = (await admin("admin/invites", { label: "Membre de démonstration", vaultId: vault.id, role: "editor" })).code;
const readerInvite = (await admin("admin/invites", { label: "Lecteur de démonstration", vaultId: vault.id, role: "reader" })).code;
const fixtureCredentials = {
  editor: { username: "fixture_editor", password: randomBytes(24).toString("base64url") },
  reader: { username: "fixture_reader", password: randomBytes(24).toString("base64url") },
};
seed.close();
const child = Bun.spawn(["bun", installed ? "/usr/local/bin/ob-plugin-linked-notes-server.ts" : join(source, "server/server.ts")], { env: { ...process.env, OPEN_BOT_PAGE_PORT: "0", OPEN_BOT_PAGE_TOKEN: page, OPEN_BOT_PAGE_OWNER_TOKEN: owner, OPEN_BOT_PAGE_UI: html, LINKED_NOTES_DATA_DIR: dataDir }, stdout: "pipe", stderr: "inherit" });
const reader = child.stdout.getReader(), first = await reader.read(); reader.releaseLock();
const line = new TextDecoder().decode(first.value).split("\n").find(l => l.startsWith('{"plugin":'));
if (!line) { child.kill(); throw new Error("fixture_child_boot_failed") }
const upstream = "http://127.0.0.1:" + JSON.parse(line).port;
const proxy = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
  const url = new URL(req.url);
  if (url.pathname === "/test-fixture") return Response.json({ editorInvite, readerInvite, ...fixtureCredentials }, { headers: { "cache-control": "no-store" } });
  const isOwner = url.pathname.startsWith("/owner/");
  if (!isOwner && !/^\/(client(?:\/|$)|client-api\/)/.test(url.pathname)) return new Response("not found", { status: 404 });
  const path = isOwner ? url.pathname.slice(6) : url.pathname;
  const headers = new Headers(req.headers); headers.delete("host"); headers.delete("x-open-bot-owner-token"); headers.delete("x-open-bot-page-token");
  headers.set("x-open-bot-page-token", page); if (isOwner) headers.set("x-open-bot-owner-token", owner);
  return fetch(upstream + path + url.search, { method: req.method, headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : req.body, redirect: "manual" });
} });
console.log(JSON.stringify({ ok: true, fixtureOnly: true, installedPayload: installed, url: `http://127.0.0.1:${proxy.port}`, dataDir: base }));
let stopping = false;
async function stop() {
  if (stopping) return; stopping = true; proxy.stop(true); child.kill(); await child.exited;
  if (!base.startsWith(join(tmpdir(), "linked-notes-browser-")) || base === tmpdir()) throw new Error("unsafe_cleanup");
  await rm(base, { recursive: true, force: true }); process.exit(0);
}
process.on("SIGTERM", stop); process.on("SIGINT", stop);
