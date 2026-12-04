// @bun
// server/store.ts
import { Database } from "bun:sqlite";
import { chmodSync, closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync, realpathSync } from "fs";
import { isAbsolute, join, resolve } from "path";

// server/security.ts
import { createHash, randomBytes, timingSafeEqual } from "crypto";
var LIMITS = Object.freeze({
  request: 2 * 1024 * 1024,
  content: 256 * 1024,
  vaultBytes: 16 * 1024 * 1024,
  exportBytes: 18 * 1024 * 1024,
  notes: 2000,
  revisions: 30,
  files: 100,
  vaults: 100,
  users: 500,
  invites: 500,
  sessions: 10,
  invitationMs: 24 * 60 * 60 * 1000,
  sessionMs: 8 * 60 * 60 * 1000
});

class ApiError extends Error {
  status;
  code;
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
function fail(status, code) {
  throw new ApiError(status, code);
}
var bytes = (text) => Buffer.byteLength(text, "utf8");
var hash = (text) => createHash("sha256").update(text, "utf8").digest("hex");
var newId = () => randomBytes(16).toString("hex");
var secret = (kind) => `ln-${kind}-${randomBytes(32).toString("hex")}`;
function matches(value, expected) {
  return value !== null && timingSafeEqual(Buffer.from(hash(value), "hex"), Buffer.from(hash(expected), "hex"));
}
var validCode = (code) => /^ln-invite-[a-f0-9]{64}$/.test(code);
var validSession = (token) => /^ln-session-[a-f0-9]{64}$/.test(token);
function wellFormed(text) {
  return text.isWellFormed();
}
function normalizedUsername(value) {
  const name = typeof value === "string" ? value.trim() : "";
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,39}$/.test(name) ? name.toLowerCase() : null;
}
function validPassword(value) {
  if (typeof value !== "string" || value.length < 12 || value.length > 512 || !wellFormed(value) || bytes(value) > 1024)
    return false;
  const length = [...value].length;
  return length >= 12 && length <= 256;
}
var ARGON2 = { algorithm: "argon2id", memoryCost: 65536, timeCost: 3 };
var DUMMY_HASH = "$argon2id$v=19$m=65536,t=3,p=1$EPpsbIKdtOXFGcbZXANr0kkVm9J43i7YEybn62jN0a0$d3KFRrb5IEZgfgl0LN9QFeUwjXeuHdQHKMZ/6reye1Q";
var passwordJobs = 0;
async function passwordJob(work) {
  if (passwordJobs >= 2)
    fail(429, "rate_limited");
  passwordJobs++;
  try {
    return await work();
  } finally {
    passwordJobs--;
  }
}
var hashPassword = (password) => passwordJob(() => Bun.password.hash(password, ARGON2));
var verifyPassword = (password, encoded) => passwordJob(() => Bun.password.verify(password, encoded ?? DUMMY_HASH, "argon2id"));
function identifier(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{32}$/.test(value))
    fail(400, "invalid_id");
  return value;
}
function shortText(value, kind) {
  if (typeof value !== "string" || !wellFormed(value))
    fail(400, `invalid_${kind}`);
  const text = value.normalize("NFC");
  if (!text.trim() || text !== text.trim() || bytes(text) > 120 || /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(text)) {
    fail(400, `invalid_${kind}`);
  }
  return text;
}
function notePath(value) {
  if (typeof value !== "string" || !wellFormed(value))
    fail(400, "invalid_path");
  const path = value.normalize("NFC");
  if (!path || [...path].length > 240 || !/\.md$/i.test(path) || /[\\\x00-\x1f\x7f-\x9f:*?"<>|\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(path) || /%[a-f0-9]{2}/i.test(path)) {
    fail(400, "invalid_path");
  }
  for (const part of path.split("/")) {
    if (!part || part === "." || part === ".." || part !== part.trim() || part.endsWith(".") || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) {
      fail(400, "invalid_path");
    }
  }
  return { path, pathKey: path.toLowerCase() };
}
function noteContent(value) {
  if (typeof value !== "string" || !wellFormed(value))
    fail(400, "invalid_content");
  if (bytes(value) > LIMITS.content)
    fail(413, "note_too_large");
  return value;
}
function revisionNumber(value) {
  if (!Number.isSafeInteger(value) || value < 1)
    fail(400, "invalid_revision");
  return value;
}
function memberRole(value) {
  if (value !== "reader" && value !== "editor")
    fail(400, "invalid_role");
  return value;
}
function record(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail(400, "invalid_request");
  if (Object.keys(value).some((key) => !keys.includes(key)))
    fail(400, "invalid_request");
  return value;
}
async function readJson(req, keys) {
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    fail(400, "json_required");
  const declared = req.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > LIMITS.request)) {
    fail(/^\d+$/.test(declared) ? 413 : 400, /^\d+$/.test(declared) ? "body_too_large" : "invalid_request");
  }
  if (!req.body)
    fail(400, "invalid_json");
  const reader = req.body.getReader(), chunks = [];
  let total = 0, timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new ApiError(400, "body_timeout")), 1e4);
  });
  try {
    for (let reads = 0;; reads++) {
      if (reads > 65536)
        fail(413, "body_too_large");
      const { done, value } = await Promise.race([reader.read(), timeout]);
      if (done)
        break;
      total += value.byteLength;
      if (total > LIMITS.request)
        fail(413, "body_too_large");
      chunks.push(value);
    }
    const data = Buffer.concat(chunks, total);
    return record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)), keys);
  } catch (error) {
    if (error instanceof ApiError)
      throw error;
    fail(400, "invalid_json");
  } finally {
    clearTimeout(timer);
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer"
  } });
}

