import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createService } from "./server/api";
import { hash, newId, secret } from "./server/security";

const username = "sample.user", password = "  fixture 🌱 passphrase  ", replacement = "fixture replacement password";
const roots: string[] = [], services: ReturnType<typeof createService>[] = [];
afterEach(() => {
  for (const service of services.splice(0)) service.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  setSystemTime();
});

function fixture(seed?: (db: Database) => void) {
  const dataDir = mkdtempSync(join(tmpdir(), "linked-notes-password-")), file = join(dataDir, "linked-notes.sqlite");
  roots.push(dataDir);
  if (seed) { const db = new Database(file); try { seed(db); } finally { db.close(); } }
  const pageToken = newId(), ownerToken = newId();
  const open = () => {
    const service = createService({ dataDir, pageToken, ownerToken }); services.push(service);
    return async (path: string, body?: object | string, token?: string, method = body === undefined ? "GET" : "POST") => {
      const response = await service.fetch(new Request(`https://notes.invalid${path}`, { method, headers: {
        "x-open-bot-page-token": pageToken, ...(path.startsWith("/api/") && { "x-open-bot-owner-token": ownerToken }),
        ...(token && { "x-linked-notes-session": token }), ...(body !== undefined && { "content-type": "application/json" }),
      }, body: typeof body === "string" ? body : JSON.stringify(body) }));
      return { status: response.status, data: await response.json() as any, headers: response.headers };
    };
  };
  const call = open();
  const db = <T>(work: (db: Database) => T): T => {
    const connection = new Database(file); try { return work(connection); } finally { connection.close(); }
  };
  return { dataDir, call, open, db,
    async vault(name = "Fixture vault") { const r = await call("/api/admin/vaults", { name }); expect(r.status).toBe(201); return r.data.vault.id as string; },
    async invite(vaultId: string, userId?: string, role = "editor") {
      const r = await call("/api/admin/invites", { label: "Fixture member", vaultId, userId, role });
      expect(r.status).toBe(201); return r.data as { id: string; userId: string; code: string; expiresAt: number; purpose: string };
    },
  };
}
type Client = ReturnType<typeof fixture>["call"];
const register = (call: Client, code: string, name: unknown = username, pass: unknown = password) => call("/client-api/register", { code, username: name, password: pass });
const login = (call: Client, name: unknown = username, pass: unknown = password) => call("/client-api/login", { username: name, password: pass });
const reset = (call: Client, code: string, name = username, pass = replacement) => call("/client-api/reset-password", { code, username: name, password: pass });
const change = (call: Client, token: string, currentPassword = password, newPassword = replacement) => call("/client-api/change-password", { currentPassword, newPassword }, token);
const error = (r: Awaited<ReturnType<Client>>, status = 401, code = "unauthorized") => {
  expect(r.status).toBe(status); expect(r.data).toEqual({ error: code });
};

