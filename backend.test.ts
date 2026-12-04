import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createService } from "./server/api";
import { hash, LIMITS } from "./server/security";

const random = () => randomBytes(32).toString("hex");
const password = "  fixture passphrase  ";
const newPassword = "replacement fixture passphrase";
const usernameFor = (id: string) => `tester-${id}`;
type Login = { user: { username: string }; password: string };
const roots: string[] = [], services: ReturnType<typeof createService>[] = [];
type Call = { method?: string; body?: unknown; token?: string; headers?: Record<string, string | null> };
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "linked-notes-backend-")); roots.push(root);
  const dataDir = join(root, "private"), pageToken = random(), ownerToken = random();
  let service = createService({ dataDir, pageToken, ownerToken }); services.push(service);
  const headers = (path: string, options: Call = {}) => {
    const h = new Headers({ "x-open-bot-page-token": pageToken });
    if (path.startsWith("/api/")) h.set("x-open-bot-owner-token", ownerToken);
    if (options.token) h.set("x-linked-notes-session", options.token);
    if (options.body !== undefined) h.set("content-type", "application/json");
    for (const [name, value] of Object.entries(options.headers ?? {})) value === null ? h.delete(name) : h.set(name, value);
    return h;
  };
  const raw = (req: Request) => service.fetch(req);
  const call = async (path: string, options: Call = {}) => {
    const response = await raw(new Request(`https://notes.invalid${path}`, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers: headers(path, options), body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }));
    const data: any = await response.json();
    return { response, data, status: response.status };
  };
  const vault = async (name = "Example vault") => {
    const result = await call("/api/admin/vaults", { body: { name } });
    expect(result.status).toBe(201); return result.data.vault;
  };
  const invite = async (vaultId: string, role = "editor", userId?: string) => {
    const result = await call("/api/admin/invites", { body: { label: "Example collaborator", vaultId, role, ...(userId ? { userId } : {}) } });
    expect(result.status).toBe(201); return result.data;
  };
  const login = (auth: Login) => call("/client-api/login", { body: { username: auth.user.username, password: auth.password } });
  const register = (code: unknown, username = "test-user", chosen = password) => call("/client-api/register", { body: { code, username, password: chosen } });
  const reset = (code: string, auth: Login, chosen = newPassword) => call("/client-api/reset-password", { body: { code, username: auth.user.username, password: chosen } });
  const client = async (vaultId: string, role = "editor") => {
    const invitation = await invite(vaultId, role), result = await register(invitation.code, usernameFor(invitation.userId));
    expect(result.status).toBe(201); return { ...result.data, invitation, password };
  };
  const note = async (vaultId: string, path = "Start.md", content = "# Example\n[[Other]] #tag") => {
    const result = await call(`/api/vaults/${vaultId}/notes`, { body: { path, content } });
    expect(result.status).toBe(201); return result.data.note;
  };
  return { root, dataDir, pageToken, ownerToken, call, raw, headers, vault, invite, login, register, reset, client, note,
    close: () => service.close(), reopen: () => { service.close(); service = createService({ dataDir, pageToken, ownerToken }); services.push(service); },
  };
}
afterEach(() => {
  for (const service of services.splice(0)) service.close();
  setSystemTime();
  for (const root of roots.splice(0)) {
    if (dirname(root) !== tmpdir() || !basename(root).startsWith("linked-notes-backend-")) throw new Error("unsafe_test_cleanup");
    rmSync(root, { recursive: true, force: true });
  }
});
const expectError = (result: { status: number; data: any }, status: number, error: string) => {
  expect(result.status).toBe(status); expect(result.data).toEqual({ error });
};

