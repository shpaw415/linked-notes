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
var validCode = (code) => /^ln-(invite|access)-[a-f0-9]{64}$/.test(code);
var validSession = (token) => /^ln-session-[a-f0-9]{64}$/.test(token);
function wellFormed(text) {
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text);
}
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

// server/store.ts
var publicNote = (n) => ({ id: n.id, vaultId: n.vaultId, path: n.path, content: n.content, revision: n.revision, updatedAt: n.updatedAt, deletedAt: n.deletedAt });
var preparedNote = (path, content) => {
  const normalized = notePath(path), text = noteContent(content);
  return { ...normalized, content: text, contentBytes: bytes(text), exportBytes: bytes(JSON.stringify({ path: normalized.path, content: text })) };
};

class Store {
  db;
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
      const version = this.one("PRAGMA user_version").user_version;
      if (version !== 0 && version !== 1)
        throw new Error("unsupported_database_version");
      this.db.exec(`BEGIN IMMEDIATE;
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
        CREATE UNIQUE INDEX IF NOT EXISTS revision_note ON revisions(noteId,revision);
        PRAGMA user_version=1; COMMIT;`);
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
  user(id) {
    const user = this.one("SELECT id,label,disabled FROM users WHERE id=?", identifier(id));
    if (!user)
      fail(404, "not_found");
    return user;
  }
  me(principal) {
    const user = this.one("SELECT u.id,u.label,s.expiresAt FROM sessions s JOIN users u ON u.id=s.userId WHERE s.hash=? AND s.expiresAt>? AND u.disabled=0 AND u.active=1", principal, Date.now());
    if (!user)
      fail(401, "unauthorized");
    return user;
  }
  requireRole(principal, vaultId, write = false) {
    const user = principal === null ? null : this.me(principal);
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
      const user = principal === null ? null : this.me(principal);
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
      users: this.all("SELECT id,label,disabled FROM users ORDER BY id").map((u) => ({ ...u, disabled: !!u.disabled })),
      memberships: this.all("SELECT userId,vaultId,role FROM memberships ORDER BY userId,vaultId"),
      invites: this.all("SELECT id,userId,label,vaultId,role,expiresAt,usedAt,revoked FROM invites ORDER BY id").map((i) => ({ ...i, revoked: !!i.revoked }))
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
  invite(input) {
    const label = shortText(input.label, "label"), vaultId = identifier(input.vaultId), role = memberRole(input.role);
    const userId = input.userId === undefined ? newId() : identifier(input.userId);
    return this.tx(() => {
      this.vault(vaultId);
      if (this.count("SELECT COUNT(*) AS n FROM invites WHERE usedAt IS NULL AND revoked=0 AND expiresAt>?", Date.now()) >= LIMITS.invites)
        fail(413, "quota_exceeded");
      if (input.userId !== undefined) {
        if (this.user(userId).disabled)
          fail(409, "user_disabled");
      } else {
        if (this.count("SELECT COUNT(*) AS n FROM users") >= LIMITS.users)
          fail(413, "quota_exceeded");
        this.run("INSERT INTO users(id,label) VALUES(?,?)", userId, label);
      }
      const id = newId(), code = secret("invite"), expiresAt = Date.now() + LIMITS.invitationMs;
      this.run("INSERT INTO invites(id,userId,label,vaultId,role,codeHash,expiresAt) VALUES(?,?,?,?,?,?,?)", id, userId, label, vaultId, role, hash(code), expiresAt);
      return { id, code, userId, expiresAt };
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
      this.user(id);
      this.run("UPDATE users SET disabled=? WHERE id=?", +disabled, id);
      if (disabled) {
        this.run("UPDATE users SET accessHash=NULL WHERE id=?", id);
        this.run("DELETE FROM sessions WHERE userId=?", id);
        this.run("UPDATE invites SET revoked=1 WHERE userId=?", id);
      }
      return { ok: true };
    });
  }
  membership(input, remove) {
    const userId = identifier(input.userId), vaultId = identifier(input.vaultId), role = remove ? null : memberRole(input.role);
    return this.tx(() => {
      this.user(userId);
      this.vault(vaultId);
      if (remove)
        this.run("DELETE FROM memberships WHERE userId=? AND vaultId=?", userId, vaultId);
      else
        this.run("INSERT INTO memberships VALUES(?,?,?) ON CONFLICT(userId,vaultId) DO UPDATE SET role=excluded.role", userId, vaultId, role);
      this.run("UPDATE invites SET revoked=1 WHERE userId=? AND vaultId=? AND usedAt IS NULL AND revoked=0", userId, vaultId);
      return { ok: true };
    });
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
  startLogin() {
    this.throttle("global", 60, 60000);
  }
  issueSession(userId) {
    const token = secret("session"), now = Date.now(), expiresAt = now + LIMITS.sessionMs;
    this.run("DELETE FROM sessions WHERE hash IN (SELECT hash FROM sessions WHERE expiresAt<=? LIMIT 128)", now);
    this.run("DELETE FROM sessions WHERE userId=? AND hash NOT IN (SELECT hash FROM sessions WHERE userId=? ORDER BY createdAt DESC,rowid DESC LIMIT ?)", userId, userId, LIMITS.sessions - 1);
    this.run("INSERT INTO sessions VALUES(?,?,?,?)", hash(token), userId, now, expiresAt);
    const user = this.user(userId);
    return { token, expiresAt, user: { id: user.id, label: user.label } };
  }
  login(input) {
    const code = typeof input === "string" && input.length <= 128 ? input : "";
    this.throttle(`code:${hash(code)}`, 8, 900000);
    if (!validCode(code))
      fail(401, "unauthorized");
    return this.tx(() => {
      if (code.startsWith("ln-access-")) {
        const user = this.one("SELECT id FROM users WHERE accessHash=? AND disabled=0 AND active=1", hash(code));
        if (!user)
          fail(401, "unauthorized");
        return this.issueSession(user.id);
      }
      const invite = this.one(`SELECT i.id,i.userId,i.vaultId,i.role FROM invites i JOIN users u ON u.id=i.userId
        WHERE i.codeHash=? AND i.usedAt IS NULL AND i.revoked=0 AND i.expiresAt>? AND u.disabled=0`, hash(code), Date.now());
      if (!invite)
        fail(401, "unauthorized");
      const accessCode = secret("access");
      this.run("UPDATE invites SET usedAt=? WHERE id=?", Date.now(), invite.id);
      this.run("UPDATE invites SET revoked=1 WHERE userId=? AND id<>? AND usedAt IS NULL", invite.userId, invite.id);
      this.run("DELETE FROM sessions WHERE userId=?", invite.userId);
      this.run("UPDATE users SET active=1,accessHash=? WHERE id=?", hash(accessCode), invite.userId);
      this.run("INSERT INTO memberships VALUES(?,?,?) ON CONFLICT(userId,vaultId) DO UPDATE SET role=excluded.role", invite.userId, invite.vaultId, invite.role);
      return { ...this.issueSession(invite.userId), accessCode };
    });
  }
  logout(p) {
    return this.tx(() => {
      this.me(p);
      this.run("DELETE FROM sessions WHERE hash=?", p);
      return { ok: true };
    });
  }
  rotate(p) {
    return this.tx(() => {
      const user = this.me(p), accessCode = secret("access");
      this.run("UPDATE users SET accessHash=? WHERE id=?", hash(accessCode), user.id);
      this.run("DELETE FROM sessions WHERE userId=? AND hash<>?", user.id, p);
      return { accessCode };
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
      if (parts.length === 1 && parts[0] === "login" && method === "POST") {
        store.startLogin();
        const body = await readJson(req, ["code"]);
        if (closed)
          fail(503, "unavailable");
        return json(store.login(body.code));
      }
      const token = req.headers.get("x-linked-notes-session") ?? "";
      if (!validSession(token))
        fail(401, "unauthorized");
      principal = hash(token);
      store.me(principal);
      if (parts.length === 1) {
        if (parts[0] === "me" && method === "GET") {
          const { id, label, expiresAt } = store.me(principal);
          return json({ user: { id, label }, expiresAt });
        }
        if ((parts[0] === "logout" || parts[0] === "rotate-code") && method === "POST") {
          await readJson(req, []);
          return json(parts[0] === "logout" ? store.logout(principal) : store.rotate(principal));
        }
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
        return json(store.invite(await readJson(req, ["label", "vaultId", "role", "userId"])), 201);
      }
      if (method === "DELETE" && parts.length === 3 && parts[1] === "invites") {
        await readJson(req, []);
        return json(store.revokeInvite(identifier(parts[2])));
      }
      if (method === "PATCH" && parts.length === 3 && parts[1] === "users") {
        const body = await readJson(req, ["disabled"]);
        return json(store.setDisabled(identifier(parts[2]), body.disabled));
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
