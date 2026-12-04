import { Database } from "bun:sqlite";
import { chmodSync, closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { LIMITS, bytes, fail, identifier, memberRole, newId, noteContent, notePath, record, revisionNumber, shortText } from "./security";
import { Credentials } from "./credentials";

type Bind = string | number | null;
export type Principal = string | null; // hashed session credential, or the independently authenticated owner
type Note = { id: string; vaultId: string; path: string; content: string; revision: number; updatedAt: number; deletedAt: number | null };
type StoredNote = Note & { pathKey: string; actor: string; contentBytes: number; exportBytes: number };
const publicNote = (n: Note): Note => ({ id: n.id, vaultId: n.vaultId, path: n.path, content: n.content, revision: n.revision, updatedAt: n.updatedAt, deletedAt: n.deletedAt });
const preparedNote = (path: unknown, content: unknown) => {
  const normalized = notePath(path), text = noteContent(content);
  return { ...normalized, content: text, contentBytes: bytes(text), exportBytes: bytes(JSON.stringify({ path: normalized.path, content: text })) };
};

export class Store {
  private db: Database;
  readonly auth: Credentials;
  constructor(dataDir: string) {
    if (typeof dataDir !== "string" || !isAbsolute(dataDir) || dataDir === "/") throw new Error("invalid_data_directory");
    const dir = resolve(dataDir), file = join(dir, "linked-notes.sqlite");
    const oldMask = process.umask(0o077);
    let opened: Database | undefined;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (realpathSync(dir) !== dir || !lstatSync(dir).isDirectory()) throw new Error("unsafe_data_directory");
      chmodSync(dir, 0o700);
      for (const path of [file, `${file}-wal`, `${file}-shm`]) {
        try {
          const stat = lstatSync(path);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error("unsafe_database_file");
          chmodSync(path, 0o600);
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }
      const fd = openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
      try { fchmodSync(fd, 0o600); } finally { closeSync(fd); }
      opened = new Database(file, { create: true, strict: true });
      this.db = opened;
      this.db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
      this.tx(() => {
        const version = this.one<{ user_version: number }>("PRAGMA user_version")!.user_version;
        if (version === 2) return;
        if (version !== 0 && version !== 1) throw new Error("unsupported_database_version");
        if (version === 0) this.db.exec(`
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
        // Preserve all identities and data; never carry legacy sign-in authority forward.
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
    } catch (error) { opened?.close(); throw error; }
    finally { process.umask(oldMask); }
  }
  close() { this.db.close(); }
  private one<T>(sql: string, ...args: Bind[]): T | undefined { return this.db.query(sql).get(...args) as T | undefined; }
  private all<T = Record<string, unknown>>(sql: string, ...args: Bind[]): T[] { return this.db.query(sql).all(...args) as T[]; }
  private run(sql: string, ...args: Bind[]) { return this.db.query(sql).run(...args); }
  private tx<T>(fn: () => T): T { return this.db.transaction(fn).immediate(); }
  private count(sql: string, ...args: Bind[]): number { return this.one<{ n: number }>(sql, ...args)!.n; }
  private vault(id: string) {
    const vault = this.one<{ id: string; name: string; updatedAt: number }>("SELECT id,name,updatedAt FROM vaults WHERE id=?", identifier(id));
    if (!vault) fail(404, "not_found");
    return vault;
  }
  requireRole(principal: Principal, vaultId: string, write = false): { role: "owner" | "editor" | "reader"; actor: string } {
    const user = principal === null ? null : this.auth.me(principal);
    this.vault(vaultId);
    const role = user ? this.one<{ role: "reader" | "editor" }>("SELECT role FROM memberships WHERE userId=? AND vaultId=?", user.id, vaultId)?.role : "owner";
    if (!role || (write && role === "reader")) fail(403, "forbidden");
    return { role, actor: user?.id ?? "owner" };
  }
  private note(vaultId: string, noteId: string): StoredNote {
    const note = this.one<StoredNote>("SELECT * FROM notes WHERE vaultId=? AND id=?", vaultId, identifier(noteId));
    if (!note) fail(404, "not_found");
    return note;
  }
  private checkQuota(vaultId: string) {
    const n = this.one<{ count: number; content: number; exported: number }>(`SELECT COUNT(*) AS count,COALESCE(SUM(contentBytes),0) AS content,
      COALESCE(SUM(CASE WHEN deletedAt IS NULL THEN exportBytes+1 ELSE 0 END),0) AS exported FROM notes WHERE vaultId=?`, vaultId)!;
    const history = this.count("SELECT COALESCE(SUM(r.contentBytes),0) AS n FROM revisions r JOIN notes n ON n.id=r.noteId WHERE n.vaultId=?", vaultId);
    // Escaped JSON can exceed the raw Markdown size; reserve envelope/name overhead too.
    if (n.count > LIMITS.notes || n.content + history > LIMITS.vaultBytes || n.exported > LIMITS.exportBytes - 1024) fail(413, "quota_exceeded");
  }
  private touch(vaultId: string) { this.run("UPDATE vaults SET updatedAt=? WHERE id=?", Date.now(), vaultId); }
  listVaults(principal: Principal) {
    return this.tx(() => {
      const user = principal === null ? null : this.auth.me(principal);
      const select = "SELECT v.id,v.name,v.updatedAt,(SELECT COUNT(*) FROM notes n WHERE n.vaultId=v.id AND n.deletedAt IS NULL) AS noteCount,";
      return user ? this.all(`${select}m.role FROM vaults v JOIN memberships m ON m.vaultId=v.id WHERE m.userId=? ORDER BY v.name,v.id`, user.id)
        : this.all(`${select}'owner' AS role FROM vaults v ORDER BY v.name,v.id`);
    });
  }
  listNotes(p: Principal, v: string) {
    return this.tx(() => ({ notes: (this.requireRole(p, v), this.all("SELECT id,path,revision,updatedAt,deletedAt FROM notes WHERE vaultId=? ORDER BY pathKey,id", v)), role: this.requireRole(p, v).role }));
  }
  getNote(p: Principal, v: string, id: string) { return this.tx(() => { this.requireRole(p, v); return publicNote(this.note(v, id)); }); }
  history(p: Principal, v: string, id: string, revisionId?: string) {
    return this.tx(() => {
      this.requireRole(p, v); this.note(v, id);
      if (!revisionId) return { revisions: this.all("SELECT id,path,revision,createdAt,actor FROM revisions WHERE noteId=? ORDER BY revision DESC", id) };
      const revision = this.one("SELECT id,path,content,revision,createdAt,actor FROM revisions WHERE noteId=? AND id=?", id, identifier(revisionId));
      if (!revision) fail(404, "not_found");
      return { revision };
    });
  }
  index(p: Principal, v: string) {
    return this.tx(() => { this.requireRole(p, v); return this.all("SELECT id,path,content,revision,updatedAt FROM notes WHERE vaultId=? AND deletedAt IS NULL ORDER BY pathKey,id", v); });
  }
  exportVault(p: Principal, v: string) {
    return this.tx(() => {
      this.requireRole(p, v);
      return { format: "linked-notes-v1", vault: { name: this.vault(v).name }, notes: this.all("SELECT path,content FROM notes WHERE vaultId=? AND deletedAt IS NULL ORDER BY pathKey,id", v) };
    });
  }
  private insert(v: string, actor: string, input: ReturnType<typeof preparedNote>): Note {
    if (this.one("SELECT id FROM notes WHERE vaultId=? AND pathKey=? AND deletedAt IS NULL", v, input.pathKey)) fail(409, "conflict");
    const id = newId(), now = Date.now();
    this.run("INSERT INTO notes VALUES(?,?,?,?,?,?,?,?,?,?,?)", id, v, input.path, input.pathKey, input.content, input.contentBytes, input.exportBytes, 1, now, null, actor);
    return publicNote(this.note(v, id));
  }
  createNote(p: Principal, v: string, path: unknown, content: unknown) {
    const input = preparedNote(path, content);
    return this.tx(() => { const { actor } = this.requireRole(p, v, true); const note = this.insert(v, actor, input); this.checkQuota(v); this.touch(v); return note; });
  }
  mutateNote(p: Principal, v: string, id: string, mode: "edit" | "delete" | "restore", input: Record<string, unknown>) {
    const revision = revisionNumber(input.revision), change = mode === "edit" ? preparedNote(input.path, input.content) : null;
    return this.tx(() => {
      const { actor } = this.requireRole(p, v, true), old = this.note(v, id);
      if (old.revision !== revision) fail(409, "conflict");
      if (mode === "restore" ? old.deletedAt === null : old.deletedAt !== null) fail(409, mode === "restore" ? "note_not_deleted" : "note_deleted");
      const path = change ?? old, deletedAt = mode === "delete" ? Date.now() : null;
      if (deletedAt === null && this.one("SELECT id FROM notes WHERE vaultId=? AND pathKey=? AND deletedAt IS NULL AND id<>?", v, path.pathKey, id)) fail(409, "conflict");
      this.run("INSERT INTO revisions VALUES(?,?,?,?,?,?,?,?)", newId(), id, old.path, old.content, old.contentBytes, old.revision, old.updatedAt, old.actor);
      this.run("DELETE FROM revisions WHERE noteId=? AND id NOT IN (SELECT id FROM revisions WHERE noteId=? ORDER BY revision DESC LIMIT ?)", id, id, LIMITS.revisions);
      this.run("UPDATE notes SET path=?,pathKey=?,content=?,contentBytes=?,exportBytes=?,revision=revision+1,updatedAt=?,deletedAt=?,actor=? WHERE id=? AND vaultId=?", path.path, path.pathKey, path.content, path.contentBytes, path.exportBytes, Date.now(), deletedAt, actor, id, v);
      this.checkQuota(v); this.touch(v);
      return publicNote(this.note(v, id));
    });
  }
  importNotes(p: Principal, v: string, input: unknown) {
    if (!Array.isArray(input)) fail(400, "invalid_request");
    if (input.length > LIMITS.files) fail(413, "import_too_large");
    const seen = new Set<string>();
    const notes = input.map(value => {
      const entry = record(value, ["path", "content"]), note = preparedNote(entry.path, entry.content);
      if (seen.has(note.pathKey)) fail(409, "conflict");
      seen.add(note.pathKey); return note;
    });
    return this.tx(() => {
      const { actor } = this.requireRole(p, v, true);
      for (const note of notes) this.insert(v, actor, note);
      this.checkQuota(v); if (notes.length) this.touch(v);
      return { imported: notes.length };
    });
  }
  state() {
    return this.tx(() => ({
      vaults: this.listVaults(null).map(({ role: _, ...vault }) => vault),
      users: this.auth.users(),
      memberships: this.all("SELECT userId,vaultId,role FROM memberships ORDER BY userId,vaultId"),
      invites: this.auth.invites(),
    }));
  }
  createVault(name: unknown) {
    const text = shortText(name, "name");
    return this.tx(() => {
      if (this.count("SELECT COUNT(*) AS n FROM vaults") >= LIMITS.vaults) fail(413, "quota_exceeded");
      const id = newId(); this.run("INSERT INTO vaults VALUES(?,?,?)", id, text, Date.now());
      return { ...this.vault(id), noteCount: 0 };
    });
  }
  renameVault(id: string, name: unknown) {
    const text = shortText(name, "name");
    return this.tx(() => { this.vault(id); this.run("UPDATE vaults SET name=?,updatedAt=? WHERE id=?", text, Date.now(), id); return { ...this.vault(id), noteCount: this.count("SELECT COUNT(*) AS n FROM notes WHERE vaultId=? AND deletedAt IS NULL", id) }; });
  }
  membership(input: Record<string, unknown>, remove: boolean) {
    const userId = identifier(input.userId), vaultId = identifier(input.vaultId), role = remove ? null : memberRole(input.role);
    return this.tx(() => {
      if (!this.one("SELECT id FROM users WHERE id=?", userId)) fail(404, "not_found");
      this.vault(vaultId);
      if (remove) this.run("DELETE FROM memberships WHERE userId=? AND vaultId=?", userId, vaultId);
      else this.run("INSERT INTO memberships VALUES(?,?,?) ON CONFLICT(userId,vaultId) DO UPDATE SET role=excluded.role", userId, vaultId, role);
      // A stale invitation must not restore rights the owner just changed or removed.
      this.run("UPDATE invites SET revoked=1 WHERE userId=? AND vaultId=? AND usedAt IS NULL AND revoked=0", userId, vaultId);
      return { ok: true };
    });
  }
}