test("exact passwords, Unicode limits, canonical usernames and salted Argon2id hashes only", async () => {
  const f = fixture(), v = await f.vault(), i = await f.invite(v), j = await f.invite(v);
  for (const invalid of ["ab", "a".repeat(41), "_abc", "ab c", "Kelvin", "fóo", 123]) error(await register(f.call, i.code, invalid), 400, "invalid_username");
  setSystemTime(new Date(Date.now() + 901_000));
  for (const bad of ["a".repeat(11), "🌱".repeat(11), "🌱".repeat(257), "a".repeat(257), "example invalid\udfff", "example invalid\ud800", null]) {
    error(await register(f.call, i.code, username, bad), 400, "invalid_password");
  }
  expect((await f.call("/api/admin/state")).data.users).toEqual(expect.arrayContaining([expect.objectContaining({ id: i.userId, username: null, needsSetup: true })]));
  const first = await register(f.call, i.code, " \tSAMPLE.User\n");
  const second = await register(f.call, j.code, "another.user");
  expect(first.status).toBe(201); expect(second.status).toBe(201);
  expect(first.data).toEqual({ token: expect.stringMatching(/^ln-session-[a-f0-9]{64}$/), expiresAt: expect.any(Number), user: { id: i.userId, label: "Fixture member", username } });
  expect(first.headers.has("set-cookie")).toBe(false);
  expect((await f.call("/client-api/me", undefined, first.data.token)).data.user.username).toBe(username);
  error(await login(f.call, username, password.trim()));
  const signedIn = await login(f.open(), "  SAMPLE.USER  ");
  expect(signedIn.status).toBe(200); expect(signedIn.data.user).toEqual(first.data.user);
  const max = "🌱".repeat(256), min = "🌱".repeat(12);
  const k = await f.invite(v), l = await f.invite(v);
  expect((await register(f.call, k.code, "a".repeat(40), max)).status).toBe(201);
  expect((await register(f.call, l.code, "a-1", min)).status).toBe(201);
  expect((await login(f.call, "a".repeat(40), max)).status).toBe(200);
  f.db(db => {
    const query = db.query<{ passwordHash: string; accessHash: null }, [string]>("SELECT passwordHash,accessHash FROM users WHERE id=?");
    const a = query.get(i.userId)!, b = query.get(j.userId)!;
    for (const row of [a, b]) { expect(row.passwordHash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/); expect(row.accessHash).toBeNull(); }
    expect(a.passwordHash.split("$")[4]).not.toBe(b.passwordHash.split("$")[4]);
    expect(db.query("SELECT codeHash FROM invites WHERE id=?").get(i.id)).toEqual({ codeHash: hash(i.code) });
    expect(db.query("SELECT hash FROM sessions WHERE hash=?").get(hash(first.data.token))).toEqual({ hash: hash(first.data.token) });
    expect(() => db.query("UPDATE users SET username=? WHERE id=?").run("SAMPLE.USER", i.userId)).toThrow("immutable_username");
  });
  for (const file of readdirSync(f.dataDir)) {
    const contents = readFileSync(join(f.dataDir, file));
    for (const value of [password, max, min, i.code, j.code, first.data.token, second.data.token, signedIn.data.token]) expect(contents.includes(Buffer.from(value))).toBe(false);
  }
});