describe("proxy, owner and request security", () => {
  test("all API routes need the proxy and independent owner credential; no header magic", async () => {
    const f = fixture();
    for (const headers of [
      { "x-open-bot-page-token": null }, { "x-open-bot-owner-token": null },
      { "x-open-bot-page-token": "dev-preview" }, { "x-open-bot-owner-token": "dev-preview" },
      { "x-open-bot-page-token": random() }, { "x-open-bot-owner-token": random() },
    ]) expectError(await f.call("/api/admin/state", { headers }), 401, "unauthorized");
    expectError(await f.call(`/api/admin/state?ownerToken=${f.ownerToken}`, { headers: { "x-open-bot-owner-token": null } }), 401, "unauthorized");
    expectError(await f.call("/client-api/login", { body: { username: "test-user", password }, headers: { "x-open-bot-page-token": null } }), 401, "unauthorized");
    expect((await f.call("/api/admin/state")).data).toEqual({ vaults: [], users: [], memberships: [], invites: [] });
    const response = (await f.call("/api/admin/state")).response;
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
  });
  test("production misconfiguration fails closed, dev mode is configuration-only, close is idempotent", async () => {
    const f = fixture();
    const misconfigured = createService({ dataDir: join(f.root, "unused"), pageToken: random(), ownerToken: "" });
    expect((await misconfigured.fetch(new Request("https://notes.invalid/api/admin/state"))).status).toBe(503);
    expect(existsSync(join(f.root, "unused"))).toBe(false); misconfigured.close();
    for (const pageToken of ["", "dev-preview"]) {
      const service = createService({ dataDir: join(f.root, `dev-${random()}`), pageToken, ownerToken: "" }); services.push(service);
      expect((await service.fetch(new Request("https://notes.invalid/api/admin/state"))).status).toBe(200);
    }
    f.close(); f.close(); expectError(await f.call("/api/admin/state"), 503, "unavailable");
  });
  test("JSON-only writes, strict objects/fields, invalid UTF-8, no error detail or HTML interpretation", async () => {
    const f = fixture(), v = await f.vault(), path = `/api/vaults/${v.id}/notes`;
    expectError(await f.call(path, { body: { path: "a.md", content: "a" }, headers: { "content-type": "text/plain" } }), 400, "json_required");
    for (const body of [[], null, 1, { path: "a.md", content: "a", extra: true }]) expectError(await f.call(path, { body }), 400, "invalid_request");
    for (const body of ["{", "", "\ufffd"]) {
      const response = await f.raw(new Request(`https://notes.invalid${path}`, { method: "POST", headers: f.headers(path, { body: {} }), body }));
      expect(response.status).toBe(400); expect(await response.json()).toEqual({ error: "invalid_json" });
    }
    const invalid = await f.raw(new Request(`https://notes.invalid${path}`, { method: "POST", headers: f.headers(path, { body: {} }), body: new Uint8Array([0xff]) }));
    expect(invalid.status).toBe(400);
    const n = await f.note(v.id, "HTML.md", "<script>alert('example')</script>");
    expect((await f.call(`${path}/${n.id}`)).data.note.content).toBe("<script>alert('example')</script>");
    expectError(await f.call("/api/missing"), 404, "not_found");
    expectError(await f.call(`/api/vaults/${v.id}/notes/%2fetc`), 400, "invalid_path");
  });
  test("real streamed byte limits apply without Content-Length and despite a false smaller value", async () => {
    const f = fixture(), v = await f.vault(), path = `/api/vaults/${v.id}/import`;
    for (const declared of [null, "0"]) {
      let cancelled = false, pulls = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) { pulls++; controller.enqueue(new Uint8Array(64 * 1024)); }, cancel() { cancelled = true; },
      });
      const headers = f.headers(path, { body: {}, headers: { "content-length": declared } });
      const response = await f.raw(new Request(`https://notes.invalid${path}`, { method: "POST", headers, body: stream }));
      expect(response.status).toBe(413); expect(await response.json()).toEqual({ error: "body_too_large" });
      expect(cancelled).toBe(true); expect(pulls).toBeLessThanOrEqual(35);
    }
    expectError(await f.call(path, { body: {}, headers: { "content-length": String(LIMITS.request + 1) } }), 413, "body_too_large");
    expect((await f.call(`/api/vaults/${v.id}/notes`)).data.notes).toEqual([]);
  });
  test("private filesystem modes and database symlink/hardlink guards", async () => {
    const mask = process.umask(0o022), f = fixture();
    try {
      expect(process.umask()).toBe(0o022);
      expect(lstatSync(f.dataDir).mode & 0o777).toBe(0o700);
      for (const name of readdirSync(f.dataDir)) expect(lstatSync(join(f.dataDir, name)).mode & 0o777).toBe(0o600);
      const target = join(f.root, "target"); writeFileSync(target, "example");
      for (const kind of ["symlink", "hardlink"]) {
        const dir = join(f.root, kind); mkdirSync(dir);
        const file = join(dir, "linked-notes.sqlite");
        if (kind === "symlink") symlinkSync(target, file); else linkSync(target, file);
        expect(() => createService({ dataDir: dir, pageToken: random(), ownerToken: random() })).toThrow("unsafe_database_file");
      }
      symlinkSync(f.dataDir, join(f.root, "alias"));
      expect(() => createService({ dataDir: join(f.root, "alias"), pageToken: random(), ownerToken: random() })).toThrow("unsafe_data_directory");
      expect(readFileSync(target, "utf8")).toBe("example");
    } finally { process.umask(mask); }
  });
});

