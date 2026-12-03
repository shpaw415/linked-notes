export interface Vault { id: string; name: string; role?: string; noteCount: number; updatedAt: number }
export interface NoteMeta { id: string; path: string; revision: number; updatedAt: number; deletedAt: number | null }
export interface Note extends NoteMeta { vaultId?: string; content: string }
export type Api = (path: string, body?: unknown, method?: string) => Promise<any>;

export function normalizePath(path: string): string {
  return path.normalize("NFC").replace(/\.md$/i, "").trim();
}
export function titleOf(path: string): string { return normalizePath(path).split("/").at(-1) || path }
export function wikiLinks(source: string): string[] {
  return [...source.replace(/```[\s\S]*?```/g, "").matchAll(/\[\[([^\]\n]{1,240})\]\]/g)].map(m => m[1].split("|")[0].split("#")[0].trim()).filter(Boolean);
}
export function tagsOf(source: string): string[] {
  return [...new Set([...source.replace(/```[\s\S]*?```/g, "").matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)].map(m => m[1]))];
}
// API collections are immutable snapshots: publish a new array after a refresh/write.
// Weak keys let logout/vault changes release both text and derived indexes.
interface Lookup { exact: Map<string, NoteMeta | null>; base: Map<string, NoteMeta | null>; paths: Map<string, NoteMeta>; byId: Map<string, NoteMeta> }
const lookups = new WeakMap<readonly NoteMeta[], Lookup>();
function lookup(notes: readonly NoteMeta[]): Lookup {
  let cached = lookups.get(notes); if (cached) return cached;
  cached = { exact: new Map(), base: new Map(), paths: new Map(), byId: new Map() };
  const add = (map: Map<string, NoteMeta | null>, key: string, note: NoteMeta) => map.set(key, map.has(key) ? null : note);
  for (const note of notes) {
    const path = note.path; cached.byId.set(note.id, note);
    if (!cached.paths.has(path)) cached.paths.set(path, note);
    if (note.deletedAt) continue;
    add(cached.exact, normalizePath(path).toLocaleLowerCase(), note);
    add(cached.base, titleOf(path).toLocaleLowerCase(), note);
  }
  lookups.set(notes, cached); return cached;
}
export function noteById<T extends NoteMeta>(notes: readonly T[], id: string): T | undefined { return lookup(notes).byId.get(id) as T | undefined }
export function resolveLink(target: string, from: string, notes: readonly NoteMeta[]): NoteMeta | null {
  let decoded = target.split("|")[0].split("#")[0];
  try { decoded = decodeURIComponent(decoded) } catch { /* literal path */ }
  const key = normalizePath(decoded).toLocaleLowerCase();
  const cached = lookup(notes);
  if (!key) return cached.paths.get(from) || null;
  const exact = cached.exact.get(key);
  if (exact) return exact;
  const folder = from.includes("/") ? from.slice(0, from.lastIndexOf("/") + 1) : "";
  return cached.exact.get(folder.toLocaleLowerCase() + key) || cached.base.get(key) || null;
}
interface Connections { edges: { source: string; target: string }[]; incoming: Map<string, Note[]> }
const connections = new WeakMap<readonly Note[], Connections>();
function savedConnections(notes: readonly Note[]): Connections {
  let cached = connections.get(notes); if (cached) return cached;
  cached = { edges: [], incoming: new Map() }; lookup(notes);
  for (const note of notes) {
    if (note.deletedAt) continue;
    const targets = new Set<string>(), from = note.path;
    for (const link of new Set(wikiLinks(note.content))) {
      const to = resolveLink(link, from, notes);
      if (!to || to.id === note.id || targets.has(to.id)) continue;
      targets.add(to.id); cached.edges.push({ source: note.id, target: to.id });
      const incoming = cached.incoming.get(to.id) || []; incoming.push(note); cached.incoming.set(to.id, incoming);
    }
  }
  connections.set(notes, cached); return cached;
}
export function edgesOf(notes: readonly Note[]): { source: string; target: string }[] { return savedConnections(notes).edges }
export function backlinksOf(notes: readonly Note[], id: string): readonly Note[] { return savedConnections(notes).incoming.get(id) || [] }

// ZIP STORE, UTF-8 filenames and real CRC32: portable Markdown, no dependency.
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
export function zipMarkdown(notes: { path: string; content: string }[]): Blob {
  const local: Uint8Array[] = [], central: Uint8Array[] = [];
  const encoder = new TextEncoder(); let offset = 0, size = 0;
  for (const note of notes) {
    const name = encoder.encode(note.path), data = encoder.encode(note.content), crc = crc32(data);
    const header = new Uint8Array(30 + name.length), h = new DataView(header.buffer);
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x800, true);
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true);
    h.setUint16(26, name.length, true); header.set(name, 30);
    const record = new Uint8Array(46 + name.length), c = new DataView(record.buffer);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true);
    c.setUint16(8, 0x800, true); c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true); c.setUint32(42, offset, true); record.set(name, 46);
    local.push(header, data); central.push(record); offset += header.length + data.length; size += record.length;
  }
  const end = new Uint8Array(22), e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, notes.length, true); e.setUint16(10, notes.length, true);
  e.setUint32(12, size, true); e.setUint32(16, offset, true);
  return new Blob([...local, ...central, end] as BlobPart[], { type: "application/zip" });
}
