import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const LIMITS = Object.freeze({
  request: 2 * 1024 * 1024, content: 256 * 1024, vaultBytes: 16 * 1024 * 1024,
  exportBytes: 18 * 1024 * 1024, notes: 2000, revisions: 30, files: 100,
  vaults: 100, users: 500, invites: 500, sessions: 10,
  invitationMs: 24 * 60 * 60 * 1000, sessionMs: 8 * 60 * 60 * 1000,
});
export class ApiError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}
export function fail(status: number, code: string): never { throw new ApiError(status, code); }
export const bytes = (text: string) => Buffer.byteLength(text, "utf8");
export const hash = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
export const newId = () => randomBytes(16).toString("hex");
export const secret = (kind: "invite" | "session") => `ln-${kind}-${randomBytes(32).toString("hex")}`;
export function matches(value: string | null, expected: string): boolean {
  return value !== null && timingSafeEqual(Buffer.from(hash(value), "hex"), Buffer.from(hash(expected), "hex"));
}
export const validCode = (code: string) => /^ln-invite-[a-f0-9]{64}$/.test(code);
export const validSession = (token: string) => /^ln-session-[a-f0-9]{64}$/.test(token);

function wellFormed(text: string): boolean {
  return text.isWellFormed();
}
export function normalizedUsername(value: unknown): string | null {
  const name = typeof value === "string" ? value.trim() : "";
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,39}$/.test(name) ? name.toLowerCase() : null;
}
export function validPassword(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 12 || value.length > 512 || !wellFormed(value) || bytes(value) > 1024) return false;
  const length = [...value].length;
  return length >= 12 && length <= 256;
}

const ARGON2 = { algorithm: "argon2id", memoryCost: 65536, timeCost: 3 } as const;
// Hash of discarded random bytes, never an account credential. Keep the same cost as real hashes.
const DUMMY_HASH = "$argon2id$v=19$m=65536,t=3,p=1$EPpsbIKdtOXFGcbZXANr0kkVm9J43i7YEybn62jN0a0$d3KFRrb5IEZgfgl0LN9QFeUwjXeuHdQHKMZ/6reye1Q";
let passwordJobs = 0;
async function passwordJob<T>(work: () => Promise<T>): Promise<T> {
  if (passwordJobs >= 2) fail(429, "rate_limited");
  passwordJobs++;
  try { return await work(); } finally { passwordJobs--; }
}
export const hashPassword = (password: string) => passwordJob(() => Bun.password.hash(password, ARGON2));
export const verifyPassword = (password: string, encoded: string | null) =>
  passwordJob(() => Bun.password.verify(password, encoded ?? DUMMY_HASH, "argon2id"));
export function identifier(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{32}$/.test(value)) fail(400, "invalid_id");
  return value;
}
export function shortText(value: unknown, kind: "name" | "label"): string {
  if (typeof value !== "string" || !wellFormed(value)) fail(400, `invalid_${kind}`);
  const text = value.normalize("NFC");
  if (!text.trim() || text !== text.trim() || bytes(text) > 120 || /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(text)) {
    fail(400, `invalid_${kind}`);
  }
  return text;
}
export function notePath(value: unknown): { path: string; pathKey: string } {
  if (typeof value !== "string" || !wellFormed(value)) fail(400, "invalid_path");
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
export function noteContent(value: unknown): string {
  if (typeof value !== "string" || !wellFormed(value)) fail(400, "invalid_content");
  if (bytes(value) > LIMITS.content) fail(413, "note_too_large");
  return value;
}
export function revisionNumber(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) fail(400, "invalid_revision");
  return value as number;
}
export function memberRole(value: unknown): "reader" | "editor" {
  if (value !== "reader" && value !== "editor") fail(400, "invalid_role");
  return value;
}
export function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(400, "invalid_request");
  if (Object.keys(value).some(key => !keys.includes(key))) fail(400, "invalid_request");
  return value as Record<string, unknown>;
}

// Do not trust Content-Length: count the bytes actually read, including chunked bodies.
export async function readJson(req: Request, keys: readonly string[]): Promise<Record<string, unknown>> {
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") fail(400, "json_required");
  const declared = req.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > LIMITS.request)) {
    fail(/^\d+$/.test(declared) ? 413 : 400, /^\d+$/.test(declared) ? "body_too_large" : "invalid_request");
  }
  if (!req.body) fail(400, "invalid_json");
  const reader = req.body.getReader(), chunks: Uint8Array[] = [];
  let total = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ApiError(400, "body_timeout")), 10_000);
  });
  try {
    for (let reads = 0; ; reads++) {
      if (reads > 65536) fail(413, "body_too_large");
      const { done, value } = await Promise.race([reader.read(), timeout]);
      if (done) break;
      total += value.byteLength;
      if (total > LIMITS.request) fail(413, "body_too_large");
      chunks.push(value);
    }
    const data = Buffer.concat(chunks, total);
    return record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)), keys);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    fail(400, "invalid_json");
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
  } });
}
