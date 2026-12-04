// Installed-payload acceptance. Never seeds, clears or writes the live database.
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";

const base = await mkdtemp(join(tmpdir(), "linked-notes-release-"));
if (!base.startsWith(join(tmpdir(), "linked-notes-release-"))) throw new Error("unsafe_test_path");
const manifest = await Bun.file(new URL("open-bot.plugin.json", import.meta.url)).json();
const sourceMode = process.argv.includes("--source");
const payload = join(base, "payload"), dataDir = join(base, "data"), html = join(base, "frozen.html");
await mkdir(payload); await mkdir(dataDir, { mode: 0o700 });
let child: ReturnType<typeof Bun.spawn> | null = null, checks = 0;
const passed: string[] = [];
const check = (condition: unknown, message: string) => { checks++; assert(condition, message) };
try {
  for (const file of manifest.files) {
    const installed = "/usr/local/bin/ob-plugin-linked-notes-" + file.name;
    const destination = join(payload, file.source);
    await mkdir(join(destination, ".."), { recursive: true });
    const bytes = await readFile(sourceMode ? new URL(file.source, import.meta.url) : installed);
    check(bytes.equals(await readFile(new URL(file.source, import.meta.url))), "Installed bytes match release candidate: " + file.name);
    await writeFile(destination, bytes);
  }
  const bundler = Bun.spawn(["bun", "build", "--compile", "--target=browser", join(payload, manifest.dashboard.pages.ui), "--outfile", html], { stdout: "ignore", stderr: "pipe" });
  const buildError = await new Response(bundler.stderr).text();
  check(await bundler.exited === 0, "Installed frontend must compile: " + buildError.slice(0, 1000));
  const page = randomBytes(32).toString("hex"), owner = randomBytes(32).toString("hex");
  const env = { ...process.env, OPEN_BOT_PAGE_PORT: "0", OPEN_BOT_PAGE_TOKEN: page, OPEN_BOT_PAGE_OWNER_TOKEN: owner, OPEN_BOT_PAGE_UI: html, LINKED_NOTES_DATA_DIR: dataDir };
  async function start(usePlatformUI = true): Promise<string> {
    child = Bun.spawn(["bun", sourceMode ? join(payload, "server/server.ts") : "/usr/local/bin/ob-plugin-linked-notes-server.ts"], { env: { ...env, OPEN_BOT_PAGE_UI: usePlatformUI ? html : "" }, stdout: "pipe", stderr: "pipe" });
    const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
    const first = await Promise.race([reader.read(), Bun.sleep(10000).then(() => { throw new Error("server_start_timeout") })]);
    const line = new TextDecoder().decode(first.value).split("\n").find(l => l.startsWith('{"plugin":'));
    if (!line) throw new Error("installed_server_boot_failed");
    const port = JSON.parse(line).port; check(Number.isInteger(port) && port > 0 && (port < 4740 || port > 4759), "private ephemeral port");
    reader.releaseLock(); return "http://127.0.0.1:" + port;
  }
  let origin = await start();
  async function request(path: string, body?: unknown, method = body === undefined ? "GET" : "POST", session = "", asOwner = false, noPage = false) {
    const headers: Record<string, string> = {};
    if (!noPage) headers["x-open-bot-page-token"] = page;
    if (asOwner) headers["x-open-bot-owner-token"] = owner;
    if (session) headers["x-linked-notes-session"] = session;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(origin + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000) });
    const data = await res.json().catch(() => ({})); return { res, data };
  }
  const admin = (path: string, body?: unknown, method?: string) => request("/api/" + path, body, method, "", true);
  const client = (path: string, session: string, body?: unknown, method?: string) => request("/client-api/" + path, body, method, session);
  check((await admin("vaults")).data.vaults.length === 0, "default installation empty");
  for (const path of ["/", "/client/"]) {
    const response = await fetch(origin + path); const text = await response.text();
    check(response.status === 200 && text.includes("Linked Notes") && text.includes("<script"), "installed frozen UI route " + path);
    check(!/src=["'](?:app\.ts|\/_bun)/.test(text), "frozen UI is self-contained");
  }
  const a = (await admin("admin/vaults", { name: "Fictional Team" })).data.vault;
  const b = (await admin("admin/vaults", { name: "Fictional Private" })).data.vault;
  check(!!a?.id && !!b?.id, "two vaults created");
  const text = "# Café\n\n[[Second]] #équipe\n\n<script>window.injected=1</script>\n";
  let n = (await admin(`vaults/${a.id}/notes`, { path: "Folder/First.md", content: text })).data.note;
  const privateNote = (await admin(`vaults/${b.id}/notes`, { path: "Secret.md", content: "fictional isolated note" })).data.note;
  check(n.content === text && n.vaultId === a.id, "exact Markdown and vault id");
  const invite = (await admin("admin/invites", { label: "Fictional Editor", vaultId: a.id, role: "editor" })).data;
  const username = "fixture_editor", password = randomBytes(24).toString("base64url");
  const auth = await request("/client-api/register", { code: invite.code, username: "Fixture_Editor", password });
  check(auth.res.status === 201 && auth.data.token && !auth.data.accessCode && auth.data.user.username === username, "single-use invitation creates username/password account without an access code");
  let session = auth.data.token;
  check((await request("/client-api/register", { code: invite.code, username: "replayed_name", password })).res.status === 401, "invitation cannot be reused for another account");
  check((await request("/client-api/login", { code: invite.code })).res.status !== 200, "invitation alone is not a login credential");
  check((await client("vaults", session)).data.vaults.length === 1, "client only sees assigned vault");
  const repeated = await request("/client-api/login", { username: "FIXTURE_EDITOR", password });
  check(repeated.res.status === 200 && repeated.data.user.id === auth.data.user.id, "username/password reconnects case-insensitively");
  check((await request("/client-api/login", { username, password: randomBytes(24).toString("base64url") })).res.status === 401, "wrong password generic refusal");
  passed.push("invitation-signup-and-password-login");

  check((await request("/api/admin/state", undefined, "GET", "", false, true)).res.status === 401, "no page proof refused");
  check((await request("/api/admin/state")).res.status !== 200, "page proof alone not owner");
  check((await request("/client-api/vaults")).res.status === 401, "public list requires client login");
  for (const suffix of [`notes/${privateNote.id}`, `notes/${privateNote.id}/history`, "index", "export"]) {
    const result = await client(`vaults/${b.id}/${suffix}`, session); check([403, 404].includes(result.res.status), "cross-vault read refused " + suffix);
  }
  check([403,404].includes((await client(`vaults/${b.id}/import`, session, { notes: [] })).res.status), "cross-vault import refused");
  const ri = (await admin("admin/invites", { label: "Fictional Reader", vaultId: a.id, role: "reader" })).data;
  const reader = (await request("/client-api/register", { code: ri.code, username: "fixture_reader", password: randomBytes(24).toString("base64url") })).data.token;
  check((await client(`vaults/${a.id}/notes`, reader, { path: "No.md", content: "denied" })).res.status === 403, "reader write denied");
  check((await client(`vaults/${a.id}/notes/${n.id}`, reader)).data.note.content === text, "reader can read allowed content");
  const staleInvite = (await admin("admin/invites", { label: "Fictional Editor", userId: invite.userId, vaultId: a.id, role: "editor" })).data;
  await admin("admin/memberships", { userId: invite.userId, vaultId: a.id, role: "reader" }, "PUT");
  check((await request("/client-api/reset-password", { code: staleInvite.code, username, password: randomBytes(24).toString("base64url") })).res.status === 401, "permission downgrade revokes stale recovery invitation");
  check((await client(`vaults/${a.id}/notes`, session, { path: "Downgraded.md", content: "denied" })).res.status === 403, "existing session observes downgraded role");
  await admin("admin/memberships", { userId: invite.userId, vaultId: a.id, role: "editor" }, "PUT");
  passed.push("isolation-and-least-privilege");

  const edited = await client(`vaults/${a.id}/notes/${n.id}`, session, { path: n.path, content: "# Updated\n", revision: n.revision }, "PUT");
  check(edited.res.status === 200, "editor can update");
  check((await client(`vaults/${a.id}/notes/${n.id}`, session, { path: n.path, content: "stale overwrite", revision: n.revision }, "PUT")).res.status === 409, "CAS prevents lost update");
  n = edited.data.note;
  const revisions = (await client(`vaults/${a.id}/notes/${n.id}/history`, session)).data.revisions;
  check(revisions.length > 0, "history snapshots retained");
  const old = (await client(`vaults/${a.id}/notes/${n.id}/history/${revisions[0].id}`, session)).data.revision;
  check(old.content === text, "previous exact bytes retained");
  for (const path of ["../escape.md", "/absolute.md", "a\\b.md", "%2e%2e/escape.md", "a\u0000.md"]) check((await client(`vaults/${a.id}/notes`, session, { path, content: "no" })).res.status === 400, "unsafe path refused");
  check((await client(`vaults/${a.id}/notes`, session, { path: "Large.md", content: "a".repeat(256 * 1024 + 1) })).res.status === 413, "oversize note refused");
  const importing = await client(`vaults/${a.id}/import`, session, { notes: [{ path: "Added.md", content: "added" }, { path: n.path, content: "collision" }] });
  check(importing.res.status === 409, "import collision refused");
  check(!(await client(`vaults/${a.id}/notes`, session)).data.notes.some((x: any) => x.path === "Added.md"), "import failure is atomic");
  const trash = (await client(`vaults/${a.id}/notes/${n.id}`, session, { revision: n.revision }, "DELETE")).data.note;
  check(!!trash.deletedAt, "soft trash works");
  n = (await client(`vaults/${a.id}/notes/${n.id}/restore`, session, { revision: trash.revision })).data.note;
  check(n.deletedAt === null, "restore works");
  const exported = (await client(`vaults/${a.id}/export`, session)).data;
  check(exported.format === "linked-notes-v1" && exported.notes[0].content === "# Updated\n", "portable content export");
  const stateText = JSON.stringify((await admin("admin/state")).data);
  check(!JSON.stringify(exported).includes(password) && !stateText.includes(password) && !stateText.includes(invite.code) && !stateText.includes("$argon2"), "no plaintext password, password hash or invitation credential leakage");
  passed.push("hostile-input-concurrency-history-and-portability");

  const newPassword = randomBytes(24).toString("base64url");
  check((await client("change-password", session, { currentPassword: password, newPassword })).res.status === 200, "authenticated password change");
  check((await client("vaults", repeated.data.token)).res.status === 401, "password change revokes other sessions");
  check((await client("vaults", session)).res.status === 200, "password change keeps current session");
  check((await request("/client-api/login", { username, password })).res.status === 401, "old password no longer signs in");
  const recover = (await admin("admin/invites", { label: "Fictional Editor", userId: invite.userId, vaultId: a.id, role: "editor" })).data;
  check(recover.purpose === "reset", "owner recovery invitation has separate reset purpose");
  const resetPassword = randomBytes(24).toString("base64url");
  const reset = await request("/client-api/reset-password", { code: recover.code, username, password: resetPassword });
  check(reset.res.status === 200 && reset.data.user.id === auth.data.user.id, "one-time recovery preserves account identity");
  check((await client("vaults", session)).res.status === 401, "reset revokes prior sessions");
  session = reset.data.token;
  check((await request("/client-api/reset-password", { code: recover.code, username, password: newPassword })).res.status === 401, "recovery code cannot be reused");
  const bad = "unknown_" + randomBytes(4).toString("hex"), wrong = randomBytes(24).toString("base64url");
  for (let i = 0; i < 8; i++) check((await request("/client-api/login", { username: bad, password: wrong })).res.status === 401, "invalid username/password generic refusal");
  check((await request("/client-api/login", { username: bad, password: wrong })).res.status === 429, "persistent per-username throttle");
  child!.kill(); await child!.exited; child = null; origin = await start();
  check((await request("/client-api/login", { username: bad, password: wrong })).res.status === 429, "throttle survives process restart");
  check((await client(`vaults/${a.id}/notes/${n.id}`, session)).data.note.content === "# Updated\n", "state and session survive restart");
  await admin("admin/memberships", { userId: invite.userId, vaultId: a.id }, "DELETE");
  check([403,404].includes((await client(`vaults/${a.id}/notes/${n.id}`, session)).res.status), "membership removal effective immediately");
  await admin("admin/users/" + invite.userId, { disabled: true }, "PATCH");
  check((await client("vaults", session)).res.status === 401, "disabled session immediately invalid");
  check((await request("/client-api/login", { username, password: resetPassword })).res.status === 401, "disabled username/password invalid");
  child!.kill(); await child!.exited; child = null; origin = await start(false);
  const fallback = await fetch(origin + "/client/");
  check(fallback.status === 200 && (await fallback.text()).includes("Linked Notes"), "installed declared standalone UI also works without platform UI override");
  passed.push("restart-repeatability-and-revocation");
  console.log(JSON.stringify({ ok: true, assertions: checks, scenarios: passed, installedPayload: !sourceMode, candidatePayload: sourceMode, frozenUI: true }));
} finally {
  if (child) { child.kill(); await child.exited }
  assert(base.startsWith(join(tmpdir(), "linked-notes-release-")) && base !== tmpdir());
  await rm(base, { recursive: true, force: true });
}