test("concurrent canonical username collision leaves the losing invite and identity reusable", async () => {
  const f = fixture(), v = await f.vault(), a = await f.invite(v), b = await f.invite(v), peer = f.open();
  const results = await Promise.all([register(f.call, a.code, " Sample.USER "), register(peer, b.code, username)]);
  expect(results.map(r => r.status).sort()).toEqual([201, 409]);
  const lost = results[0].status === 409 ? a : b, winner = results.find(r => r.status === 201)!;
  error(results.find(r => r.status === 409)!, 409, "username_unavailable");
  const state = (await f.call("/api/admin/state")).data;
  expect(state.invites.find((i: any) => i.id === lost.id)).toMatchObject({ usedAt: null, revoked: false });
  expect(state.users.find((u: any) => u.id === lost.userId)).toMatchObject({ username: null, needsSetup: true });
  expect(state.memberships).toEqual([{ userId: winner.data.user.id, vaultId: v, role: "editor" }]);
  f.db(db => expect(db.query("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 1 }));
  expect((await register(peer, lost.code, "different.user")).data.user.id).toBe(lost.userId);
});

test("late transactional signup failure rolls back credentials, membership, session and invitation consumption", async () => {
  const f = fixture(), v = await f.vault(), i = await f.invite(v);
  f.db(db => db.exec("CREATE TRIGGER fail_issue BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT,'fixture'); END"));
  error(await register(f.call, i.code), 503, "unavailable");
  f.db(db => {
    expect(db.query("SELECT username,passwordHash,credentialVersion FROM users WHERE id=?").get(i.userId)).toEqual({ username: null, passwordHash: null, credentialVersion: 0 });
    expect(db.query("SELECT usedAt,revoked FROM invites WHERE id=?").get(i.id)).toEqual({ usedAt: null, revoked: 0 });
    expect(db.query("SELECT * FROM memberships").all()).toEqual([]);
    expect(db.query("SELECT * FROM sessions").all()).toEqual([]);
    db.exec("DROP TRIGGER fail_issue");
  });
  expect((await register(f.call, i.code)).status).toBe(201);
});

test("signup and reset purposes are isolated; recovery never creates or renames and is single-use", async () => {
  const f = fixture(), v = await f.vault(), i = await f.invite(v), unused = await f.invite(v);
  const auth = (await register(f.call, i.code)).data, recovery = await f.invite(v, i.userId);
  expect(recovery.purpose).toBe("reset");
  error(await reset(f.call, unused.code)); error(await register(f.call, recovery.code, "different.user"));
  error(await reset(f.call, recovery.code, "different.user"));
  error(await f.call("/client-api/rotate-code", {}, auth.token), 404, "not_found");
  error(await f.call("/client-api/login", { code: unused.code }));
  const results = await Promise.all([reset(f.call, recovery.code, " SAMPLE.USER "), reset(f.open(), recovery.code)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 401]);
  expect(results.find(r => r.status === 200)!.data.user).toEqual(auth.user);
  error(await reset(f.call, recovery.code)); error(await login(f.call));
  expect((await login(f.call, username, replacement)).status).toBe(200);
  const state = (await f.call("/api/admin/state")).data;
  expect(state.invites.find((inv: any) => inv.id === unused.id)).toMatchObject({ purpose: "signup", usedAt: null, revoked: false });
  expect(state.invites.find((inv: any) => inv.id === recovery.id)).toMatchObject({ purpose: "reset", usedAt: expect.any(Number), revoked: false });
  expect(state.users).toHaveLength(2);
});

test("login uses equivalent Argon2 work for existing, unknown and disabled names", async () => {
  const f = fixture(), v = await f.vault(), i = await f.invite(v);
  expect((await register(f.call, i.code)).status).toBe(201);
  const probe = spyOn(Bun.password, "verify");
  try {
    error(await login(f.call, username, replacement));
    error(await login(f.call, "unknown.user"));
    expect((await f.call(`/api/admin/users/${i.userId}`, { disabled: true }, undefined, "PATCH")).status).toBe(200);
    error(await login(f.call));
    error(await f.call("/client-api/login", {}));
    error(await login(f.call, "?not-valid"), 400, "invalid_username");
    error(await login(f.call, username, "too short"), 400, "invalid_password");
    expect(probe).toHaveBeenCalledTimes(3);
    const encodings = probe.mock.calls.map(([, encoded]) => encoded);
    for (const encoded of encodings) expect(encoded).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    expect(encodings[0]).not.toBe(encodings[1]); expect(encodings[1]).toBe(encodings[2]);
    expect((await f.call("/api/admin/state")).data.users[0]).toMatchObject({ username, disabled: true, needsSetup: true });
    expect((await f.call(`/api/admin/users/${i.userId}`, { disabled: false }, undefined, "PATCH")).status).toBe(200);
    error(await register(f.call, (await f.invite(v)).code, username.toUpperCase()), 409, "username_unavailable");
  } finally { probe.mockRestore(); }
});

test("durable normalized login and per-account change limits, without persisting attempt secrets", async () => {
  const now = Date.now(); setSystemTime(new Date(now));
  const f = fixture(), v = await f.vault(), i = await f.invite(v), auth = (await register(f.call, i.code)).data;
  const other = (await login(f.call)).data;
  for (let n = 0; n < 7; n++) error(await login(f.call, n % 2 ? ` ${username.toUpperCase()} ` : username, replacement));
  const peer = f.open();
  error(await login(peer), 429, "rate_limited");
  for (let n = 0; n < 8; n++) error(await change(f.call, n % 2 ? auth.token : other.token, replacement));
  error(await change(peer, other.token), 429, "rate_limited");
  f.db(db => {
    const rows = JSON.stringify(db.query("SELECT * FROM throttles").all());
    expect(rows).toContain(`login:${hash(username)}`); expect(rows).toContain(`change:${hash(i.userId)}`);
    for (const value of [username, i.userId, i.code, password, replacement, auth.token, other.token]) expect(rows).not.toContain(value);
  });
  setSystemTime(new Date(now + 900_001));
  expect((await login(peer)).status).toBe(200);
  const stale = await f.invite(v, auth.user.id);
  error(await change(peer, auth.token, replacement, "too short"));
  error(await change(peer, auth.token, password, "too short"), 400, "invalid_password");
  expect((await f.call("/api/admin/state")).data.invites.find((inv: any) => inv.id === stale.id).revoked).toBe(false);
  expect((await change(peer, auth.token)).data).toEqual({ ok: true });
  error(await reset(f.call, stale.code));
}, 20_000);

test("global attempts are shared across malformed auth routes before JSON parsing", async () => {
  const f = fixture();
  for (let i = 0; i < 60; i++) {
    const route = ["login", "register", "reset-password"][i % 3];
    error(await f.call(`/client-api/${route}`, "{"), 400, "invalid_json");
  }
  error(await f.open()("/client-api/change-password", "{"), 429, "rate_limited");
});

function holdPasswordJob<K extends "hash" | "verify">(kind: K, input: string) {
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const original = Bun.password[kind] as (...args: any[]) => Promise<any>;
  let held = false;
  const spy = spyOn(Bun.password, kind).mockImplementation((async (...args: any[]) => {
    const pause = !held && args[0] === input;
    if (pause) { held = true; started.resolve(); }
    const result = await original(...args);
    if (pause) await release.promise;
    return result;
  }) as typeof Bun.password[K]);
  return { started: started.promise, done() { release.resolve(); spy.mockRestore(); } };
}

for (const event of ["disable", "reset", "change"] as const) {
  test(`pending login cannot mint a stale session after ${event}`, async () => {
    const f = fixture(), v = await f.vault(), i = await f.invite(v), peer = f.open();
    const auth = (await register(f.call, i.code)).data, recovery = await f.invite(v, i.userId);
    const hold = holdPasswordJob("verify", password), pending = login(f.call);
    try {
      await hold.started;
      if (event === "reset") expect((await reset(peer, recovery.code)).status).toBe(200);
      if (event === "change") expect((await change(peer, auth.token)).status).toBe(200);
      if (event === "disable") {
        for (const disabled of [true, false]) expect((await peer(`/api/admin/users/${i.userId}`, { disabled }, undefined, "PATCH")).status).toBe(200);
      }
    } finally { hold.done(); }
    error(await pending);
    f.db(db => expect(db.query("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: event === "disable" ? 0 : 1 }));
  });
}

for (const event of ["revoke", "expire", "membership"] as const) {
  test(`pending password reset rechecks invitation ${event} before consuming or changing access`, async () => {
    const now = Date.now(); setSystemTime(new Date(now));
    const f = fixture(), v = await f.vault(), i = await f.invite(v), peer = f.open();
    const auth = (await register(f.call, i.code)).data, recovery = await f.invite(v, i.userId, "editor");
    const hold = holdPasswordJob("hash", replacement), pending = reset(f.call, recovery.code);
    try {
      await hold.started;
      if (event === "revoke") expect((await peer(`/api/admin/invites/${recovery.id}`, {}, undefined, "DELETE")).status).toBe(200);
      if (event === "membership") expect((await peer("/api/admin/memberships", { userId: i.userId, vaultId: v }, undefined, "DELETE")).status).toBe(200);
      if (event === "expire") setSystemTime(new Date(recovery.expiresAt));
    } finally { hold.done(); }
    error(await pending);
    const existing = await login(peer); expect(existing.status).toBe(200);
    const state = (await peer("/api/admin/state")).data;
    expect(state.invites.find((inv: any) => inv.id === recovery.id)).toMatchObject({ usedAt: null, revoked: event !== "expire" });
    const current = await peer("/client-api/vaults", undefined, existing.data.token);
    expect(current.data.vaults.map((vault: any) => vault.id)).toEqual(event === "membership" ? [] : [v]);
    if (event !== "expire") expect((await peer("/client-api/me", undefined, auth.token)).status).toBe(200);
  });
}

test("pending signup cannot activate an identity disabled and re-enabled during hashing", async () => {
  const f = fixture(), v = await f.vault(), i = await f.invite(v), peer = f.open();
  const hold = holdPasswordJob("hash", password), pending = register(f.call, i.code);
  try {
    await hold.started;
    for (const disabled of [true, false]) expect((await peer(`/api/admin/users/${i.userId}`, { disabled }, undefined, "PATCH")).status).toBe(200);
  } finally { hold.done(); }
  error(await pending);
  const state = (await peer("/api/admin/state")).data;
  expect(state.users).toEqual([{ id: i.userId, label: "Fixture member", disabled: false, username: null, needsSetup: true }]);
  expect(state.invites[0]).toMatchObject({ revoked: true, usedAt: null });
  expect(state.memberships).toEqual([]);
});

test("authenticated change rechecks a logged-out session after the awaited hash", async () => {
  const f = fixture(), v = await f.vault(), i = await f.invite(v), auth = (await register(f.call, i.code)).data;
  const peer = f.open(), second = await login(peer), recovery = await f.invite(v, i.userId);
  const hold = holdPasswordJob("hash", replacement), pending = change(f.call, auth.token);
  try {
    await hold.started;
    expect((await peer("/client-api/logout", {}, auth.token)).data).toEqual({ ok: true });
  } finally { hold.done(); }
  error(await pending);
  expect((await login(peer)).status).toBe(200);
  error(await login(peer, username, replacement));
  expect((await peer("/client-api/me", undefined, second.data.token)).status).toBe(200);
  expect((await peer("/api/admin/state")).data.invites.find((inv: any) => inv.id === recovery.id).revoked).toBe(false);
});

test("authenticated change cannot overwrite a completed reset after verifying the old password", async () => {
  const f = fixture(), v = await f.vault(), i = await f.invite(v), auth = (await register(f.call, i.code)).data;
  const peer = f.open(), recovery = await f.invite(v, i.userId), chosen = "fixture reset wins the race";
  const hold = holdPasswordJob("verify", password), pending = change(f.call, auth.token);
  try {
    await hold.started;
    expect((await reset(peer, recovery.code, username, chosen)).status).toBe(200);
  } finally { hold.done(); }
  error(await pending);
  expect((await login(peer, username, chosen)).status).toBe(200);
  error(await login(peer, username, replacement));
});

test("two concurrent changes on one session have one winner and no stale commit", async () => {
  const f = fixture(), v = await f.vault(), i = await f.invite(v), auth = (await register(f.call, i.code)).data;
  const peer = f.open(), other = "fixture alternative password";
  const hold = holdPasswordJob("hash", replacement), pending = change(f.call, auth.token);
  try {
    await hold.started;
    expect((await change(peer, auth.token, password, other)).data).toEqual({ ok: true });
  } finally { hold.done(); }
  error(await pending);
  expect((await login(peer, username, other)).status).toBe(200);
  error(await login(peer, username, replacement));
  expect((await peer("/client-api/me", undefined, auth.token)).status).toBe(200);
});

test("hashing and dummy verification share two concurrent slots across service instances", async () => {
  const a = fixture(), b = fixture(), v = await a.vault(), i = await a.invite(v);
  const hashing = holdPasswordJob("hash", password), verifying = holdPasswordJob("verify", replacement);
  const enrolling = register(a.call, i.code), checking = login(b.call, "unknown.user", replacement);
  try {
    await Promise.all([hashing.started, verifying.started]);
    error(await login(a.open(), "different.user", password), 429, "rate_limited");
    expect((await a.call("/api/admin/state")).data.invites[0].usedAt).toBeNull();
  } finally { hashing.done(); verifying.done(); }
  expect((await enrolling).status).toBe(201); error(await checking);
  expect((await login(a.call)).status).toBe(200);
});

const v1Schema = `PRAGMA user_version=1;
  CREATE TABLE vaults(id TEXT PRIMARY KEY,name TEXT NOT NULL,updatedAt INTEGER NOT NULL);
  CREATE TABLE users(id TEXT PRIMARY KEY,label TEXT NOT NULL,disabled INTEGER NOT NULL DEFAULT 0,active INTEGER NOT NULL DEFAULT 0,accessHash TEXT UNIQUE);
  CREATE TABLE memberships(userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,vaultId TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,role TEXT NOT NULL CHECK(role IN ('reader','editor')),PRIMARY KEY(userId,vaultId));
  CREATE TABLE invites(id TEXT PRIMARY KEY,userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,label TEXT NOT NULL,vaultId TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,role TEXT NOT NULL,codeHash TEXT NOT NULL UNIQUE,expiresAt INTEGER NOT NULL,usedAt INTEGER,revoked INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX invite_user ON invites(userId);
  CREATE TABLE sessions(hash TEXT PRIMARY KEY,userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,createdAt INTEGER NOT NULL,expiresAt INTEGER NOT NULL);
  CREATE INDEX session_user ON sessions(userId,createdAt);
  CREATE TABLE throttles(bucket TEXT PRIMARY KEY,count INTEGER NOT NULL,resetAt INTEGER NOT NULL,attempts TEXT NOT NULL DEFAULT '[]');
  CREATE INDEX throttle_expiry ON throttles(resetAt);
  CREATE TABLE notes(id TEXT PRIMARY KEY,vaultId TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,path TEXT NOT NULL,pathKey TEXT NOT NULL,content TEXT NOT NULL,contentBytes INTEGER NOT NULL,exportBytes INTEGER NOT NULL,revision INTEGER NOT NULL,updatedAt INTEGER NOT NULL,deletedAt INTEGER,actor TEXT NOT NULL);
  CREATE UNIQUE INDEX note_live_path ON notes(vaultId,pathKey) WHERE deletedAt IS NULL;
  CREATE INDEX note_vault ON notes(vaultId);
  CREATE TABLE revisions(id TEXT PRIMARY KEY,noteId TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,path TEXT NOT NULL,content TEXT NOT NULL,contentBytes INTEGER NOT NULL,revision INTEGER NOT NULL,createdAt INTEGER NOT NULL,actor TEXT NOT NULL);
  CREATE UNIQUE INDEX revision_note ON revisions(noteId,revision);`;

test("v1 migration preserves user IDs, ACLs, notes, trash and revisions while invalidating legacy sign-in", async () => {
  const v = newId(), u = newId(), p = newId(), n = newId(), t = newId(), r = newId(), now = Date.now();
  const oldAccess = `ln-access-${newId()}${newId()}`, token = secret("session"), consumed = secret("invite"), unused = secret("invite");
  const f = fixture(db => {
    db.exec(v1Schema);
    db.query("INSERT INTO vaults VALUES(?,?,?)").run(v, "Fixture legacy vault", now);
    db.query("INSERT INTO users VALUES(?,?,?,?,?)").run(u, "Fixture legacy user", 0, 1, hash(oldAccess));
    db.query("INSERT INTO users(id,label) VALUES(?,?)").run(p, "Fixture pending user");
    db.query("INSERT INTO memberships VALUES(?,?,?)").run(u, v, "editor");
    db.query("INSERT INTO invites VALUES(?,?,?,?,?,?,?,?,?)").run(newId(), u, "Fixture old invite", v, "editor", hash(consumed), now + 600_000, now - 10, 0);
    db.query("INSERT INTO invites VALUES(?,?,?,?,?,?,?,?,?)").run(newId(), p, "Fixture pending invite", v, "reader", hash(unused), now + 600_000, null, 0);
    db.query("INSERT INTO sessions VALUES(?,?,?,?)").run(hash(token), u, now - 100, now + 600_000);
    const note = db.query("INSERT INTO notes VALUES(?,?,?,?,?,?,?,?,?,?,?)");
    note.run(n, v, "Live.md", "live.md", "live", 4, 35, 2, now - 1, null, u);
    note.run(t, v, "Trash.md", "trash.md", "trash", 5, 37, 2, now - 1, now - 1, u);
    db.query("INSERT INTO revisions VALUES(?,?,?,?,?,?,?,?)").run(r, n, "Live.md", "old", 3, 1, now - 500, u);
    db.query("INSERT INTO throttles VALUES(?,?,?,?)").run(`code:${hash(unused)}`, 1, now + 900_000, JSON.stringify([now]));
  });
  f.db(db => {
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 2 });
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.query("SELECT accessHash,username,passwordHash FROM users WHERE id=?").get(u)).toEqual({ accessHash: null, username: null, passwordHash: null });
    expect(db.query("SELECT * FROM sessions").all()).toEqual([]);
    expect(db.query("SELECT count FROM throttles WHERE bucket=?").get(`code:${hash(unused)}`)).toEqual({ count: 1 });
  });
  error(await f.call("/client-api/me", undefined, token));
  error(await f.call("/client-api/login", { code: oldAccess }));
  error(await register(f.call, oldAccess)); error(await register(f.call, consumed));
  const initial = (await f.call("/api/admin/state")).data;
  expect(initial.users).toEqual(expect.arrayContaining([expect.objectContaining({ id: u, username: null, needsSetup: true }), expect.objectContaining({ id: p, username: null, needsSetup: true })]));
  expect(initial.memberships).toEqual([{ userId: u, vaultId: v, role: "editor" }]);
  expect(initial.invites.map((i: any) => i.purpose)).toEqual(["signup", "signup"]);
  const pending = await register(f.call, unused, "legacy.pending"); expect(pending.status).toBe(201); expect(pending.data.user.id).toBe(p);
  const i = await f.invite(v, u); expect(i.purpose).toBe("signup");
  const enrolled = await register(f.call, i.code); expect(enrolled.status).toBe(201); expect(enrolled.data.user.id).toBe(u);
  const reopened = f.open(), prefix = `/client-api/vaults/${v}/notes`, session = enrolled.data.token;
  expect((await reopened(prefix, undefined, session)).data.notes).toEqual([
    expect.objectContaining({ id: n, deletedAt: null }), expect.objectContaining({ id: t, deletedAt: now - 1 }),
  ]);
  expect((await reopened(`${prefix}/${n}`, undefined, session)).data.note).toMatchObject({ content: "live", revision: 2 });
  expect((await reopened(`${prefix}/${n}/history/${r}`, undefined, session)).data.revision).toMatchObject({ content: "old", actor: u, revision: 1 });
  expect((await login(reopened)).status).toBe(200);
});
