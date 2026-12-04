import type { Database } from "bun:sqlite";
import { LIMITS, fail, hash, hashPassword, identifier, memberRole, newId, normalizedUsername, secret, shortText, validCode, validPassword, verifyPassword } from "./security";

type Bind = string | number | null;
type Purpose = "signup" | "reset";
type User = { id: string; label: string; username: string };
type Credential = { id: string; disabled: number; username: string | null; passwordHash: string | null; credentialVersion: number };
type Invite = Credential & { inviteId: string; vaultId: string; role: string };
function unauthorized(): never { return fail(401, "unauthorized"); }
const sameCredential = (before: Credential, now: Credential) => now.disabled === 0 && before.id === now.id &&
  before.username === now.username && before.credentialVersion === now.credentialVersion && before.passwordHash === now.passwordHash;

export class Credentials {
  constructor(private db: Database) {}
  private one<T>(sql: string, ...args: Bind[]): T | null { return this.db.query(sql).get(...args) as T | null; }
  private run(sql: string, ...args: Bind[]) { return this.db.query(sql).run(...args); }
  private tx<T>(fn: () => T): T { return this.db.transaction(fn).immediate(); }
  private count(sql: string, ...args: Bind[]): number { return this.one<{ n: number }>(sql, ...args)!.n; }
  private credential(username: string | null) {
    return this.one<Credential>("SELECT id,disabled,username,passwordHash,credentialVersion FROM users WHERE username=?", username);
  }
  private session(principal: string) {
    return this.one<User & { expiresAt: number; passwordHash: string; credentialVersion: number }>(`SELECT u.id,u.label,u.username,u.passwordHash,u.credentialVersion,s.expiresAt
      FROM sessions s JOIN users u ON u.id=s.userId WHERE s.hash=? AND s.expiresAt>? AND u.disabled=0 AND u.username IS NOT NULL AND u.passwordHash IS NOT NULL`, principal, Date.now()) ?? unauthorized();
  }
  me(principal: string) {
    const { id, label, username, expiresAt } = this.session(principal);
    return { id, label, username, expiresAt };
  }
  logout(principal: string) {
    return this.tx(() => { this.session(principal); this.run("DELETE FROM sessions WHERE hash=?", principal); return { ok: true }; });
  }
  users() {
    return (this.db.query("SELECT id,label,disabled,username,passwordHash IS NULL AS needsSetup FROM users ORDER BY id").all() as
      (Omit<User, "username"> & { username: string | null; disabled: number; needsSetup: number })[])
      .map(u => ({ ...u, disabled: !!u.disabled, needsSetup: !!u.needsSetup }));
  }
  invites() {
    return (this.db.query("SELECT id,userId,label,vaultId,role,purpose,expiresAt,usedAt,revoked FROM invites ORDER BY id").all() as { revoked: number }[])
      .map(i => ({ ...i, revoked: !!i.revoked }));
  }
  invite(input: Record<string, unknown>) {
    const label = shortText(input.label, "label"), vaultId = identifier(input.vaultId), role = memberRole(input.role);
    const userId = input.userId === undefined ? newId() : identifier(input.userId);
    return this.tx(() => {
      if (!this.one("SELECT id FROM vaults WHERE id=?", vaultId)) fail(404, "not_found");
      if (this.count("SELECT COUNT(*) AS n FROM invites WHERE usedAt IS NULL AND revoked=0 AND expiresAt>?", Date.now()) >= LIMITS.invites) fail(413, "quota_exceeded");
      let purpose: Purpose = "signup";
      if (input.userId !== undefined) {
        const user = this.one<Pick<Credential, "username" | "disabled">>("SELECT username,disabled FROM users WHERE id=?", userId);
        if (!user) fail(404, "not_found");
        if (user.disabled) fail(409, "user_disabled");
        if (user.username !== null) purpose = "reset";
      } else {
        if (this.count("SELECT COUNT(*) AS n FROM users") >= LIMITS.users) fail(413, "quota_exceeded");
        this.run("INSERT INTO users(id,label) VALUES(?,?)", userId, label);
      }
      const id = newId(), code = secret("invite"), expiresAt = Date.now() + LIMITS.invitationMs;
      this.run("INSERT INTO invites(id,userId,label,vaultId,role,codeHash,expiresAt,purpose) VALUES(?,?,?,?,?,?,?,?)", id, userId, label, vaultId, role, hash(code), expiresAt, purpose);
      return { id, code, userId, expiresAt, purpose };
    });
  }
  revokeInvite(id: string) {
    return this.tx(() => { if (!this.run("UPDATE invites SET revoked=1 WHERE id=?", identifier(id)).changes) fail(404, "not_found"); return { ok: true }; });
  }
  setDisabled(id: string, disabled: unknown) {
    if (typeof disabled !== "boolean") fail(400, "invalid_request");
    return this.tx(() => {
      if (!this.run("UPDATE users SET disabled=? WHERE id=?", +disabled, id).changes) fail(404, "not_found");
      if (disabled) {
        this.run("UPDATE users SET passwordHash=NULL,credentialVersion=credentialVersion+1 WHERE id=?", id);
        this.revokeOthers(id, null);
      }
      return { ok: true };
    });
  }
  private revokeOthers(id: string, keep: string | null) {
    this.run("DELETE FROM sessions WHERE userId=? AND hash IS NOT ?", id, keep);
    this.run("UPDATE invites SET revoked=1 WHERE userId=? AND usedAt IS NULL AND revoked=0", id);
  }
  private throttle(bucket: string, limit: number, windowMs: number) {
    const allowed = this.tx(() => {
      const now = Date.now();
      this.run("DELETE FROM throttles WHERE bucket IN (SELECT bucket FROM throttles WHERE resetAt<=? LIMIT 128)", now);
      const existing = this.one<{ attempts: string }>("SELECT attempts FROM throttles WHERE bucket=?", bucket);
      const attempts: number[] = existing ? JSON.parse(existing.attempts).filter((time: number) => time > now - windowMs) : [];
      if (attempts.length >= limit || (!existing && this.count("SELECT COUNT(*) AS n FROM throttles") >= 1024)) return false;
      attempts.push(now);
      this.run("INSERT INTO throttles VALUES(?,?,?,?) ON CONFLICT(bucket) DO UPDATE SET count=excluded.count,resetAt=excluded.resetAt,attempts=excluded.attempts", bucket, attempts.length, Math.max(...attempts) + windowMs, JSON.stringify(attempts));
      return true;
    });
    if (!allowed) fail(429, "rate_limited");
  }
  startAuth() { this.throttle("global", 60, 60_000); }
  startChange(principal: string) { this.throttle(`change:${hash(this.me(principal).id)}`, 8, 900_000); }
  private issueSession(userId: string) {
    const token = secret("session"), now = Date.now(), expiresAt = now + LIMITS.sessionMs;
    this.run("DELETE FROM sessions WHERE hash IN (SELECT hash FROM sessions WHERE expiresAt<=? LIMIT 128)", now);
    this.run("DELETE FROM sessions WHERE userId=? AND hash NOT IN (SELECT hash FROM sessions WHERE userId=? ORDER BY createdAt DESC,rowid DESC LIMIT ?)", userId, userId, LIMITS.sessions - 1);
    this.run("INSERT INTO sessions VALUES(?,?,?,?)", hash(token), userId, now, expiresAt);
    const user = this.one<User>("SELECT id,label,username FROM users WHERE id=?", userId)!;
    return { token, expiresAt, user };
  }
  async login(input: Record<string, unknown>) {
    const username = normalizedUsername(input.username);
    this.throttle(`login:${hash(username ?? "")}`, 8, 900_000);
    if (!Object.hasOwn(input, "username") || !Object.hasOwn(input, "password") || Object.hasOwn(input, "code")) unauthorized();
    if (!username) fail(400, "invalid_username");
    if (!validPassword(input.password)) fail(400, "invalid_password");
    const before = this.credential(username);
    const encoded = before?.disabled === 0 ? before.passwordHash : null;
    const verified = await verifyPassword(input.password, encoded);
    if (!verified || !before || !encoded) unauthorized();
    return this.tx(() => {
      // No roles are cached in sessions; every vault request reads current memberships.
      const now = this.credential(username);
      if (!now || !sameCredential(before, now)) unauthorized();
      return this.issueSession(now.id);
    });
  }
  private redeemable(codeHash: string, purpose: Purpose, username: string) {
    const invite = this.one<Invite>(`SELECT u.id,u.disabled,u.username,u.passwordHash,u.credentialVersion,i.id AS inviteId,i.vaultId,i.role
      FROM invites i JOIN users u ON u.id=i.userId JOIN vaults v ON v.id=i.vaultId
      WHERE i.codeHash=? AND i.purpose=? AND i.usedAt IS NULL AND i.revoked=0 AND i.expiresAt>? AND u.disabled=0`, codeHash, purpose, Date.now());
    if (!invite || (purpose === "signup" ? invite.username !== null || invite.passwordHash !== null : invite.username !== username)) unauthorized();
    return invite;
  }
  async redeem(purpose: Purpose, input: Record<string, unknown>) {
    const code = typeof input.code === "string" && input.code.length <= 128 ? input.code : "", codeHash = hash(code);
    this.throttle(`code:${codeHash}`, 8, 900_000);
    const username = normalizedUsername(input.username);
    if (!username) fail(400, "invalid_username");
    if (!validPassword(input.password)) fail(400, "invalid_password");
    if (!validCode(code)) unauthorized();
    const before = this.redeemable(codeHash, purpose, username);
    const encoded = await hashPassword(input.password);
    // Immediate transaction is the first decision point after hashing. Re-read all authority here.
    return this.tx(() => {
      const now = this.redeemable(codeHash, purpose, username);
      if (!sameCredential(before, now) || before.inviteId !== now.inviteId || before.vaultId !== now.vaultId || before.role !== now.role) unauthorized();
      if (purpose === "signup") {
        if (this.credential(username)) fail(409, "username_unavailable");
        this.run("UPDATE users SET username=? WHERE id=?", username, now.id);
      }
      this.run("UPDATE users SET passwordHash=?,credentialVersion=credentialVersion+1 WHERE id=?", encoded, now.id);
      this.run("UPDATE invites SET usedAt=? WHERE id=?", Date.now(), now.inviteId);
      this.revokeOthers(now.id, null);
      // Only the explicitly invited vault may change; unrelated memberships remain intact.
      this.run("INSERT INTO memberships VALUES(?,?,?) ON CONFLICT(userId,vaultId) DO UPDATE SET role=excluded.role", now.id, now.vaultId, now.role);
      return this.issueSession(now.id);
    });
  }
  async change(principal: string, input: Record<string, unknown>) {
    const before = this.session(principal);
    const { currentPassword, newPassword } = input;
    if (!validPassword(currentPassword)) unauthorized();
    if (!await verifyPassword(currentPassword, before.passwordHash)) unauthorized();
    const recheck = () => {
      const now = this.session(principal);
      if (!sameCredential({ ...before, disabled: 0 }, { ...now, disabled: 0 })) unauthorized();
    };
    recheck();
    if (!validPassword(newPassword)) fail(400, "invalid_password");
    const encoded = await hashPassword(newPassword);
    return this.tx(() => {
      recheck();
      this.run("UPDATE users SET passwordHash=?,credentialVersion=credentialVersion+1 WHERE id=?", encoded, before.id);
      this.revokeOthers(before.id, principal);
      return { ok: true };
    });
  }
}