describe("credentials, durable sessions and throttling", () => {
  test("single-use invitation redemption, only hashes at rest, secret-free admin lists and exports", async () => {
    const f = fixture(), v = await f.vault(), invitation = await f.invite(v.id);
    expect(invitation.code).toMatch(/^ln-invite-[a-f0-9]{64}$/);
    expect(invitation.purpose).toBe("signup");
    expect(invitation.expiresAt - Date.now()).toBeGreaterThan(86_399_000);
    expect((await f.call("/api/admin/state")).data.memberships).toEqual([]);
    const results = await Promise.all([f.register(invitation.code), f.register(invitation.code)]);
    expect(results.map(r => r.status).sort()).toEqual([201, 401]);
    const auth = { ...results.find(r => r.status === 201)!.data, password };
    expect(auth.accessCode).toBeUndefined(); expect(auth.token).toMatch(/^ln-session-[a-f0-9]{64}$/);
    expect(auth.expiresAt - Date.now()).toBeGreaterThan(28_799_000);
    expect((await f.login(auth)).data.accessCode).toBeUndefined();
    const state = (await f.call("/api/admin/state")).data;
    expect(state.invites[0].usedAt).toBeNumber(); expect(state.users[0].disabled).toBe(false);
    expect(state.memberships).toEqual([{ userId: invitation.userId, vaultId: v.id, role: "editor" }]);
    const serialized = JSON.stringify(state);
    for (const sensitive of ["codeHash", "accessHash", "passwordHash", "sessions", password, auth.token, invitation.code]) expect(serialized).not.toContain(sensitive);
    for (const filename of readdirSync(f.dataDir)) {
      const content = readFileSync(join(f.dataDir, filename));
      for (const value of [invitation.code, password, auth.token]) expect(content.includes(Buffer.from(value))).toBe(false);
    }
    f.reopen();
    expect((await f.call("/client-api/me", { token: auth.token })).data.user.id).toBe(invitation.userId);
    expectError(await f.register(invitation.code), 401, "unauthorized");
    expect((await f.login(auth)).status).toBe(200);
    const exported = (await f.call(`/client-api/vaults/${v.id}/export`, { token: auth.token })).data;
    expect(exported).toEqual({ format: "linked-notes-v1", vault: { name: v.name }, notes: [] });
  });
  test("credentials in URL, cookie, Authorization, page or owner token cannot substitute for a session", async () => {
    const f = fixture(), v = await f.vault(), auth = await f.client(v.id);
    for (const options of [
      { headers: { authorization: `Bearer ${auth.token}` } }, { headers: { cookie: `session=${auth.token}` } },
      { headers: { "x-linked-notes-session": auth.invitation.code } },
      { headers: { "x-linked-notes-session": auth.password.trim() } },
      { headers: { "x-linked-notes-session": f.ownerToken } },
    ]) expectError(await f.call(`/client-api/me?token=${auth.token}`, options), 401, "unauthorized");
    expectError(await f.call("/api/admin/state", { token: auth.token, headers: { "x-open-bot-owner-token": null } }), 401, "unauthorized");
    expectError(await f.call("/client-api/admin/state", { token: auth.token }), 404, "not_found");
    expect((await f.call("/client-api/logout", { token: auth.token, body: {} })).data).toEqual({ ok: true });
    expectError(await f.call("/client-api/me", { token: auth.token }), 401, "unauthorized");
    expect((await f.login(auth)).status).toBe(200);
  });
  test("password change revokes old password and OTHER sessions, not the calling session", async () => {
    const f = fixture(), v = await f.vault(), auth = await f.client(v.id), other = (await f.login(auth)).data;
    const rotated = await f.call("/client-api/change-password", { body: { currentPassword: password, newPassword }, token: auth.token });
    expect(rotated.status).toBe(200); expect(rotated.data).toEqual({ ok: true });
    expectError(await f.login(auth), 401, "unauthorized");
    expectError(await f.call("/client-api/me", { token: other.token }), 401, "unauthorized");
    expect((await f.call("/client-api/me", { token: auth.token })).status).toBe(200);
    f.reopen(); expect((await f.login({ ...auth, password: newPassword })).status).toBe(200);
  });
  test("owner disable immediately invalidates sessions, password and pending invites; enable does not restore credentials", async () => {
    const f = fixture(), v = await f.vault(), auth = await f.client(v.id), recovery = await f.invite(v.id, "reader", auth.user.id);
    expect((await f.call(`/api/admin/users/${auth.user.id}`, { method: "PATCH", body: { disabled: true } })).status).toBe(200);
    expectError(await f.call("/client-api/me", { token: auth.token }), 401, "unauthorized");
    expectError(await f.login(auth), 401, "unauthorized"); expectError(await f.reset(recovery.code, auth), 401, "unauthorized");
    expectError(await f.call("/api/admin/invites", { body: { label: "Recovery", vaultId: v.id, role: "reader", userId: auth.user.id } }), 409, "user_disabled");
    await f.call(`/api/admin/users/${auth.user.id}`, { method: "PATCH", body: { disabled: false } });
    expectError(await f.login(auth), 401, "unauthorized"); expectError(await f.reset(recovery.code, auth), 401, "unauthorized");
    const fresh = await f.invite(v.id, "editor", auth.user.id); expect((await f.reset(fresh.code, auth)).status).toBe(200);
  });
  test("recovery preserves other memberships and only rotates when redeemed; invite revoke is immediate", async () => {
    const f = fixture(), a = await f.vault("A"), b = await f.vault("B"), auth = await f.client(a.id);
    await f.call("/api/admin/memberships", { method: "PUT", body: { userId: auth.user.id, vaultId: b.id, role: "reader" } });
    const recovery = await f.invite(a.id, "reader", auth.user.id);
    expect((await f.call("/client-api/me", { token: auth.token })).status).toBe(200);
    expect((await f.login(auth)).status).toBe(200);
    const cancelled = await f.invite(a.id, "reader", auth.user.id);
    await f.call(`/api/admin/invites/${cancelled.id}`, { method: "DELETE", body: {} });
    expectError(await f.reset(cancelled.code, auth), 401, "unauthorized");
    const redeemed = await f.reset(recovery.code, auth); expect(redeemed.status).toBe(200);
    expectError(await f.call("/client-api/me", { token: auth.token }), 401, "unauthorized");
    expectError(await f.login(auth), 401, "unauthorized");
    expect((await f.call("/client-api/vaults", { token: redeemed.data.token })).data.vaults.map((v: any) => [v.name, v.role])).toEqual([["A", "reader"], ["B", "reader"]]);
    expect((await f.call("/api/admin/state")).data.users).toHaveLength(1);
  });
  for (const method of ["PUT", "DELETE"] as const) {
    test(`membership ${method} revokes stale exact-vault invitations without blocking explicit re-invitation`, async () => {
      const f = fixture(), a = await f.vault("A"), b = await f.vault("B"), auth = await f.client(a.id);
      const staleEditor = await f.invite(a.id, "editor", auth.user.id), staleReader = await f.invite(a.id, "reader", auth.user.id);
      const otherVault = await f.invite(b.id, "reader", auth.user.id), otherUser = await f.invite(a.id, "editor");
      const change = { userId: auth.user.id, vaultId: a.id, ...(method === "PUT" ? { role: "reader" } : {}) };
      const updated = await f.call("/api/admin/memberships", { method, body: change });
      expect(updated.status).toBe(200); expect(updated.data).toEqual({ ok: true });
      f.reopen();
      for (const invite of [staleEditor, staleReader]) expectError(await f.reset(invite.code, auth), 401, "unauthorized");
      expect((await f.call("/client-api/me", { token: auth.token })).status).toBe(200);
      expect((await f.login(auth)).status).toBe(200);
      expectError(await f.call(`/client-api/vaults/${a.id}/notes`, { token: auth.token, body: { path: "Escalated.md", content: "blocked" } }), 403, "forbidden");
      const vaults = (await f.call("/client-api/vaults", { token: auth.token })).data.vaults;
      expect(vaults.map((v: any) => [v.id, v.role])).toEqual(method === "PUT" ? [[a.id, "reader"]] : []);
      const state = (await f.call("/api/admin/state")).data;
      for (const invitation of [staleEditor, staleReader]) {
        expect(state.invites.find((i: any) => i.id === invitation.id)).toMatchObject({ usedAt: null, revoked: true });
      }
      for (const invitation of [otherVault, otherUser]) {
        expect(state.invites.find((i: any) => i.id === invitation.id)).toMatchObject({ usedAt: null, revoked: false });
      }
      expect(state.invites.find((i: any) => i.id === auth.invitation.id)).toMatchObject({ usedAt: expect.any(Number), revoked: false });
      const otherRedeemed = await f.reset(otherVault.code, auth); expect(otherRedeemed.status).toBe(200);
      expect((await f.call("/client-api/vaults", { token: otherRedeemed.data.token })).data.vaults.map((v: any) => [v.id, v.role]))
        .toEqual(method === "PUT" ? [[a.id, "reader"], [b.id, "reader"]] : [[b.id, "reader"]]);
      const fresh = await f.invite(a.id, "editor", auth.user.id), recovered = await f.reset(fresh.code, auth);
      expect(recovered.status).toBe(200);
      expect((await f.call("/client-api/vaults", { token: recovered.data.token })).data.vaults.map((v: any) => [v.id, v.role])).toEqual([[a.id, "editor"], [b.id, "reader"]]);
      expect((await f.register(otherUser.code)).status).toBe(201);
    });
    test(`membership ${method} revocation rolls back atomically on a database failure`, async () => {
      const f = fixture(), v = await f.vault(), auth = await f.client(v.id), pending = await f.invite(v.id, "editor", auth.user.id);
      const db = new Database(join(f.dataDir, "linked-notes.sqlite"));
      const body = { userId: auth.user.id, vaultId: v.id, ...(method === "PUT" ? { role: "reader" } : {}) };
      try {
        db.exec("CREATE TRIGGER reject_invite_revocation BEFORE UPDATE OF revoked ON invites WHEN OLD.usedAt IS NULL AND NEW.revoked=1 BEGIN SELECT RAISE(ABORT,'test_atomicity'); END");
        expectError(await f.call("/api/admin/memberships", { method, body }), 503, "unavailable");
        const state = (await f.call("/api/admin/state")).data;
        expect(state.memberships).toEqual([{ userId: auth.user.id, vaultId: v.id, role: "editor" }]);
        expect(state.invites.find((i: any) => i.id === pending.id)).toMatchObject({ usedAt: null, revoked: false });
        expect((await f.call("/client-api/vaults", { token: auth.token })).data.vaults[0].role).toBe("editor");
        db.exec("DROP TRIGGER reject_invite_revocation");
        expect((await f.call("/api/admin/memberships", { method, body })).status).toBe(200);
        expectError(await f.reset(pending.code, auth), 401, "unauthorized");
      } finally { db.close(); }
    });
  }
  test("expiration and a maximum of ten sessions are durable", async () => {
    const base = Date.now(); setSystemTime(new Date(base));
    const f = fixture(), v = await f.vault(), auth = await f.client(v.id), tokens = [auth.token];
    for (let i = 0; i < 8; i++) { const result = await f.login(auth); expect(result.status).toBe(200); tokens.push(result.data.token); }
    setSystemTime(new Date(base + 16 * 60_000));
    for (let i = 0; i < 3; i++) { const result = await f.login(auth); expect(result.status).toBe(200); tokens.push(result.data.token); }
    f.reopen();
    const statuses = await Promise.all(tokens.map(token => f.call("/client-api/me", { token }).then(r => r.status)));
    expect(statuses.slice(0, 2)).toEqual([401, 401]); expect(statuses.slice(2)).toEqual(Array(10).fill(200));
    setSystemTime(new Date(base + 9 * 60 * 60_000));
    expectError(await f.call("/client-api/me", { token: tokens.at(-1) }), 401, "unauthorized");
    const invitation = await f.invite(v.id);
    setSystemTime(new Date(base + 34 * 60 * 60_000));
    expectError(await f.register(invitation.code), 401, "unauthorized");
  }, 20_000);
  test("invalid, used, expired and revoked codes share the same generic failure", async () => {
    const f = fixture(), v = await f.vault(), invitation = await f.invite(v.id);
    await f.call(`/api/admin/invites/${invitation.id}`, { method: "DELETE", body: {} });
    for (const code of [invitation.code, `ln-invite-${random()}`, `ln-access-${random()}`, "not-a-code", "", null]) {
      expectError(await f.register(code), 401, "unauthorized");
    }
  });
  test("per-code attempts and global attempts survive restarts without trusting forwarding headers", async () => {
    const base = Date.now(); setSystemTime(new Date(base));
    const f = fixture(), bad = `ln-invite-${random()}`;
    for (let i = 0; i < 8; i++) expectError(await f.register(bad), 401, "unauthorized");
    f.reopen(); expectError(await f.register(bad), 429, "rate_limited");
    setSystemTime(new Date(base + 16 * 60_000)); expectError(await f.register(bad), 401, "unauthorized");
    for (let i = 0; i < 59; i++) expectError(await f.call("/client-api/register", { body: { code: `ln-invite-${random()}`, username: "test-user", password }, headers: { "x-forwarded-for": `192.0.2.${i}` } }), 401, "unauthorized");
    f.reopen(); expectError(await f.register(`ln-invite-${random()}`), 429, "rate_limited");
    setSystemTime(new Date(base + 17 * 60_000)); expectError(await f.register(`ln-invite-${random()}`), 401, "unauthorized");
    const db = new Database(join(f.dataDir, "linked-notes.sqlite"), { readonly: true });
    try { expect((db.query("SELECT COUNT(*) AS n FROM throttles").get() as { n: number }).n).toBeLessThanOrEqual(62); }
    finally { db.close(); }
  });
  test("bounded stale pruning cannot keep expired buckets from resetting correctly", async () => {
    const f = fixture(), now = Date.now(), bad = `ln-invite-${random()}`;
    const db = new Database(join(f.dataDir, "linked-notes.sqlite"));
    try {
      const insert = db.query("INSERT INTO throttles(bucket,count,resetAt) VALUES(?,99,?)");
      db.transaction(() => { for (let i = 0; i < 300; i++) insert.run(`stale-${i}`, now - 1000); insert.run("global", now - 1); insert.run(`code:${hash(bad)}`, now - 1); })();
    } finally { db.close(); }
    for (let i = 0; i < 8; i++) expectError(await f.register(bad), 401, "unauthorized");
    expectError(await f.register(bad), 429, "rate_limited");
  });
  test("sliding per-code windows cannot be doubled at a reset boundary", async () => {
    const base = Date.now(); setSystemTime(new Date(base));
    const f = fixture(), code = `ln-invite-${random()}`;
    expectError(await f.register(code), 401, "unauthorized");
    setSystemTime(new Date(base + 899_000));
    for (let i = 0; i < 7; i++) expectError(await f.register(code), 401, "unauthorized");
    setSystemTime(new Date(base + 901_000)); f.reopen();
    expectError(await f.register(code), 401, "unauthorized");
    expectError(await f.register(code), 429, "rate_limited");
  });
  test("global login budget also covers malformed JSON before it is parsed", async () => {
    const base = Date.now(); setSystemTime(new Date(base));
    const f = fixture(), path = "/client-api/login";
    for (let i = 0; i < 60; i++) {
      const response = await f.raw(new Request(`https://notes.invalid${path}`, { method: "POST", headers: f.headers(path, { body: {} }), body: "{" }));
      expect(response.status).toBe(400);
    }
    f.reopen(); expectError(await f.register(`ln-invite-${random()}`), 429, "rate_limited");
    setSystemTime(new Date(base + 60_001)); expectError(await f.register(`ln-invite-${random()}`), 401, "unauthorized");
  });
  test("global login window is sliding rather than a double-burst fixed counter", async () => {
    const base = Date.now(); setSystemTime(new Date(base));
    const f = fixture(); expectError(await f.register(`ln-invite-${random()}`), 401, "unauthorized");
    setSystemTime(new Date(base + 59_000));
    for (let i = 0; i < 59; i++) expectError(await f.register(`ln-invite-${random()}`), 401, "unauthorized");
    setSystemTime(new Date(base + 61_000));
    expectError(await f.register(`ln-invite-${random()}`), 401, "unauthorized");
    expectError(await f.register(`ln-invite-${random()}`), 429, "rate_limited");
  });
  test("an expired recovery code leaves existing credentials intact, exact session expiry is enforced", async () => {
    const base = Date.now(); setSystemTime(new Date(base));
    const f = fixture(), v = await f.vault(), auth = await f.client(v.id), recovery = await f.invite(v.id, "reader", auth.user.id);
    setSystemTime(new Date(auth.expiresAt)); expectError(await f.call("/client-api/me", { token: auth.token }), 401, "unauthorized");
    setSystemTime(new Date(base + 23 * 60 * 60_000));
    const existing = await f.login(auth); expect(existing.status).toBe(200);
    setSystemTime(new Date(recovery.expiresAt)); expectError(await f.reset(recovery.code, auth), 401, "unauthorized");
    expect((await f.call("/client-api/me", { token: existing.data.token })).status).toBe(200);
    expect((await f.login(auth)).status).toBe(200);
    expect((await f.call("/client-api/vaults", { token: existing.data.token })).data.vaults[0].role).toBe("editor");
  });
});

