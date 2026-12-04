// Private consistent snapshot before a credential-schema migration. No restore path.
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";

const directory = join(homedir(), ".open-bot/pages-data/linked-notes");
const source = join(directory, "linked-notes.sqlite");
if (!existsSync(source)) { console.log(JSON.stringify({ ok: true, noDatabase: true })); process.exit(0) }
const backups = join(homedir(), ".open-bot/pages-data/linked-notes-backups");
mkdirSync(backups, { recursive: true, mode: 0o700 });
const id = "before-password-login-" + Date.now() + "-" + randomBytes(4).toString("hex");
const db = new Database(source, { readonly: true, create: false });
try {
  const bytes = db.serialize();
  const target = join(backups, id + ".sqlite");
  writeFileSync(target, bytes, { mode: 0o600, flag: "wx" });
  const check = new Database(target, { readonly: true, create: false });
  try {
    const integrity = check.query("PRAGMA integrity_check").get() as Record<string, string>;
    if (Object.values(integrity)[0] !== "ok") throw new Error("backup_integrity_failed");
  } finally { check.close() }
  console.log(JSON.stringify({ ok: true, backupId: id, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length }));
} finally { db.close() }
