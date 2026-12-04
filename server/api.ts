import { Store, type Principal } from "./store";
import { ApiError, fail, hash, identifier, json, matches, readJson, validSession } from "./security";

export type ServiceOptions = { dataDir: string; pageToken: string; ownerToken: string };
export function createService({ dataDir, pageToken, ownerToken }: ServiceOptions): { fetch(req: Request): Promise<Response>; close(): void } {
  const development = pageToken === "" || pageToken === "dev-preview";
  // Missing owner configuration must never turn a public proxy into an administrator.
  if (!development && !ownerToken) return { fetch: async () => json({ error: "configuration_error" }, 503), close() {} };
  const store = new Store(dataDir);
  let closed = false;
  async function handle(req: Request): Promise<Response> {
    if (closed) fail(503, "unavailable");
    if (!development && !matches(req.headers.get("x-open-bot-page-token"), pageToken)) fail(401, "unauthorized");
    const path = new URL(req.url).pathname;
    if (path.length > 4096 || /%(?:2f|5c|00)/i.test(path)) fail(400, "invalid_path");
    const parts = path.split("/").slice(1), prefix = parts.shift(), method = req.method;
    if (prefix !== "api" && prefix !== "client-api") fail(404, "not_found");
    const owner = prefix === "api";
    let principal: Principal = null;
    if (owner) {
      if ((!development || ownerToken) && !matches(req.headers.get("x-open-bot-owner-token"), ownerToken)) fail(401, "unauthorized");
    } else {
      const route = parts.length === 1 ? parts[0] : null;
      if (method === "POST" && (route === "login" || route === "register" || route === "reset-password" || route === "change-password")) {
        store.auth.startAuth();
      }
      if (method === "POST" && (route === "login" || route === "register" || route === "reset-password")) {
        const body = await readJson(req, ["username", "password", "code"]);
        if (closed) fail(503, "unavailable");
        if (route === "login") return json(await store.auth.login(body));
        return json(await store.auth.redeem(route === "register" ? "signup" : "reset", body), route === "register" ? 201 : 200);
      }
      const token = req.headers.get("x-linked-notes-session") ?? "";
      if (!validSession(token)) fail(401, "unauthorized");
      principal = hash(token);
      const { id, label, username, expiresAt } = store.auth.me(principal);
      if (route === "me" && method === "GET") return json({ user: { id, label, username }, expiresAt });
      if (route === "logout" && method === "POST") {
        await readJson(req, []);
        return json(store.auth.logout(principal));
      }
      if (route === "change-password" && method === "POST") {
        store.auth.startChange(principal);
        const body = await readJson(req, ["currentPassword", "newPassword"]);
        if (closed) fail(503, "unavailable");
        return json(await store.auth.change(principal, body));
      }
    }
    if (owner && parts[0] === "admin") {
      if (method === "GET" && parts.length === 2 && parts[1] === "state") return json(store.state());
      if (method === "POST" && parts.length === 2 && parts[1] === "vaults") {
        const body = await readJson(req, ["name"]); return json({ vault: store.createVault(body.name) }, 201);
      }
      if (method === "PATCH" && parts.length === 3 && parts[1] === "vaults") {
        const body = await readJson(req, ["name"]); return json({ vault: store.renameVault(identifier(parts[2]), body.name) });
      }
      if (method === "POST" && parts.length === 2 && parts[1] === "invites") {
        return json(store.auth.invite(await readJson(req, ["label", "vaultId", "role", "userId"])), 201);
      }
      if (method === "DELETE" && parts.length === 3 && parts[1] === "invites") {
        await readJson(req, []); return json(store.auth.revokeInvite(identifier(parts[2])));
      }
      if (method === "PATCH" && parts.length === 3 && parts[1] === "users") {
        const body = await readJson(req, ["disabled"]); return json(store.auth.setDisabled(identifier(parts[2]), body.disabled));
      }
      if ((method === "PUT" || method === "DELETE") && parts.length === 2 && parts[1] === "memberships") {
        return json(store.membership(await readJson(req, method === "PUT" ? ["userId", "vaultId", "role"] : ["userId", "vaultId"]), method === "DELETE"));
      }
      fail(404, "not_found");
    }
    if (parts[0] !== "vaults") fail(404, "not_found");
    if (parts.length === 1 && method === "GET") return json({ vaults: store.listVaults(principal) });
    const vaultId = identifier(parts[1]);
    // Rechecked inside every transaction after awaiting an untrusted request body.
    store.requireRole(principal, vaultId, method !== "GET");
    if (parts.length === 3) {
      if (method === "GET") {
        if (parts[2] === "notes") return json(store.listNotes(principal, vaultId));
        if (parts[2] === "index") return json({ notes: store.index(principal, vaultId) });
        if (parts[2] === "export") return json(store.exportVault(principal, vaultId));
      }
      if (method === "POST" && parts[2] === "notes") {
        const body = await readJson(req, ["path", "content"]);
        return json({ note: store.createNote(principal, vaultId, body.path, body.content) }, 201);
      }
      if (method === "POST" && parts[2] === "import") {
        const body = await readJson(req, ["notes"]); return json(store.importNotes(principal, vaultId, body.notes));
      }
    }
    if (parts[2] !== "notes" || parts.length < 4) fail(404, "not_found");
    const noteId = identifier(parts[3]);
    if (parts.length === 4) {
      if (method === "GET") return json({ note: store.getNote(principal, vaultId, noteId) });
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
      try { return await handle(req); }
      catch (error) { return json({ error: error instanceof ApiError ? error.code : "unavailable" }, error instanceof ApiError ? error.status : 503); }
    },
    close() { if (!closed) { closed = true; store.close(); } },
  };
}