describe("per-vault authorization and revision journal", () => {
  test("memberships are explicit and checked on every route, readers cannot mutate", async () => {
    const f = fixture(), a = await f.vault("A"), b = await f.vault("B"), note = await f.note(a.id), other = await f.note(b.id), reader = await f.client(a.id, "reader");
    await f.call(`/api/vaults/${a.id}/notes/${note.id}`, { method: "PUT", body: { path: note.path, content: "changed", revision: 1 } });
    const prefix = `/client-api/vaults/${a.id}`, token = reader.token;
    const history = (await f.call(`${prefix}/notes/${note.id}/history`, { token })).data.revisions;
    for (const tail of ["notes", `notes/${note.id}`, `notes/${note.id}/history`, `notes/${note.id}/history/${history[0].id}`, "index", "export"]) {
      expect((await f.call(`${prefix}/${tail}`, { token })).status).toBe(200);
    }
    for (const [tail, method] of [["notes", "POST"], [`notes/${note.id}`, "PUT"], [`notes/${note.id}`, "DELETE"], [`notes/${note.id}/restore`, "POST"], ["import", "POST"]]) {
      expectError(await f.call(`${prefix}/${tail}`, { method, body: {}, token }), 403, "forbidden");
    }
    expect((await f.call("/client-api/vaults", { token })).data.vaults.map((v: any) => v.id)).toEqual([a.id]);
    for (const tail of ["notes", `notes/${other.id}`, `notes/${other.id}/history`, "index", "export"]) {
      expectError(await f.call(`/client-api/vaults/${b.id}/${tail}`, { token }), 403, "forbidden");
    }
    expectError(await f.call(`${prefix}/notes/${other.id}`, { token }), 404, "not_found");
    await f.call("/api/admin/memberships", { method: "DELETE", body: { userId: reader.user.id, vaultId: a.id } });
    expectError(await f.call(`${prefix}/export`, { token }), 403, "forbidden");
    expect((await f.call("/client-api/vaults", { token })).data.vaults).toEqual([]);
  });
  test("editor writes retain ID, enforce CAS, snapshot real old values and cannot cross-vault IDs", async () => {
    const f = fixture(), v = await f.vault(), b = await f.vault("Other"), editor = await f.client(v.id), token = editor.token;
    const created = await f.call(`/client-api/vaults/${v.id}/notes`, { body: { path: "Folder/Old.md", content: "first" }, token });
    expect(created.status).toBe(201); const n = created.data.note;
    const path = `/client-api/vaults/${v.id}/notes/${n.id}`;
    const results = await Promise.all(["second", "concurrent"].map(content => f.call(path, { method: "PUT", body: { path: "New.md", content, revision: 1 }, token })));
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    const current = results.find(r => r.status === 200)!.data.note;
    expect(current.id).toBe(n.id); expect(current.revision).toBe(2);
    const history = (await f.call(`${path}/history`, { token })).data.revisions;
    expect(history).toHaveLength(1); expect(history[0].content).toBeUndefined(); expect(history[0].actor).toBe(editor.user.id);
    expect((await f.call(`${path}/history/${history[0].id}`, { token })).data.revision).toEqual({ ...history[0], content: "first" });
    await f.call("/api/admin/memberships", { method: "PUT", body: { userId: editor.user.id, vaultId: b.id, role: "editor" } });
    expectError(await f.call(`/client-api/vaults/${b.id}/notes/${n.id}`, { method: "PUT", body: { path: "Bad.md", content: "bad", revision: 2 }, token }), 404, "not_found");
    expectError(await f.call(`/client-api/vaults/${b.id}/notes/${n.id}/history/${history[0].id}`, { token }), 404, "not_found");
    expect((await f.call(path, { token })).data.note).toEqual(current);
  });
  test("body-await authorization races recheck membership, session and account state", async () => {
    const f = fixture(), v = await f.vault(), auth = await f.client(v.id), path = `/client-api/vaults/${v.id}/notes`;
    for (const action of ["membership", "disable"]) {
      if (action === "disable") await f.call("/api/admin/memberships", { method: "PUT", body: { userId: auth.user.id, vaultId: v.id, role: "editor" } });
      let supply!: (chunk: Uint8Array) => void;
      const stream = new ReadableStream<Uint8Array>({ start(controller) { supply = chunk => { controller.enqueue(chunk); controller.close(); }; } });
      const pending = f.raw(new Request(`https://notes.invalid${path}`, { method: "POST", headers: f.headers(path, { body: {}, token: auth.token }), body: stream }));
      if (action === "membership") await f.call("/api/admin/memberships", { method: "DELETE", body: { userId: auth.user.id, vaultId: v.id } });
      else await f.call(`/api/admin/users/${auth.user.id}`, { method: "PATCH", body: { disabled: true } });
      supply(new TextEncoder().encode(JSON.stringify({ path: "Race.md", content: "blocked" })));
      expect((await pending).status).toBe(action === "membership" ? 403 : 401);
    }
    expect((await f.call(`/api/vaults/${v.id}/notes`)).data.notes).toEqual([]);
  });
  test("trash, path conflicts on restore and metadata-only lists, search/export exclude trash", async () => {
    const f = fixture(), v = await f.vault(), n = await f.note(v.id), path = `/api/vaults/${v.id}/notes/${n.id}`;
    const trashed = await f.call(path, { method: "DELETE", body: { revision: 1 } });
    expect(trashed.data.note.revision).toBe(2); expect(trashed.data.note.deletedAt).toBeNumber();
    expect((await f.call(`/api/vaults/${v.id}/notes`)).data.notes[0].content).toBeUndefined();
    expect((await f.call(`/api/vaults/${v.id}/index`)).data.notes).toEqual([]);
    expect((await f.call(`/api/vaults/${v.id}/export`)).data.notes).toEqual([]);
    expect((await f.call("/api/vaults")).data.vaults[0].noteCount).toBe(0);
    expectError(await f.call(path, { method: "PUT", body: { path: n.path, content: "x", revision: 2 } }), 409, "note_deleted");
    const occupied = await f.note(v.id, n.path, "replacement");
    expectError(await f.call(`${path}/restore`, { body: { revision: 2 } }), 409, "conflict");
    expect((await f.call(path)).data.note).toEqual(trashed.data.note);
    await f.call(`/api/vaults/${v.id}/notes/${occupied.id}`, { method: "PUT", body: { path: "Elsewhere.md", content: "replacement", revision: 1 } });
    expectError(await f.call(`${path}/restore`, { body: { revision: 1 } }), 409, "conflict");
    const restored = await f.call(`${path}/restore`, { body: { revision: 2 } });
    expect(restored.data.note).toMatchObject({ id: n.id, content: n.content, deletedAt: null, revision: 3 });
    expect((await f.call(`${path}/history`)).data.revisions.map((r: any) => r.revision)).toEqual([2, 1]);
    f.reopen(); expect((await f.call(path)).data.note).toEqual(restored.data.note);
    expectError(await f.call(`${path}/restore`, { body: { revision: 3 } }), 409, "note_not_deleted");
  });
  test("at most thirty previous revisions, immutable snapshots, exact actor attribution", async () => {
    const f = fixture(), v = await f.vault(), n = await f.note(v.id, "Versions.md", "v1"), path = `/api/vaults/${v.id}/notes/${n.id}`;
    for (let revision = 1; revision <= 35; revision++) {
      const result = await f.call(path, { method: "PUT", body: { path: n.path, content: `v${revision + 1}`, revision } });
      expect(result.status).toBe(200);
    }
    const history = (await f.call(`${path}/history`)).data.revisions;
    expect(history).toHaveLength(30); expect(history.map((r: any) => r.revision)).toEqual(Array.from({ length: 30 }, (_, i) => 35 - i));
    for (const item of history) {
      expect(item.actor).toBe("owner"); expect((await f.call(`${path}/history/${item.id}`)).data.revision.content).toBe(`v${item.revision}`);
    }
    for (const revision of [0, -1, "36", 1.1, null, Number.MAX_SAFE_INTEGER + 1]) {
      expectError(await f.call(path, { method: "PUT", body: { path: n.path, content: "bad", revision } }), 400, "invalid_revision");
    }
    expect((await f.call(path)).data.note.revision).toBe(36);
  });
  test("other connections immediately observe ACL downgrades and history IDs are note-scoped", async () => {
    const f = fixture(), v = await f.vault(), auth = await f.client(v.id), one = await f.note(v.id, "One.md"), two = await f.note(v.id, "Two.md");
    const other = createService({ dataDir: f.dataDir, pageToken: f.pageToken, ownerToken: f.ownerToken }); services.push(other);
    await f.call(`/api/vaults/${v.id}/notes/${one.id}`, { method: "PUT", body: { path: one.path, content: "new", revision: 1 } });
    const revision = (await f.call(`/api/vaults/${v.id}/notes/${one.id}/history`)).data.revisions[0];
    expectError(await f.call(`/client-api/vaults/${v.id}/notes/${two.id}/history/${revision.id}`, { token: auth.token }), 404, "not_found");
    await f.call("/api/admin/memberships", { method: "PUT", body: { userId: auth.user.id, vaultId: v.id, role: "reader" } });
    const path = `/client-api/vaults/${v.id}/notes`;
    const response = await other.fetch(new Request(`https://notes.invalid${path}`, { method: "POST", headers: f.headers(path, { body: {}, token: auth.token }), body: JSON.stringify({ path: "Denied.md", content: "no" }) }));
    expect(response.status).toBe(403); expect(await response.json()).toEqual({ error: "forbidden" });
    expect((await f.call(path, { token: auth.token })).data.role).toBe("reader");
    expect((await f.call(path, { token: auth.token })).data.notes).toHaveLength(2);
  });
});