// server/credentials.ts
function unauthorized() {
  return fail(401, "unauthorized");
}
var sameCredential = (before, now) => now.disabled === 0 && before.id === now.id && before.username === now.username && before.credentialVersion === now.credentialVersion && before.passwordHash === now.passwordHash;

class Credentials {
  db;
  constructor(db) {
    this.db = db;
  }
  one(sql, ...args) {
    return this.db.query(sql).get(...args);
  }
  run(sql, ...args) {
    return this.db.query(sql).run(...args);
  }
  tx(fn) {
    return this.db.transaction(fn).immediate();
  }
  count(sql, ...args) {
    return this.one(sql, ...args).n;
  }
  credential(username) {
    return this.one("SELECT id,disabled,username,passwordHash,credentialVersion FROM users WHERE username=?", username);
  }
  session(principal) {
    return this.one(`SELECT u.id,u.label,u.username,u.passwordHash,u.credentialVersion,s.expiresAt
      FROM sessions s JOIN users u ON u.id=s.userId WHERE s.hash=? AND s.expiresAt>? AND u.disabled=0 AND u.username IS NOT NULL AND u.passwordHash IS NOT NULL`, principal, Date.now()) ?? unauthorized();
  }
  me(principal) {
    const { id, label, username, expiresAt } = this.session(principal);
    return { id, label, username, expiresAt };
  }
  logout(principal) {
    return this.tx(() => {
      this.session(principal);
      this.run("DELETE FROM sessions WHERE hash=?", principal);
      return { ok: true };
    });
  }
  users() {
    return this.db.query("SELECT id,label,disabled,username,passwordHash IS NULL AS needsSetup FROM users ORDER BY id").all().map((u) => ({ ...u, disabled: !!u.disabled, needsSetup: !!u.needsSetup }));
  }
  invites() {
    return this.db.query("SELECT id,userId,label,vaultId,role,purpose,expiresAt,usedAt,revoked FROM invites ORDER BY id").all().map((i) => ({ ...i, revoked: !!i.revoked }));
  }
  invite(input) {
    const label = shortText(input.label, "label"), vaultId = identifier(input.vaultId), role = memberRole(input.role);
    const userId = input.userId === undefined ? newId() : identifier(input.userId);
    return this.tx(() => {
      if (!this.one("SELECT id FROM vaults WHERE id=?", vaultId))
        fail(404, "not_found");
      if (this.count("SELECT COUNT(*) AS n FROM invites WHERE usedAt IS NULL AND revoked=0 AND expiresAt>?", Date.now()) >= LIMITS.invites)
        fail(413, "quota_exceeded");
      let purpose = "signup";
      if (input.userId !== undefined) {
        const user = this.one("SELECT username,disabled FROM users WHERE id=?", userId);
        if (!user)
          fail(404, "not_found");
        if (user.disabled)
          fail(409, "user_disabled");
        if (user.username !== null)
          purpose = "reset";
      } else {
        if (this.count("SELECT COUNT(*) AS n FROM users") >= LIMITS.users)
          fail(413, "quota_exceeded");
        this.run("INSERT INTO users(id,label) VALUES(?,?)", userId, label);
      }
      const id = newId(), code = secret("invite"), expiresAt = Date.now() + LIMITS.invitationMs;
      this.run("INSERT INTO invites(id,userId,label,vaultId,role,codeHash,expiresAt,purpose) VALUES(?,?,?,?,?,?,?,?)", id, userId, label, vaultId, role, hash(code), expiresAt, purpose);
      return { id, code, userId, expiresAt, purpose };
    });
  }
  revokeInvite(id) {
    return this.tx(() => {
      if (!this.run("UPDATE invites SET revoked=1 WHERE id=?", identifier(id)).changes)
        fail(404, "not_found");
      return { ok: true };
    });
  }
  setDisabled(id, disabled) {
    if (typeof disabled !== "boolean")
      fail(400, "invalid_request");
    return this.tx(() => {
      if (!this.run("UPDATE users SET disabled=? WHERE id=?", +disabled, id).changes)
        fail(404, "not_found");
      if (disabled) {
        this.run("UPDATE users SET passwordHash=NULL,credentialVersion=credentialVersion+1 WHERE id=?", id);
        this.revokeOthers(id, null);
      }
      return { ok: true };
    });
  }
  revokeOthers(id, keep) {
    this.run("DELETE FROM sessions WHERE userId=? AND hash IS NOT ?", id, keep);
    this.run("UPDATE invites SET revoked=1 WHERE userId=? AND usedAt IS NULL AND revoked=0", id);
  }
  throttle(bucket, limit, windowMs) {
    const allowed = this.tx(() => {
      const now = Date.now();
      this.run("DELETE FROM throttles WHERE bucket IN (SELECT bucket FROM throttles WHERE resetAt<=? LIMIT 128)", now);
      const existing = this.one("SELECT attempts FROM throttles WHERE bucket=?", bucket);
      const attempts = existing ? JSON.parse(existing.attempts).filter((time) => time > now - windowMs) : [];
      if (attempts.length >= limit || !existing && this.count("SELECT COUNT(*) AS n FROM throttles") >= 1024)
        return false;
      attempts.push(now);
      this.run("INSERT INTO throttles VALUES(?,?,?,?) ON CONFLICT(bucket) DO UPDATE SET count=excluded.count,resetAt=excluded.resetAt,attempts=excluded.attempts", bucket, attempts.length, Math.max(...attempts) + windowMs, JSON.stringify(attempts));
      return true;
    });
    if (!allowed)
      fail(429, "rate_limited");
  }
  startAuth() {
    this.throttle("global", 60, 60000);
  }
  startChange(principal) {
    this.throttle(`change:${hash(this.me(principal).id)}`, 8, 900000);
  }
  issueSession(userId) {
    const token = secret("session"), now = Date.now(), expiresAt = now + LIMITS.sessionMs;
    this.run("DELETE FROM sessions WHERE hash IN (SELECT hash FROM sessions WHERE expiresAt<=? LIMIT 128)", now);
    this.run("DELETE FROM sessions WHERE userId=? AND hash NOT IN (SELECT hash FROM sessions WHERE userId=? ORDER BY createdAt DESC,rowid DESC LIMIT ?)", userId, userId, LIMITS.sessions - 1);
    this.run("INSERT INTO sessions VALUES(?,?,?,?)", hash(token), userId, now, expiresAt);
    const user = this.one("SELECT id,label,username FROM users WHERE id=?", userId);
    return { token, expiresAt, user };
  }
  async login(input) {
    const username = normalizedUsername(input.username);
    this.throttle(`login:${hash(username ?? "")}`, 8, 900000);
    if (!Object.hasOwn(input, "username") || !Object.hasOwn(input, "password") || Object.hasOwn(input, "code"))
      unauthorized();
    if (!username)
      fail(400, "invalid_username");
    if (!validPassword(input.password))
      fail(400, "invalid_password");
    const before = this.credential(username);
    const encoded = before?.disabled === 0 ? before.passwordHash : null;
    const verified = await verifyPassword(input.password, encoded);
    if (!verified || !before || !encoded)
      unauthorized();
    return this.tx(() => {
      const now = this.credential(username);
      if (!now || !sameCredential(before, now))
        unauthorized();
      return this.issueSession(now.id);
    });
  }
  redeemable(codeHash, purpose, username) {
    const invite = this.one(`SELECT u.id,u.disabled,u.username,u.passwordHash,u.credentialVersion,i.id AS inviteId,i.vaultId,i.role
      FROM invites i JOIN users u ON u.id=i.userId JOIN vaults v ON v.id=i.vaultId
      WHERE i.codeHash=? AND i.purpose=? AND i.usedAt IS NULL AND i.revoked=0 AND i.expiresAt>? AND u.disabled=0`, codeHash, purpose, Date.now());
    if (!invite || (purpose === "signup" ? invite.username !== null || invite.passwordHash !== null : invite.username !== username))
      unauthorized();
    return invite;
  }
  async redeem(purpose, input) {
    const code = typeof input.code === "string" && input.code.length <= 128 ? input.code : "", codeHash = hash(code);
    this.throttle(`code:${codeHash}`, 8, 900000);
    const username = normalizedUsername(input.username);
    if (!username)
      fail(400, "invalid_username");
    if (!validPassword(input.password))
      fail(400, "invalid_password");
    if (!validCode(code))
      unauthorized();
    const before = this.redeemable(codeHash, purpose, username);
    const encoded = await hashPassword(input.password);
    return this.tx(() => {
      const now = this.redeemable(codeHash, purpose, username);
      if (!sameCredential(before, now) || before.inviteId !== now.inviteId || before.vaultId !== now.vaultId || before.role !== now.role)
        unauthorized();
      if (purpose === "signup") {
        if (this.credential(username))
          fail(409, "username_unavailable");
        this.run("UPDATE users SET username=? WHERE id=?", username, now.id);
      }
      this.run("UPDATE users SET passwordHash=?,credentialVersion=credentialVersion+1 WHERE id=?", encoded, now.id);
      this.run("UPDATE invites SET usedAt=? WHERE id=?", Date.now(), now.inviteId);
      this.revokeOthers(now.id, null);
      this.run("INSERT INTO memberships VALUES(?,?,?) ON CONFLICT(userId,vaultId) DO UPDATE SET role=excluded.role", now.id, now.vaultId, now.role);
      return this.issueSession(now.id);
    });
  }
  async change(principal, input) {
    const before = this.session(principal);
    const { currentPassword, newPassword } = input;
    if (!validPassword(currentPassword))
      unauthorized();
    if (!await verifyPassword(currentPassword, before.passwordHash))
      unauthorized();
    const recheck = () => {
      const now = this.session(principal);
      if (!sameCredential({ ...before, disabled: 0 }, { ...now, disabled: 0 }))
        unauthorized();
    };
    recheck();
    if (!validPassword(newPassword))
      fail(400, "invalid_password");
    const encoded = await hashPassword(newPassword);
    return this.tx(() => {
      recheck();
      this.run("UPDATE users SET passwordHash=?,credentialVersion=credentialVersion+1 WHERE id=?", encoded, before.id);
      this.revokeOthers(before.id, principal);
      return { ok: true };
    });
  }
}