describe("canonical Markdown paths and atomic data boundaries", () => {
  test("unsafe paths, Unicode ambiguity, non-Markdown and oversized UTF-8 fail without rows", async () => {
    const f = fixture(), v = await f.vault(), path = `/api/vaults/${v.id}/notes`;
    for (const name of ["", "../escape.md", "/absolute.md", "C:/drive.md", "folder\\a.md", "a//b.md", "./a.md", "a/../b.md", "a/./b.md", "a.md/", "a\0.md", "a\n.md", "a\u202e.md", "%2e%2e/a.md", "a%2fb.md", " a.md", "a /b.md", "folder./a.md", "con.md", "a.html", "a.txt", "a".repeat(238) + ".md", "é".repeat(238) + ".md", "\ud800.md"]) {
      expectError(await f.call(path, { body: { path: name, content: "unchanged" } }), 400, "invalid_path");
    }
    expectError(await f.call(path, { body: { path: "a.md", content: "\ud800" } }), 400, "invalid_content");
    expectError(await f.call(path, { body: { path: "a.md", content: "é".repeat(LIMITS.content / 2 + 1) } }), 413, "note_too_large");
    expect((await f.call(path)).data.notes).toEqual([]);
    const note = await f.note(v.id, "Folder/Cafe\u0301.MD", "é".repeat(LIMITS.content / 2));
    expect(note.path).toBe("Folder/Café.MD");
    expectError(await f.call(path, { body: { path: "folder/CAFÉ.md", content: "duplicate" } }), 409, "conflict");
    expect((await f.note(v.id, "a".repeat(237) + ".md", "")).path.length).toBe(240);
    expect([...(await f.note(v.id, "é".repeat(237) + ".md", "")).path].length).toBe(240);
    expect([...(await f.note(v.id, "🌱".repeat(237) + ".md", "")).path].length).toBe(240);
  });
  test("atomic imports have no overwrite, reject normalized duplicates, and round-trip safe exports", async () => {
    const f = fixture(), v = await f.vault(), old = await f.note(v.id, "Existing.md", "old"), path = `/api/vaults/${v.id}`;
    const notes = [{ path: "Folder/One.md", content: "# One\n[[Two]] #example" }, { path: "Two.md", content: "<b>raw Markdown</b>" }];
    expect((await f.call(`${path}/import`, { body: { notes } })).data).toEqual({ imported: 2 });
    for (const bad of [
      [{ path: "Never.md", content: "must roll back" }, { path: "existing.MD", content: "overwrite" }],
      [{ path: "Dup.md", content: "1" }, { path: "DUP.MD", content: "2" }],
      [{ path: "Café.md", content: "1" }, { path: "Cafe\u0301.md", content: "2" }],
    ]) expectError(await f.call(`${path}/import`, { body: { notes: bad } }), 409, "conflict");
    expectError(await f.call(`${path}/import`, { body: { notes: [{ path: "Never.md", content: "no" }, { path: "../bad.md", content: "bad" }] } }), 400, "invalid_path");
    expectError(await f.call(`${path}/import`, { body: { notes: Array.from({ length: 101 }, (_, i) => ({ path: `${i}.md`, content: "" })) } }), 413, "import_too_large");
    expectError(await f.call(`${path}/import`, { body: { notes: "invalid" } }), 400, "invalid_request");
    expect((await f.call(`${path}/notes`)).data.notes).toHaveLength(3);
    expect((await f.call(`${path}/notes/${old.id}`)).data.note).toEqual(old);
    const exported = (await f.call(`${path}/export`)).data;
    expect(exported.format).toBe("linked-notes-v1");
    expect(exported.notes).toEqual([{ path: "Existing.md", content: "old" }, ...notes]);
    const target = await f.vault("Imported");
    expect((await f.call(`/api/vaults/${target.id}/import`, { body: { notes: exported.notes } })).data.imported).toBe(3);
    expect((await f.call(`/api/vaults/${target.id}/export`)).data.notes).toEqual(exported.notes);
    expect((await f.call(`${path}/import`, { body: { notes: [] } })).data).toEqual({ imported: 0 });
  });
  test("JSON envelope counts toward the total import body budget", async () => {
    const f = fixture(), v = await f.vault(), notes = Array.from({ length: 8 }, (_, i) => ({ path: `${i}.md`, content: "x".repeat(LIMITS.content) }));
    expectError(await f.call(`/api/vaults/${v.id}/import`, { body: { notes } }), 413, "body_too_large");
    expect((await f.call(`/api/vaults/${v.id}/notes`)).data.notes).toEqual([]);
    expect((await f.call(`/api/vaults/${v.id}/import`, { body: { notes: notes.slice(0, 7) } })).data.imported).toBe(7);
  });
  test("live, trash and journal bytes share an atomic quota including failed revision writes", async () => {
    const f = fixture(), v = await f.vault(), path = `/api/vaults/${v.id}`, content = "x".repeat(LIMITS.content);
    for (let start = 0; start < 63; start += 4) {
      const notes = Array.from({ length: Math.min(4, 63 - start) }, (_, i) => ({ path: `${String(start + i).padStart(2, "0")}.md`, content }));
      expect((await f.call(`${path}/import`, { body: { notes } })).status).toBe(200);
    }
    const notes = (await f.call(`${path}/notes`)).data.notes, id = notes[0].id;
    expect((await f.call(`${path}/notes/${id}`, { method: "PUT", body: { path: notes[0].path, content, revision: 1 } })).status).toBe(200);
    const before = (await f.call(`${path}/notes/${id}`)).data.note;
    expectError(await f.call(`${path}/notes/${id}`, { method: "DELETE", body: { revision: 2 } }), 413, "quota_exceeded");
    expectError(await f.call(`${path}/notes/${notes[1].id}`, { method: "PUT", body: { path: notes[1].path, content, revision: 1 } }), 413, "quota_exceeded");
    expectError(await f.call(`${path}/import`, { body: { notes: [{ path: "Atomic.md", content: "x" }, { path: "More.md", content: "x" }] } }), 413, "quota_exceeded");
    expectError(await f.call(`${path}/notes`, { body: { path: "Over.md", content: "x" } }), 413, "quota_exceeded");
    f.reopen(); expect((await f.call(`${path}/notes`)).data.notes).toHaveLength(63);
    expect((await f.call(`${path}/notes/${id}`)).data.note).toEqual(before);
    expect((await f.call(`${path}/notes/${id}/history`)).data.revisions).toHaveLength(1);
    expect((await f.call(`${path}/notes/${notes[1].id}/history`)).data.revisions).toEqual([]);
  }, 20_000);
  test("escaped export bytes have a hard <=18 MiB bound, with atomic refusal", async () => {
    const f = fixture(), v = await f.vault(), path = `/api/vaults/${v.id}`, content = "\0".repeat(LIMITS.content);
    for (let i = 0; i < 11; i++) expect((await f.call(`${path}/notes`, { body: { path: `${i}.md`, content } })).status).toBe(201);
    expectError(await f.call(`${path}/notes`, { body: { path: "Over.md", content } }), 413, "quota_exceeded");
    const response = await f.raw(new Request(`https://notes.invalid${path}/export`, { headers: f.headers(path) }));
    expect(response.status).toBe(200); expect((await response.arrayBuffer()).byteLength).toBeLessThanOrEqual(LIMITS.exportBytes);
    expect((await f.call(`${path}/notes`)).data.notes).toHaveLength(11);
  }, 20_000);
  test("2000-note cap includes trash, and a failed multi-note import leaves no partial rows", async () => {
    const f = fixture(), v = await f.vault(), path = `/api/vaults/${v.id}`;
    for (let start = 0; start < 2000; start += 100) {
      expect((await f.call(`${path}/import`, { body: { notes: Array.from({ length: 100 }, (_, i) => ({ path: `${start + i}.md`, content: "" })) } })).status).toBe(200);
    }
    const n = (await f.call(`${path}/notes`)).data.notes[0];
    await f.call(`${path}/notes/${n.id}`, { method: "DELETE", body: { revision: 1 } });
    expectError(await f.call(`${path}/import`, { body: { notes: [{ path: "Too-many.md", content: "" }, { path: "Also-too-many.md", content: "" }] } }), 413, "quota_exceeded");
    expectError(await f.call(`${path}/notes`, { body: { path: "Too-many.md", content: "" } }), 413, "quota_exceeded");
    expect((await f.call(`${path}/notes`)).data.notes).toHaveLength(2000);
  }, 20_000);
  test("vault cap, pending invitation cap and user cap are enforced without partial identities", async () => {
    const f = fixture(); let vault: any;
    for (let i = 0; i < 100; i++) vault = await f.vault(`Vault ${i}`);
    expectError(await f.call("/api/admin/vaults", { body: { name: "Over limit" } }), 413, "quota_exceeded");
    expect((await f.call(`/api/admin/vaults/${vault.id}`, { method: "PATCH", body: { name: "Renamed" } })).data.vault.name).toBe("Renamed");
    for (let i = 0; i < 500; i++) await f.invite(vault.id);
    expectError(await f.call("/api/admin/invites", { body: { label: "Over limit", vaultId: vault.id, role: "editor" } }), 413, "quota_exceeded");
    let state = (await f.call("/api/admin/state")).data; expect(state.users).toHaveLength(500); expect(state.invites).toHaveLength(500);
    await f.call(`/api/admin/invites/${state.invites[0].id}`, { method: "DELETE", body: {} });
    expectError(await f.call("/api/admin/invites", { body: { label: "Still over user limit", vaultId: vault.id, role: "reader" } }), 413, "quota_exceeded");
    expect((await f.call("/api/admin/invites", { body: { label: "Existing identity", vaultId: vault.id, role: "reader", userId: state.users[0].id } })).status).toBe(201);
    state = (await f.call("/api/admin/state")).data; expect(state.users).toHaveLength(500); expect(state.vaults).toHaveLength(100);
  }, 20_000);
  test("administrative input is strictly typed and SQL-looking Markdown remains plain bound data", async () => {
    const f = fixture(), v = await f.vault(), auth = await f.client(v.id);
    for (const body of [{ name: "" }, { name: " spaced " }, { name: "a".repeat(121) }, { name: "line\nbreak" }, { name: 1 }]) {
      expectError(await f.call("/api/admin/vaults", { body }), 400, "invalid_name");
    }
    expectError(await f.call(`/api/admin/users/${auth.user.id}`, { method: "PATCH", body: { disabled: "false" } }), 400, "invalid_request");
    expectError(await f.call("/api/admin/memberships", { method: "PUT", body: { userId: auth.user.id, vaultId: v.id, role: "owner" } }), 400, "invalid_role");
    expectError(await f.call("/api/admin/memberships", { method: "PUT", body: { userId: random().slice(0, 32), vaultId: v.id, role: "reader" } }), 404, "not_found");
    const n = await f.note(v.id, "Quote's.md", "'); DROP TABLE users; --");
    expect((await f.call(`/api/vaults/${v.id}/notes/${n.id}`)).data.note.content).toBe("'); DROP TABLE users; --");
    expect((await f.call("/api/admin/state")).data.users).toHaveLength(1);
  });
});