// server/store.ts
var publicNote = (n) => ({ id: n.id, vaultId: n.vaultId, path: n.path, content: n.content, revision: n.revision, updatedAt: n.updatedAt, deletedAt: n.deletedAt });
var preparedNote = (path, content) => {
  const normalized = notePath(path), text = noteContent(content);
  return { ...normalized, content: text, contentBytes: bytes(text), exportBytes: bytes(JSON.stringify({ path: normalized.path, content: text })) };
};

class Store {
  db;
  auth;
  constructor(dataDir) {
    if (typeof dataDir !== "string" || !isAbsolute(dataDir) || dataDir === "/")
      throw new Error("invalid_data_directory");
    const dir = resolve(dataDir), file = join(dir, "linked-notes.sqlite");
    const oldMask = process.umask(63);
    let opened;
    try {
      mkdirSync(dir, { recursive: true, mode: 448 });
      if (realpathSync(dir) !== dir || !lstatSync(dir).isDirectory())
        throw new Error("unsafe_data_directory");
      chmodSync(dir, 448);
      for (const path of [file, `${file}-wal`, `${file}-shm`]) {
        try {
          const stat = lstatSync(path);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
            throw new Error("unsafe_database_file");
          chmodSync(path, 384);
        } catch (error) {
          if (error.code !== "ENOENT")
            throw error;
        }
      }
      const fd = openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 384);
      try {
        fchmodSync(fd, 384);
      } finally {
        closeSync(fd);
      }
      opened = new Database(file, { create: true, strict: true });
      this.db = opened;
      this.db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
      this.tx(() => {
        const version = this.one("PRAGMA user_version").user_version;
        if (version === 2)
          return;
        if (version !== 0 && version !== 1)
          throw new Error("unsupported_database_version");
        if (version === 0)
          this.db.exec(`
        CREATE TABLE IF NOT EXISTS vaults(id TEXT PRIMARY KEY,name TEXT NOT NULL,updatedAt INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,label TEXT NOT NULL,disabled INTEGER NOT NULL DEFAULT 0,active INTEGER NOT NULL DEFAULT 0,accessHash TEXT UNIQUE);
        CREATE TABLE IF NOT EXISTS memberships(userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,vaultId TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,role TEXT NOT NULL CHECK(role IN ('reader','editor')),PRIMARY KEY(userId,vaultId));
        CREATE TABLE IF NOT EXISTS invites(id TEXT PRIMARY KEY,userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,label TEXT NOT NULL,vaultId TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,role TEXT NOT NULL,codeHash TEXT NOT NULL UNIQUE,expiresAt INTEGER NOT NULL,usedAt INTEGER,revoked INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX IF NOT EXISTS invite_user ON invites(userId);
        CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,createdAt INTEGER NOT NULL,expiresAt INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS session_user ON sessions(userId,createdAt);
        CREATE TABLE IF NOT EXISTS throttles(bucket TEXT PRIMARY KEY,count INTEGER NOT NULL,resetAt INTEGER NOT NULL,attempts TEXT NOT NULL DEFAULT '[]');
        CREATE INDEX IF NOT EXISTS throttle_expiry ON throttles(resetAt);
        CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY,vaultId TEXT NOT NULL REFERENCES vaults(id) ON DELETE CASCADE,path TEXT NOT NULL,pathKey TEXT NOT NULL,content TEXT NOT NULL,contentBytes INTEGER NOT NULL,exportBytes INTEGER NOT NULL,revision INTEGER NOT NULL,updatedAt INTEGER NOT NULL,deletedAt INTEGER,actor TEXT NOT NULL);
        CREATE UNIQUE INDEX IF NOT EXISTS note_live_path ON notes(vaultId,pathKey) WHERE deletedAt IS NULL;
        CREATE INDEX IF NOT EXISTS note_vault ON notes(vaultId);
        CREATE TABLE IF NOT EXISTS revisions(id TEXT PRIMARY KEY,noteId TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,path TEXT NOT NULL,content TEXT NOT NULL,contentBytes INTEGER NOT NULL,revision INTEGER NOT NULL,createdAt INTEGER NOT NULL,actor TEXT NOT NULL);
        CREATE UNIQUE INDEX IF NOT EXISTS revision_note ON revisions(noteId,revision);`);
        this.db.exec(`ALTER TABLE users ADD COLUMN username TEXT COLLATE NOCASE;
          ALTER TABLE users ADD COLUMN passwordHash TEXT;
          ALTER TABLE users ADD COLUMN credentialVersion INTEGER NOT NULL DEFAULT 0;
          CREATE UNIQUE INDEX user_username ON users(username) WHERE username IS NOT NULL;
          CREATE TRIGGER user_immutable_username BEFORE UPDATE OF username ON users
            WHEN OLD.username IS NOT NULL AND NEW.username IS NOT OLD.username COLLATE BINARY
            BEGIN SELECT RAISE(ABORT,'immutable_username'); END;
          ALTER TABLE invites ADD COLUMN purpose TEXT NOT NULL DEFAULT 'signup' CHECK(purpose IN ('signup','reset'));
          UPDATE users SET accessHash=NULL WHERE accessHash IS NOT NULL;
          DELETE FROM sessions;
          PRAGMA user_version=2;`);
      });
      this.auth = new Credentials(opened);
    } catch (error) {
      opened?.close();
      throw error;
    } finally {
      process.umask(oldMask);
    }
  }
  close() {
    this.db.close();
  }
  one(sql, ...args) {
    return this.db.query(sql).get(...args);
  }
  all(sql, ...args) {
    return this.db.query(sql).all(...args);
  }
  run(sql, ...args) {
    return this.db.query(sql).run(...args);
  }
  tx(fn) {
    return this.db.transaction(fn).immediate();
  }
  count(sql, ...args) {
    return this.one(sql, ...args).n;
  }
  vault(id) {
    const vault = this.one("SELECT id,name,updatedAt FROM vaults WHERE id=?", identifier(id));
    if (!vault)
      fail(404, "not_found");
    return vault;
  }
  requireRole(principal, vaultId, write = false) {
    const user = principal === null ? null : this.auth.me(principal);
    this.vault(vaultId);
    const role = user ? this.one("SELECT role FROM memberships WHERE userId=? AND vaultId=?", user.id, vaultId)?.role : "owner";
    if (!role || write && role === "reader")
      fail(403, "forbidden");
    return { role, actor: user?.id ?? "owner" };
  }
  note(vaultId, noteId) {
    const note = this.one("SELECT * FROM notes WHERE vaultId=? AND id=?", vaultId, identifier(noteId));
    if (!note)
      fail(404, "not_found");
    return note;
  }
  checkQuota(vaultId) {
    const n = this.one(`SELECT COUNT(*) AS count,COALESCE(SUM(contentBytes),0) AS content,
      COALESCE(SUM(CASE WHEN deletedAt IS NULL THEN exportBytes+1 ELSE 0 END),0) AS exported FROM notes WHERE vaultId=?`, vaultId);
    const history = this.count("SELECT COALESCE(SUM(r.contentBytes),0) AS n FROM revisions r JOIN notes n ON n.id=r.noteId WHERE n.vaultId=?", vaultId);
    if (n.count > LIMITS.notes || n.content + history > LIMITS.vaultBytes || n.exported > LIMITS.exportBytes - 1024)
      fail(413, "quota_exceeded");
  }
  touch(vaultId) {
    this.run("UPDATE vaults SET updatedAt=? WHERE id=?", Date.now(), vaultId);
  }
  listVaults(principal) {
    return this.tx(() => {
      const user = principal === null ? null : this.auth.me(principal);
      const select = "SELECT v.id,v.name,v.updatedAt,(SELECT COUNT(*) FROM notes n WHERE n.vaultId=v.id AND n.deletedAt IS NULL) AS noteCount,";
      return user ? this.all(`${select}m.role FROM vaults v JOIN memberships m ON m.vaultId=v.id WHERE m.userId=? ORDER BY v.name,v.id`, user.id) : this.all(`${select}'owner' AS role FROM vaults v ORDER BY v.name,v.id`);
    });
  }
  listNotes(p, v) {
    return this.tx(() => ({ notes: (this.requireRole(p, v), this.all("SELECT id,path,revision,updatedAt,deletedAt FROM notes WHERE vaultId=? ORDER BY pathKey,id", v)), role: this.requireRole(p, v).role }));
  }
  getNote(p, v, id) {
    return this.tx(() => {
      this.requireRole(p, v);
      return publicNote(this.note(v, id));
    });
  }
  history(p, v, id, revisionId) {
    return this.tx(() => {
      this.requireRole(p, v);
      this.note(v, id);
      if (!revisionId)
        return { revisions: this.all("SELECT id,path,revision,createdAt,actor FROM revisions WHERE noteId=? ORDER BY revision DESC", id) };
      const revision = this.one("SELECT id,path,content,revision,createdAt,actor FROM revisions WHERE noteId=? AND id=?", id, identifier(revisionId));
      if (!revision)
        fail(404, "not_found");
      return { revision };
    });
  }
  index(p, v) {
    return this.tx(() => {
      this.requireRole(p, v);
      return this.all("SELECT id,path,content,revision,updatedAt FROM notes WHERE vaultId=? AND deletedAt IS NULL ORDER BY pathKey,id", v);
    });
  }
  exportVault(p, v) {
    return this.tx(() => {
      this.requireRole(p, v);
      return { format: "linked-notes-v1", vault: { name: this.vault(v).name }, notes: this.all("SELECT path,content FROM notes WHERE vaultId=? AND deletedAt IS NULL ORDER BY pathKey,id", v) };
    });
  }
  insert(v, actor, input) {
    if (this.one("SELECT id FROM notes WHERE vaultId=? AND pathKey=? AND deletedAt IS NULL", v, input.pathKey))
      fail(409, "conflict");
    const id = newId(), now = Date.now();
    this.run("INSERT INTO notes VALUES(?,?,?,?,?,?,?,?,?,?,?)", id, v, input.path, input.pathKey, input.content, input.contentBytes, input.exportBytes, 1, now, null, actor);
    return publicNote(this.note(v, id));
  }
  createNote(p, v, path, content) {
    const input = preparedNote(path, content);
    return this.tx(() => {
      const { actor } = this.requireRole(p, v, true);
      const note = this.insert(v, actor, input);
      this.checkQuota(v);
      this.touch(v);
      return note;
    });
  }
  mutateNote(p, v, id, mode, input) {
    const revision = revisionNumber(input.revision), change = mode === "edit" ? preparedNote(input.path, input.content) : null;
    return this.tx(() => {
      const { actor } = this.requireRole(p, v, true), old = this.note(v, id);
      if (old.revision !== revision)
        fail(409, "conflict");
      if (mode === "restore" ? old.deletedAt === null : old.deletedAt !== null)
        fail(409, mode === "restore" ? "note_not_deleted" : "note_deleted");
      const path = change ?? old, deletedAt = mode === "delete" ? Date.now() : null;
      if (deletedAt === null && this.one("SELECT id FROM notes WHERE vaultId=? AND pathKey=? AND deletedAt IS NULL AND id<>?", v, path.pathKey, id))
        fail(409, "conflict");
      this.run("INSERT INTO revisions VALUES(?,?,?,?,?,?,?,?)", newId(), id, old.path, old.content, old.contentBytes, old.revision, old.updatedAt, old.actor);
      this.run("DELETE FROM revisions WHERE noteId=? AND id NOT IN (SELECT id FROM revisions WHERE noteId=? ORDER BY revision DESC LIMIT ?)", id, id, LIMITS.revisions);
      this.run("UPDATE notes SET path=?,pathKey=?,content=?,contentBytes=?,exportBytes=?,revision=revision+1,updatedAt=?,deletedAt=?,actor=? WHERE id=? AND vaultId=?", path.path, path.pathKey, path.content, path.contentBytes, path.exportBytes, Date.now(), deletedAt, actor, id, v);
      this.checkQuota(v);
      this.touch(v);
      return publicNote(this.note(v, id));
    });
  }
  importNotes(p, v, input) {
    if (!Array.isArray(input))
      fail(400, "invalid_request");
    if (input.length > LIMITS.files)
      fail(413, "import_too_large");
    const seen = new Set;
    const notes = input.map((value) => {
      const entry = record(value, ["path", "content"]), note = preparedNote(entry.path, entry.content);
      if (seen.has(note.pathKey))
        fail(409, "conflict");
      seen.add(note.pathKey);
      return note;
    });
    return this.tx(() => {
      const { actor } = this.requireRole(p, v, true);
      for (const note of notes)
        this.insert(v, actor, note);
      this.checkQuota(v);
      if (notes.length)
        this.touch(v);
      return { imported: notes.length };
    });
  }
  state() {
    return this.tx(() => ({
      vaults: this.listVaults(null).map(({ role: _, ...vault }) => vault),
      users: this.auth.users(),
      memberships: this.all("SELECT userId,vaultId,role FROM memberships ORDER BY userId,vaultId"),
      invites: this.auth.invites()
    }));
  }
  createVault(name) {
    const text = shortText(name, "name");
    return this.tx(() => {
      if (this.count("SELECT COUNT(*) AS n FROM vaults") >= LIMITS.vaults)
        fail(413, "quota_exceeded");
      const id = newId();
      this.run("INSERT INTO vaults VALUES(?,?,?)", id, text, Date.now());
      return { ...this.vault(id), noteCount: 0 };
    });
  }
  renameVault(id, name) {
    const text = shortText(name, "name");
    return this.tx(() => {
      this.vault(id);
      this.run("UPDATE vaults SET name=?,updatedAt=? WHERE id=?", text, Date.now(), id);
      return { ...this.vault(id), noteCount: this.count("SELECT COUNT(*) AS n FROM notes WHERE vaultId=? AND deletedAt IS NULL", id) };
    });
  }
  membership(input, remove) {
    const userId = identifier(input.userId), vaultId = identifier(input.vaultId), role = remove ? null : memberRole(input.role);
    return this.tx(() => {
      if (!this.one("SELECT id FROM users WHERE id=?", userId))
        fail(404, "not_found");
      this.vault(vaultId);
      if (remove)
        this.run("DELETE FROM memberships WHERE userId=? AND vaultId=?", userId, vaultId);
      else
        this.run("INSERT INTO memberships VALUES(?,?,?) ON CONFLICT(userId,vaultId) DO UPDATE SET role=excluded.role", userId, vaultId, role);
      this.run("UPDATE invites SET revoked=1 WHERE userId=? AND vaultId=? AND usedAt IS NULL AND revoked=0", userId, vaultId);
      return { ok: true };
    });
  }
}

// server/api.ts
function createService({ dataDir, pageToken, ownerToken }) {
  const development = pageToken === "" || pageToken === "dev-preview";
  if (!development && !ownerToken)
    return { fetch: async () => json({ error: "configuration_error" }, 503), close() {} };
  const store = new Store(dataDir);
  let closed = false;
  async function handle(req) {
    if (closed)
      fail(503, "unavailable");
    if (!development && !matches(req.headers.get("x-open-bot-page-token"), pageToken))
      fail(401, "unauthorized");
    const path = new URL(req.url).pathname;
    if (path.length > 4096 || /%(?:2f|5c|00)/i.test(path))
      fail(400, "invalid_path");
    const parts = path.split("/").slice(1), prefix = parts.shift(), method = req.method;
    if (prefix !== "api" && prefix !== "client-api")
      fail(404, "not_found");
    const owner = prefix === "api";
    let principal = null;
    if (owner) {
      if ((!development || ownerToken) && !matches(req.headers.get("x-open-bot-owner-token"), ownerToken))
        fail(401, "unauthorized");
    } else {
      const route = parts.length === 1 ? parts[0] : null;
      if (method === "POST" && (route === "login" || route === "register" || route === "reset-password" || route === "change-password")) {
        store.auth.startAuth();
      }
      if (method === "POST" && (route === "login" || route === "register" || route === "reset-password")) {
        const body = await readJson(req, ["username", "password", "code"]);
        if (closed)
          fail(503, "unavailable");
        if (route === "login")
          return json(await store.auth.login(body));
        return json(await store.auth.redeem(route === "register" ? "signup" : "reset", body), route === "register" ? 201 : 200);
      }
      const token = req.headers.get("x-linked-notes-session") ?? "";
      if (!validSession(token))
        fail(401, "unauthorized");
      principal = hash(token);
      const { id, label, username, expiresAt } = store.auth.me(principal);
      if (route === "me" && method === "GET")
        return json({ user: { id, label, username }, expiresAt });
      if (route === "logout" && method === "POST") {
        await readJson(req, []);
        return json(store.auth.logout(principal));
      }
      if (route === "change-password" && method === "POST") {
        store.auth.startChange(principal);
        const body = await readJson(req, ["currentPassword", "newPassword"]);
        if (closed)
          fail(503, "unavailable");
        return json(await store.auth.change(principal, body));
      }
    }
    if (owner && parts[0] === "admin") {
      if (method === "GET" && parts.length === 2 && parts[1] === "state")
        return json(store.state());
      if (method === "POST" && parts.length === 2 && parts[1] === "vaults") {
        const body = await readJson(req, ["name"]);
        return json({ vault: store.createVault(body.name) }, 201);
      }
      if (method === "PATCH" && parts.length === 3 && parts[1] === "vaults") {
        const body = await readJson(req, ["name"]);
        return json({ vault: store.renameVault(identifier(parts[2]), body.name) });
      }
      if (method === "POST" && parts.length === 2 && parts[1] === "invites") {
        return json(store.auth.invite(await readJson(req, ["label", "vaultId", "role", "userId"])), 201);
      }
      if (method === "DELETE" && parts.length === 3 && parts[1] === "invites") {
        await readJson(req, []);
        return json(store.auth.revokeInvite(identifier(parts[2])));
      }
      if (method === "PATCH" && parts.length === 3 && parts[1] === "users") {
        const body = await readJson(req, ["disabled"]);
        return json(store.auth.setDisabled(identifier(parts[2]), body.disabled));
      }
      if ((method === "PUT" || method === "DELETE") && parts.length === 2 && parts[1] === "memberships") {
        return json(store.membership(await readJson(req, method === "PUT" ? ["userId", "vaultId", "role"] : ["userId", "vaultId"]), method === "DELETE"));
      }
      fail(404, "not_found");
    }
    if (parts[0] !== "vaults")
      fail(404, "not_found");
    if (parts.length === 1 && method === "GET")
      return json({ vaults: store.listVaults(principal) });
    const vaultId = identifier(parts[1]);
    store.requireRole(principal, vaultId, method !== "GET");
    if (parts.length === 3) {
      if (method === "GET") {
        if (parts[2] === "notes")
          return json(store.listNotes(principal, vaultId));
        if (parts[2] === "index")
          return json({ notes: store.index(principal, vaultId) });
        if (parts[2] === "export")
          return json(store.exportVault(principal, vaultId));
      }
      if (method === "POST" && parts[2] === "notes") {
        const body = await readJson(req, ["path", "content"]);
        return json({ note: store.createNote(principal, vaultId, body.path, body.content) }, 201);
      }
      if (method === "POST" && parts[2] === "import") {
        const body = await readJson(req, ["notes"]);
        return json(store.importNotes(principal, vaultId, body.notes));
      }
    }
    if (parts[2] !== "notes" || parts.length < 4)
      fail(404, "not_found");
    const noteId = identifier(parts[3]);
    if (parts.length === 4) {
      if (method === "GET")
        return json({ note: store.getNote(principal, vaultId, noteId) });
      if (method === "PUT" || method === "DELETE") {
        const body = await readJson(req, method === "PUT" ? ["path", "content", "revision"] : ["revision"]);
        return json({ note: store.mutateNote(principal, vaultId, noteId, method === "PUT" ? "edit" : "delete", body) });
      }
    }
    if (parts.length === 5 && parts[4] === "restore" && method === "POST") {
      return json({ note: store.mutateNote(principal, vaultId, noteId, "restore", await readJson(req, ["revision"])) });
    }
    if ((parts.length === 5 || parts.length === 6) && parts[4] === "history" && method === "GET") {
      return json(store.history(principal, vaultId, noteId, parts.length === 6 ? identifier(parts[5]) : undefined));
    }
    fail(404, "not_found");
  }
  return {
    async fetch(req) {
      try {
        return await handle(req);
      } catch (error) {
        return json({ error: error instanceof ApiError ? error.code : "unavailable" }, error instanceof ApiError ? error.status : 503);
      }
    },
    close() {
      if (!closed) {
        closed = true;
        store.close();
      }
    }
  };
}
export {
  createService
};
