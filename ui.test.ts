import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { backlinksOf, edgesOf, noteById, resolveLink, type Note } from "./server/model";
import { button, control, deferred, DomNode, flush, installDOM } from "./ui-test-dom";

const initial = installDOM();
const { Editor } = await import("./server/editor");
const { administer } = await import("./server/admin");
const { startApp } = await import("./server/app");
initial.restore();
let dom: ReturnType<typeof installDOM>, stop: (() => void) | undefined;
beforeEach(() => { dom = installDOM() });
afterEach(() => { try { stop?.(); expect(dom.storageTouches).toEqual([]) } finally { stop = undefined; dom.restore() } });

const note = (id: string, path: string, content = "", deletedAt: number | null = null): Note => ({ id, vaultId: "vault-a", path, content, revision: 1, updatedAt: 1, deletedAt });
const alpha = () => note("alpha", "Alpha.md", "Synthetic private Alpha");
const beta = () => note("beta", "Beta.md", "Synthetic private Beta");
type RequestFixture = { path: string; method: string; body: any; session: string | undefined; signal: AbortSignal; options: RequestInit };
function expectSessionRelease(request: RequestFixture, token: string): void {
  expect(request.path).toBe("logout"); expect(request.method).toBe("POST"); expect(request.session).toBe(token);
  expect(new Headers(request.options.headers).get("content-type")).toBe("application/json");
  expect(request.options.body).toBe("{}");
}
const fixturePassword = " synthetic 🧪 password ", fixtureCode = "fixture-single-use";
const session = (username = "synthetic-a") => {
  const b = username.toLowerCase() === "synthetic-b";
  return { token: b ? "session-b-fixture" : "session-a-fixture", user: { id: b ? "user-b" : "user-a", label: b ? "User B" : "User A", username: username.toLowerCase() }, expiresAt: 30000000 };
};
function appFixture() {
  const notes = [alpha(), beta()], calls: RequestFixture[] = [], overrides = new Map<string, (r: RequestFixture) => any>();
  let role = "editor";
  (globalThis as any).fetch = async (url: string, init: RequestInit) => {
    const path = new URL(url, "https://fixture.invalid/client/").pathname.replace(/^\/(client-api|api)\//, "");
    const call: RequestFixture = { path, method: init.method!, body: init.body ? JSON.parse(String(init.body)) : undefined, session: (init.headers as any)?.["x-linked-notes-session"], signal: init.signal!, options: init }; calls.push(call);
    let data: any;
    if (overrides.has(call.method + " " + path)) data = await overrides.get(call.method + " " + path)!(call);
    else if (path === "login" || path === "register" || path === "reset-password") data = session(call.body.username);
    else if (path === "change-password") data = { ok: true };
    else if (path === "logout") data = { ok: true };
    else if (path === "vaults") data = { vaults: [{ id: "vault-a", name: "A private vault", role, noteCount: notes.length, updatedAt: 1 }] };
    else if (path === "vaults/vault-a/index") data = { notes: notes.filter(n => !n.deletedAt) };
    else if (path === "vaults/vault-a/notes" && call.method === "GET") data = { notes, role };
    else if (/^vaults\/vault-a\/notes\/(alpha|beta)$/.test(path) && call.method === "GET") data = { note: notes.find(n => n.id === path.split("/").at(-1)) };
    else throw new Error("Unexpected fixture request: " + call.method + " " + path);
    return data instanceof Response ? data : Response.json(data);
  };
  stop = startApp(dom.root as unknown as HTMLElement, true);
  return { notes, calls, overrides, setRole(next: string) { role = next } };
}
const authForm = (mode: string, host = dom.body) => host.querySelector(`form[data-auth-mode="${mode}"]`)!;
function fill(form: DomNode, fields: Record<string, string>): void { for (const [name, value] of Object.entries(fields)) control(form, name).value = value }
const secretValues = (form: DomNode) => form.querySelectorAll('input[type="password"]').map(n => n.value);
async function signIn(username = "synthetic-a", host = dom.root): Promise<void> {
  const form = authForm("login", host); fill(form, { username, password: fixturePassword }); await form.emit("submit"); await flush();
}
const source = (host = dom.root) => host.querySelector("textarea.source")!;
async function renew(username = "synthetic-a"): Promise<void> {
  await button(dom.root, "My access").click(); await button(dom.body, "Sign in again").click();
  await signIn(username, dom.body.querySelectorAll("dialog").at(-1)!);
}
function editorFixture(api: (...args: any[]) => Promise<any>, changed = async (_n: Note) => {}) {
  const ed = new Editor(dom.root as unknown as HTMLElement, { api, index: () => [], follow() {}, changed });
  return ed;
}

describe("password authentication forms", () => {
  test("default login sends only username and exact password and clears on failure and success", async () => {
    const f = appFixture(), form = authForm("login");
    expect(form.querySelectorAll("input").map(n => [n.name, n.autocomplete, n.type, n.required])).toEqual([
      ["username", "username", "text", true], ["password", "current-password", "password", true],
    ]);
    f.overrides.set("POST login", () => Response.json({ error: "unauthorized" }, { status: 401 }));
    await signIn(" Synthetic-A ");
    const request = f.calls[0]; expect(request.path).toBe("login");
    expect(request.body).toEqual({ username: "Synthetic-A", password: fixturePassword });
    expect(request.options.credentials).toBe("omit"); expect(request.options.redirect).toBe("error"); expect(request.session).toBeUndefined();
    expect(form.textContent).toContain("Incorrect username or password"); expect(secretValues(form)).toEqual([""]);
    f.overrides.set("POST login", () => Response.json({ error: fixturePassword }, { status: 500 })); await signIn();
    expect(form.textContent).not.toContain(fixturePassword); expect(form.textContent).toContain("Could not complete");
    f.overrides.delete("POST login"); await signIn();
    expect(form.isConnected).toBe(false); expect(secretValues(form)).toEqual([""]); expect(dom.root.querySelector(".identity")!.textContent).toBe("User A");
  });

  for (const [mode, action, path] of [["register", "Create account", "register"], ["reset", "Reset password", "reset-password"]] as const) {
    test(`${mode}: explicit fields, validation, exact request, and secret cleanup`, async () => {
      const f = appFixture(); await button(dom.root, action).click(); const form = authForm(mode);
      expect(authForm("login")).toBeNull();
      expect(form.querySelectorAll("input").map(n => [n.name, n.autocomplete])).toEqual([
        ["code", "one-time-code"], ["username", "username"], ["password", "new-password"], ["confirmPassword", "new-password"],
      ]);
      expect(dom.root.textContent).toContain("administrator");
      fill(form, { username: " Synthetic-A ", password: fixturePassword, confirmPassword: fixturePassword });
      await form.emit("submit"); expect(form.textContent).toContain("Enter your single-use code");
      fill(form, { code: ` ${fixtureCode} `, username: "x!" }); await form.emit("submit");
      expect(form.textContent).toContain("3 to 40 characters");
      fill(form, { username: " Synthetic-A " });
      for (const invalid of ["short", "🧪".repeat(257), fixturePassword + "\uD800"]) {
        fill(form, { password: invalid, confirmPassword: invalid }); await form.emit("submit"); expect(form.textContent).toContain("12 to 256");
      }
      fill(form, { password: fixturePassword }); await form.emit("submit");
      expect(form.textContent).toContain("Passwords do not match"); expect(dom.document.activeElement).toBe(control(form, "confirmPassword")); expect(f.calls).toEqual([]);
      fill(form, { confirmPassword: fixturePassword });
      const error = mode === "register" ? "username_unavailable" : "unauthorized";
      f.overrides.set("POST " + path, () => Response.json({ error }, { status: mode === "register" ? 409 : 401 }));
      await form.emit("submit"); expect(secretValues(form)).toEqual(["", "", ""]);
      expect(form.textContent).toContain(mode === "register" ? "username is unavailable" : "code or details were not accepted");
      const response = deferred<Response>(), password = "🧪".repeat(256);
      f.overrides.set("POST " + path, () => response.promise);
      fill(form, { code: ` ${fixtureCode} `, password, confirmPassword: password });
      const submitting = form.emit("submit"); await flush(); await form.emit("submit"); await button(dom.root, "Sign in").click();
      expect(authForm(mode)).toBe(form); expect(f.calls.filter(r => r.path === path)).toHaveLength(2);
      expect(f.calls.at(-1)!.body).toEqual({ code: fixtureCode, username: "Synthetic-A", password });
      expect(f.calls.at(-1)!.session).toBeUndefined();
      response.resolve(Response.json(session(), { status: mode === "register" ? 201 : 200 })); await submitting; await flush();
      expect(form.isConnected).toBe(false); expect(secretValues(form)).toEqual(["", "", ""]);
      expect(dom.root.querySelector(".identity")!.textContent).toBe("User A"); expect(dom.body.querySelector("dialog")).toBeNull();
    });
  }

  test("switching forms and disposing clear secrets; a late session is not adopted", async () => {
    const f = appFixture(), login = authForm("login"); fill(login, { password: fixturePassword });
    await button(dom.root, "Create account").click(); expect(secretValues(login)).toEqual([""]);
    const register = authForm("register"); fill(register, { code: fixtureCode, password: fixturePassword, confirmPassword: fixturePassword });
    await button(dom.root, "Reset password").click(); expect(secretValues(register)).toEqual(["", "", ""]);
    await register.emit("submit"); expect(f.calls).toEqual([]);
    const reset = authForm("reset"), pending = deferred<any>(); f.overrides.set("POST reset-password", () => pending.promise);
    fill(reset, { code: fixtureCode, username: "synthetic-a", password: fixturePassword, confirmPassword: fixturePassword });
    const submitting = reset.emit("submit"); await flush(); stop!(); stop = undefined;
    expect(secretValues(reset)).toEqual(["", "", ""]); expect(f.calls[0].signal.aborted).toBe(true);
    pending.resolve(session()); await submitting; await flush();
    expect(dom.root.children).toEqual([]); expect(f.calls.map(r => r.path)).toEqual(["reset-password", "logout"]);
    expectSessionRelease(f.calls[1], "session-a-fixture");
  });

  test("My access validates and changes the password without replacing the draft or active session", async () => {
    const f = appFixture(); await signIn(); await button(dom.root, "Alpha").click(); await source().type("Draft survives password change");
    await button(dom.root, "My access").click(); await button(dom.body, "Change my password").click();
    const form = authForm("change-password"), modal = form.closest("dialog")!, replacement = " second synthetic password ";
    expect(control(form, "username").value).toBe("synthetic-a"); expect(control(form, "username").readOnly).toBe(true);
    expect(form.querySelectorAll("input").map(n => [n.name, n.autocomplete])).toEqual([
      ["username", "username"], ["currentPassword", "current-password"], ["newPassword", "new-password"], ["confirmPassword", "new-password"],
    ]);
    await form.emit("submit"); expect(form.textContent).toContain("Enter your current password");
    fill(form, { currentPassword: fixturePassword, newPassword: "short" }); await form.emit("submit"); expect(form.textContent).toContain("12 to 256");
    fill(form, { newPassword: replacement }); await form.emit("submit"); expect(form.textContent).toContain("Passwords do not match");
    expect(f.calls.some(r => r.path === "change-password")).toBe(false);
    f.overrides.set("POST change-password", () => Response.json({ error: "unauthorized" }, { status: 401 }));
    fill(form, { confirmPassword: replacement }); await form.emit("submit");
    expect(form.textContent).toContain("Incorrect current password or expired session"); expect(secretValues(form)).toEqual(["", "", ""]);
    const response = deferred<any>(); f.overrides.set("POST change-password", () => response.promise);
    fill(form, { currentPassword: fixturePassword, newPassword: replacement, confirmPassword: replacement });
    const changing = form.emit("submit"); await flush(); await modal.emit("cancel"); await button(modal, "×").click(); await form.emit("submit");
    expect(modal.open).toBe(true); expect(f.calls.filter(r => r.path === "change-password")).toHaveLength(2);
    expect(f.calls.at(-1)!.body).toEqual({ currentPassword: fixturePassword, newPassword: replacement }); expect(f.calls.at(-1)!.session).toBe("session-a-fixture");
    response.resolve({ ok: true }); await changing;
    expect(secretValues(form)).toEqual(["", "", ""]); expect(dom.body.querySelector("dialog")).toBeNull(); expect(dom.body.textContent).toContain("Password changed");
    expect(source().value).toBe("Draft survives password change"); expect(dom.root.textContent).toContain("Unsaved changes");
    await button(dom.root, "↻").click(); expect(f.calls.at(-1)!.session).toBe("session-a-fixture");
  });

  test("dismissing password change scrubs detached inputs and makes the form inert", async () => {
    const f = appFixture(); await signIn(); await button(dom.root, "My access").click(); await button(dom.body, "Change my password").click();
    const form = authForm("change-password"); fill(form, { currentPassword: fixturePassword, newPassword: fixturePassword, confirmPassword: fixturePassword });
    await form.closest("dialog")!.emit("cancel"); expect(form.isConnected).toBe(false); expect(secretValues(form)).toEqual(["", "", ""]);
    await form.emit("submit"); expect(f.calls.some(r => r.path === "change-password")).toBe(false);
  });
});

describe("UI-01 identity and session ownership", () => {
  test("different-account renewal never labels or operates A state as B; rejected B token is revoked", async () => {
    const f = appFixture(); await signIn(); await button(dom.root, "Alpha").click(); await source().type("Unsaved A draft");
    await renew("synthetic-b");
    expect(dom.root.querySelector(".identity")!.textContent).toBe("User A"); expect(source().value).toBe("Unsaved A draft");
    expect(dom.root.querySelector(".vault-select")!.textContent).toBe("A private vault");
    expect(dom.body.textContent).toContain("different account");
    const releases = f.calls.filter(r => r.path === "logout"); expect(releases).toHaveLength(1);
    expectSessionRelease(releases[0], "session-b-fixture");
    expect(f.calls.filter(r => r.path !== "login" && r.path !== "logout").every(r => r.session === "session-a-fixture")).toBe(true);
  });
  test("same-user renewal preserves draft and refreshes a downgraded role", async () => {
    const f = appFixture(); await signIn(); await button(dom.root, "Alpha").click(); await source().type("Draft survives renewal");
    f.setRole("reader"); await renew();
    expect(source().value).toBe("Draft survives renewal"); expect(source().readOnly).toBe(true);
    expect(button(dom.root, "Save").hidden).toBe(true); expect(button(dom.root, "New note").disabled).toBe(true);
    expect(dom.root.textContent).toContain("Unsaved changes"); expect(f.calls.filter(r => r.path === "vaults").length).toBe(2);
  });
  test("renewal exposes only login, rejects a mismatched identity and never displays a legacy personal code", async () => {
    const f = appFixture(); await signIn(); await button(dom.root, "Alpha").click();
    f.overrides.set("POST login", () => ({ ...session("synthetic-b"), accessCode: "fixture-legacy-code" }));
    await button(dom.root, "My access").click(); expect(dom.body.textContent).toContain("Username: synthetic-a");
    await button(dom.body, "Sign in again").click();
    const form = authForm("login"); expect(control(form, "username").value).toBe("synthetic-a");
    expect(form.querySelector('input[name="code"]')).toBeNull(); expect(dom.body.textContent).not.toContain("Create account");
    await signIn("synthetic-b", form.closest("dialog")!);
    expect(dom.root.querySelector(".identity")!.textContent).toBe("User A"); expect(source().value).toBe(alpha().content);
    expect(dom.body.querySelectorAll("input.secret")).toEqual([]); expect(dom.document.downloads).toEqual([]); expect(secretValues(form)).toEqual([""]);
    expectSessionRelease(f.calls.filter(r => r.path === "logout").at(-1)!, "session-b-fixture");
    expect(f.calls.filter(r => r.path === "login").at(-1)!.session).toBeUndefined();
  });
  test("old pending GET cannot commit across same-user renewal, even if fetch ignores abort", async () => {
    const f = appFixture(); await signIn(); await button(dom.root, "Alpha").click();
    const reply = deferred<any>(); f.overrides.set("GET vaults/vault-a/notes/beta", () => reply.promise);
    const opening = button(dom.root, "Beta").click(); await flush(); await renew();
    expect(f.calls.find(r => r.path.endsWith("/beta"))!.signal.aborted).toBe(true);
    reply.resolve({ note: beta() }); await opening;
    expect(source().value).toBe(alpha().content); expect(source().disabled).toBe(false);
  });
});

describe("UI-02 async navigation, creation and draft ownership", () => {
  test("pending note GET locks editing and navigation until its owning result commits", async () => {
    const f = appFixture(); await signIn(); await button(dom.root, "Alpha").click(); const reply = deferred<any>();
    f.overrides.set("GET vaults/vault-a/notes/beta", () => reply.promise);
    const opening = button(dom.root, "Beta").click(); await flush();
    expect(source().disabled).toBe(true); expect(await source().type("must not be accepted")).toBe(false);
    await button(dom.root, "◎").click(); expect(dom.root.querySelector(".graph-view")).toBeNull();
    reply.resolve({ note: beta() }); await opening;
    expect(source().value).toBe(beta().content); expect(source().disabled).toBe(false);
  });
  test("dirty state survives a failed navigation even after explicit discard permission", async () => {
    const f = appFixture(); await signIn(); await button(dom.root, "Alpha").click(); await source().type("Uncommitted Alpha");
    f.overrides.set("GET vaults/vault-a/notes/beta", () => Response.json({ error: "not_found" }, { status: 404 }));
    const opening = button(dom.root, "Beta").click(); await flush(); await button(dom.body, "Discard").click(); await opening;
    expect(source().value).toBe("Uncommitted Alpha"); expect(dom.root.textContent).toContain("Unsaved changes");
    expect(button(dom.root, "Save").disabled).toBe(false);
    expect((await dom.window.emit("beforeunload")).defaultPrevented).toBe(true);
  });
  test("create keeps modal and editor lock through the post-create index wait", async () => {
    const f = appFixture(); await signIn(); await button(dom.root, "Beta").click(); await button(dom.root, "New note").click();
    const form = dom.body.querySelector("form")!, created = note("new", "New.md"), index = deferred<any>(); form.querySelector("input")!.value = "New.md";
    f.overrides.set("POST vaults/vault-a/notes", () => ({ note: created })); f.overrides.set("GET vaults/vault-a/index", () => index.promise);
    const creating = form.emit("submit"); await flush();
    expect(form.isConnected).toBe(true); expect(source().disabled).toBe(true); expect(await source().type("lost draft")).toBe(false);
    const modal = form.closest("dialog")!; await button(modal, "×").click(); expect(modal.open).toBe(true);
    index.resolve({ notes: [...f.notes, created] }); await creating;
    expect(dom.body.querySelector("dialog")).toBeNull(); expect(source().value).toBe(""); expect(source().disabled).toBe(false);
  });
  test("a successful create still opens exactly once if its index refresh fails", async () => {
    const f = appFixture(); await signIn(); await button(dom.root, "Beta").click(); await button(dom.root, "New note").click();
    f.overrides.set("POST vaults/vault-a/notes", () => ({ note: note("new", "New.md") }));
    f.overrides.set("GET vaults/vault-a/index", () => { throw new Error("fixture offline") });
    const form = dom.body.querySelector("form")!; form.querySelector("input")!.value = "New.md"; await form.emit("submit");
    expect(source().value).toBe(""); expect(dom.body.querySelector("dialog")).toBeNull();
    expect(f.calls.filter(r => r.method === "POST" && r.path.endsWith("/notes")).length).toBe(1);
  });
  test("dismissed create form cannot dispatch a stale submission", async () => {
    const f = appFixture(); await signIn(); await button(dom.root, "New note").click(); const form = dom.body.querySelector("form")!;
    await button(form.closest("dialog")!, "×").click(); await form.emit("submit");
    expect(f.calls.some(r => r.method === "POST" && r.path.endsWith("/notes"))).toBe(false);
  });
});

describe("UI-03 mutation ownership, conflicts and history", () => {
  test("restore is busy; even forced new editor ownership rejects its late result", async () => {
    const reply = deferred<any>(); let changed = 0;
    const ed = editorFixture(async () => reply.promise, async () => { changed++ }); const trash = note("trash", "Trash.md", "old trash", 1);
    ed.show(trash, "editor"); const restoring = button(dom.root, "Restore note").click(); await flush();
    expect(ed.busy).toBe(true); expect(await ed.canLeave()).toBe(false);
    ed.show(beta(), "editor"); await source().type("Another draft"); reply.resolve({ note: { ...trash, deletedAt: null } }); await restoring;
    expect(ed.note!.id).toBe("beta"); expect(source().value).toBe("Another draft"); expect(ed.dirty).toBe(true); expect(changed).toBe(0);
  });
  test("delete confirmation cannot close during mutation; late delete cannot replace a forced different editor", async () => {
    const reply = deferred<any>(); const ed = editorFixture(async () => reply.promise);
    ed.show(alpha(), "editor"); await button(dom.root, "Trash").click(); const modal = dom.body.querySelector("dialog")!;
    const deleting = button(modal, "Confirm").click(); await flush();
    await button(modal, "×").click(); await modal.emit("cancel"); expect(modal.open).toBe(true); expect(ed.busy).toBe(true); expect(await ed.canLeave()).toBe(false);
    ed.show(beta(), "editor"); await source().type("Unrelated Beta draft"); reply.resolve({ note: { ...alpha(), deletedAt: 1, revision: 2 } }); await deleting;
    expect(source().value).toBe("Unrelated Beta draft"); expect(ed.dirty).toBe(true);
  });
  test("save holds the lock through refresh and uses the latest role without restoring old permissions", async () => {
    const refresh = deferred<void>(), calls: any[] = [];
    let ed: InstanceType<typeof Editor>;
    ed = editorFixture(async (...args) => { calls.push(args); return { note: { ...alpha(), content: "Saved draft", revision: 2 } } }, async () => { ed.setRole("reader"); await refresh.promise });
    ed.show(alpha(), "editor"); await source().type("Saved draft"); const saving = ed.save(); await flush();
    expect(ed.busy).toBe(true); expect(source().disabled).toBe(true); expect(await ed.canLeave()).toBe(false);
    expect(calls[0]).toEqual(["vaults/vault-a/notes/alpha", { path: "Alpha.md", content: "Saved draft", revision: 1 }, "PUT"]);
    refresh.resolve(); expect(await saving).toBe(true); expect(source().readOnly).toBe(true); expect(button(dom.root, "Save").hidden).toBe(true);
  });
  test("CAS conflict preserves draft and does not grant leave or retry automatically", async () => {
    let calls = 0; const ed = editorFixture(async () => { calls++; throw new Error("conflict") });
    ed.show(alpha(), "editor"); await source().type("Conflict draft"); expect(await ed.save()).toBe(false);
    expect(ed.dirty).toBe(true); expect(source().value).toBe("Conflict draft"); expect(ed.busy).toBe(false); expect(calls).toBe(1);
  });
  test("an acknowledged save remains acknowledged if the separate index refresh fails", async () => {
    let calls = 0; const ed = editorFixture(async () => { calls++; return { note: { ...alpha(), content: "Acknowledged draft", revision: 2 } } }, async () => { throw new Error("fixture refresh offline") });
    ed.show(alpha(), "editor"); await source().type("Acknowledged draft"); expect(await ed.save()).toBe(true);
    expect(ed.dirty).toBe(false); expect(ed.note!.revision).toBe(2); expect(source().value).toBe("Acknowledged draft"); expect(calls).toBe(1);
  });
  test("mutation finally cannot unlock a newer editor operation", async () => {
    const reply = deferred<any>(); const ed = editorFixture(async () => reply.promise); ed.show(alpha(), "editor"); await source().type("old save");
    const saving = ed.save(); ed.show(beta(), "editor"); const newer = ed.begin()!;
    reply.resolve({ note: { ...alpha(), content: "old save", revision: 2 } }); expect(await saving).toBe(false);
    expect(ed.busy).toBe(true); expect(newer.valid()).toBe(true); newer.release(); expect(ed.busy).toBe(false);
  });
  test("history response cannot open a dialog over another selected note", async () => {
    const reply = deferred<any>(); const ed = editorFixture(async () => reply.promise); ed.show(alpha(), "editor");
    const history = button(dom.root, "History").click(); await flush(); ed.show(beta(), "editor"); reply.resolve({ revisions: [] }); await history;
    expect(dom.body.querySelector("dialog")).toBeNull(); expect(ed.note!.id).toBe("beta");
  });
  test("using a historical version requires a draft decision, and Stay preserves text", async () => {
    const ed = editorFixture(async path => path.endsWith("/history") ? { revisions: [{ id: "old", revision: 1, actor: "fixture", createdAt: 1 }] } : { revision: { path: "Alpha.md", content: "historical text" } });
    ed.show(alpha(), "editor"); await source().type("Unsaved current text"); await button(dom.root, "History").click();
    const history = dom.body.querySelector("dialog")!; await history.querySelector(".history-row")!.click();
    const using = button(history, "Use this revision as draft").click(); await flush(); await button(dom.body, "Stay").click(); await using;
    expect(source().value).toBe("Unsaved current text"); expect(ed.dirty).toBe(true);
  });
});

test("UI-04 Shift+Tab is a documented exit; ordinary Tab still indents", async () => {
  const ed = editorFixture(async () => ({})); ed.show(alpha(), "editor"); const before = source().value;
  const backward = await source().emit("keydown", { key: "Tab", shiftKey: true }); expect(backward.defaultPrevented).toBe(false); expect(source().value).toBe(before);
  const forward = await source().emit("keydown", { key: "Tab", shiftKey: false }); expect(forward.defaultPrevented).toBe(true); expect(source().value).toBe("  " + before);
  expect(source().getAttribute("aria-description")).toContain("Shift+Tab");
});

describe("UI-05 indexed paths and saved connections", () => {
  test("2000-note repeated links, backlinks and id lookup build once with linear path reads", () => {
    let reads = 0;
    const notes: Note[] = Array.from({ length: 2000 }, (_, i) => ({ id: "n" + i, get path() { reads++; return "Note" + i + ".md" }, content: "[[Note0]] [[missing]] ".repeat(8), revision: 1, updatedAt: 1, deletedAt: null }));
    const edges = edgesOf(notes), afterBuild = reads;
    expect(edges.length).toBe(1999); expect(backlinksOf(notes, "n0").length).toBe(1999); expect(afterBuild).toBeLessThanOrEqual(2000 * 5);
    for (let i = 0; i < 2000; i++) { expect(noteById(notes, "n" + i)?.id).toBe("n" + i); expect(resolveLink("Note0", "Root.md", notes)?.id).toBe("n0") }
    expect(edgesOf(notes)).toBe(edges); expect(reads).toBe(afterBuild);
  });
  test("exact, folder-relative, ambiguity, deleted, anchors and encoded path semantics remain intact", () => {
    const notes = [note("root", "Root.md"), note("a", "Work/Idea.md"), note("b", "Private/Idea.md"), note("gone", "Old.md", "", 1), note("unicode", "cafe\u0301.md")];
    expect(resolveLink("Idea", "Root.md", notes)).toBeNull(); expect(resolveLink("Idea", "Work/Root.md", notes)?.id).toBe("a");
    expect(resolveLink("Work%2FIdea.md#Top|Alias", "Root.md", notes)?.id).toBe("a"); expect(resolveLink("café", "Root.md", notes)?.id).toBe("unicode");
    expect(resolveLink("Old", "Root.md", notes)).toBeNull(); expect(resolveLink("#Heading", "Root.md", notes)?.id).toBe("root");
    expect(resolveLink("./Idea", "Work/Root.md", notes)).toBeNull();
  });
  test("a replaced saved snapshot invalidates path, edge and backlink caches", () => {
    const notes = [note("a", "Alpha.md", "[[Beta]]"), beta()]; expect(backlinksOf(notes, "beta").map(n => n.id)).toEqual(["a"]);
    const renamed = [notes[0], { ...notes[1], path: "Renamed.md" }]; expect(resolveLink("Beta", "Alpha.md", renamed)).toBeNull(); expect(backlinksOf(renamed, "beta")).toEqual([]); expect(edgesOf(renamed)).toEqual([]);
    expect(backlinksOf(notes, "beta").map(n => n.id)).toEqual(["a"]);
  });
});

describe("UI-06 local sign-out and late responses", () => {
  test("an in-flight renewal cannot cancel sign-out or replace the session being signed out", async () => {
    const f = appFixture(); await signIn(); await button(dom.root, "Alpha").click(); await button(dom.root, "My access").click();
    const account = dom.body.querySelector("dialog")!, login = deferred<any>(), logout = deferred<any>();
    f.overrides.set("POST login", () => login.promise);
    f.overrides.set("POST logout", r => r.session === "session-a-fixture" ? logout.promise : { ok: true });
    await button(account, "Sign in again").click(); const form = authForm("login"); fill(form, { password: fixturePassword });
    const renewing = form.emit("submit"); await flush();
    const signingOut = button(account, "Sign out").click(); await flush();
    login.resolve({ ...session(), token: "renewed-session-fixture" }); await renewing;
    expect(secretValues(form)).toEqual([""]); expect(f.calls.filter(r => r.path === "logout").map(r => r.session)).toEqual(["session-a-fixture", "renewed-session-fixture"]);
    expectSessionRelease(f.calls.filter(r => r.path === "logout")[1], "renewed-session-fixture");
    expect(f.calls.filter(r => r.path === "vaults")).toHaveLength(1);
    logout.resolve({ ok: true }); await signingOut;
    expect(dom.body.querySelector("dialog")).toBeNull(); expect(authForm("login")).not.toBeNull(); expect(source()).toBeNull();
  });

  for (const failure of ["offline", "expired"]) test("logout clears local private state in finally: " + failure, async () => {
    const f = appFixture(); await signIn(); await button(dom.root, "Alpha").click();
    const previousSource = source(), previousSelect = dom.root.querySelector(".vault-select")!, previousTree = dom.root.querySelector(".note-tree")!, previousIdentity = dom.root.querySelector(".identity")!;
    f.overrides.set("POST logout", () => { if (failure === "offline") throw new Error("fixture offline"); return Response.json({ error: "unauthorized" }, { status: 401 }) });
    await button(dom.root, "My access").click(); await button(dom.body, "Sign out").click();
    expect(dom.root.querySelector("textarea")).toBeNull(); expect(dom.root.querySelector(".identity")).toBeNull(); expect(dom.root.querySelector("form")).not.toBeNull();
    expect(dom.body.querySelectorAll("dialog").length).toBe(0); expect(dom.body.textContent).not.toContain("Synthetic private Alpha");
    expect(previousSource.value).toBe(""); expect(previousSelect.children.length).toBe(0); expect(previousTree.children.length).toBe(0); expect(previousIdentity.textContent).toBe("");
    expect(dom.document.getElementById("notice")!.textContent).toContain("Signed out on this page");
    await signIn("synthetic-b"); expect(dom.root.querySelector(".identity")!.textContent).toBe("User B");
    expect(f.calls.filter(r => r.path === "login").at(-1)!.session).toBeUndefined();
  });
  test("export response cannot download after close/logout even if abort is ignored", async () => {
    const f = appFixture(); await signIn(); const reply = deferred<any>(); f.overrides.set("GET vaults/vault-a/export", () => reply.promise);
    await button(dom.root, "Export ↓").click(); const modal = dom.body.querySelector("dialog")!; const exporting = button(modal, "Markdown (.zip)").click(); await flush();
    await button(modal, "×").click(); await button(dom.root, "My access").click(); await button(dom.body, "Sign out").click();
    reply.resolve({ notes: [alpha()] }); await exporting; expect(dom.document.downloads).toEqual([]); expect(dom.root.querySelector(".login-wrap")).not.toBeNull();
  });
  test("late vault refresh from the previous session cannot repopulate a new account's empty workspace", async () => {
    const f = appFixture(); await signIn(); await button(dom.root, "Alpha").click(); const reply = deferred<any>();
    f.overrides.set("GET vaults", () => reply.promise); const refreshing = button(dom.root, "↻").click(); await flush();
    await button(dom.root, "My access").click(); await button(dom.body, "Sign out").click();
    f.overrides.set("GET vaults", () => ({ vaults: [] })); await signIn("synthetic-b");
    reply.resolve({ vaults: [{ id: "vault-a", name: "A private vault", role: "editor", noteCount: 2, updatedAt: 1 }] }); await refreshing;
    expect(dom.root.querySelector(".identity")!.textContent).toBe("User B"); expect(dom.root.querySelector(".vault-select")!.children.length).toBe(0);
    expect(dom.root.querySelector("textarea")).toBeNull(); expect(dom.root.textContent).not.toContain("A private vault");
  });
});

describe("UI-07 invitation pages", () => {
  test("owner sees setup, reset, active and revoked accounts and generates purpose-specific invitations", async () => {
    const users = [
      { id: "legacy", label: "Legacy member", username: null, needsSetup: true, disabled: false },
      { id: "active", label: "Active member", username: "active-member", needsSetup: false, disabled: false },
      { id: "reset", label: "Reset member", username: "reset-member", needsSetup: true, disabled: false },
      { id: "revoked", label: "Revoked member", username: "revoked-member", needsSetup: true, disabled: true },
    ];
    const invites: any[] = [], created: any[] = [];
    const api = async (path: string, body?: any, method?: string) => {
      if (path === "admin/invites" && method === "POST") {
        created.push(body);
        const invite = { ...body, id: "invite-" + created.length, purpose: body.userId === "legacy" ? "signup" : "reset", expiresAt: 30000000 };
        invites.push(invite); return { ...invite, code: fixtureCode };
      }
      return path === "admin/client-url" ? { url: null } : { vaults: [{ id: "v", name: "Fixture vault" }], users, memberships: [], invites };
    };
    administer(api, async () => {}); await flush(); await button(dom.body, "Members").click();
    const members = dom.body.querySelectorAll(".member-card");
    expect(members.map(card => card.querySelector(".pill")!.textContent)).toEqual(["Account setup required", "Active", "Password reset required", "Revoked"]);
    expect(members.map(card => card.querySelector(".admin-row p")!.textContent)).toEqual(["Username: —", "Username: active-member", "Username: reset-member", "Username: revoked-member"]);
    await button(dom.body, "Invitations").click(); const options = dom.body.querySelectorAll(".invite-form select")[0].children;
    expect(options.map(o => o.textContent)).toEqual(["Account creation · New member", "Account creation · Legacy member", "Password reset · Active member (active-member)", "Password reset · Reset member (reset-member)"]);
    for (const [id, purpose] of [["legacy", "Account creation"], ["active", "Password reset"]]) {
      const form = dom.body.querySelector(".invite-form")!, recipient = form.querySelector("select")!;
      recipient.value = id; await recipient.emit("change"); await form.emit("submit");
      const invitation = dom.body.querySelectorAll("dialog").at(-1)!;
      expect(invitation.querySelector("h2")!.textContent).toBe(purpose); expect(invitation.querySelector("input.secret")!.value).toBe(fixtureCode);
      await button(invitation, "Done").click(); expect(dom.body.querySelectorAll("input.secret")).toEqual([]);
    }
    expect(created).toEqual([{ userId: "legacy", label: "Legacy member", role: "reader", vaultId: "v" }, { userId: "active", label: "Active member", role: "reader", vaultId: "v" }]);
    expect(dom.body.querySelectorAll(".invite-list p").map(row => row.textContent.split(" · ")[0])).toEqual(["Account creation", "Password reset"]);
  });

  test("every one of 500 mixed-status invitations is reachable, including the last page", async () => {
    const invites = Array.from({ length: 500 }, (_, i) => ({ id: "i" + i, userId: "u" + i, label: "Invitation " + i, vaultId: "v", role: "reader", purpose: i % 2 ? "reset" : "signup", expiresAt: 30000000, usedAt: i % 3 === 0 ? 1 : null, revoked: i % 3 === 1 }));
    const api = async (path: string) => path === "admin/client-url" ? { url: null } : { vaults: [{ id: "v", name: "Fixture vault" }], users: [], memberships: [], invites };
    administer(api, async () => {}); await flush(); await button(dom.body, "Invitations").click();
    const seen: string[] = [];
    for (let page = 0; page < 9; page++) { seen.push(...dom.body.querySelectorAll(".invite-list strong").map(n => n.textContent)); const next = button(dom.body, "Next"); if (page < 8) { expect(next.disabled).toBe(false); await next.click() } else expect(next.disabled).toBe(true) }
    expect(seen).toEqual(invites.map(i => i.label)); expect(button(dom.body, "Previous").disabled).toBe(false);
  });
  test("the 61st invitation can be revoked and the last page clamps after deletion", async () => {
    let invites = Array.from({ length: 61 }, (_, i) => ({ id: "i" + i, userId: "u" + i, label: "Invitation " + i, vaultId: "v", role: "reader", purpose: "signup", expiresAt: 30000000, usedAt: null, revoked: false })); const removed: string[] = [];
    const api = async (path: string, _body?: unknown, method?: string) => {
      if (method === "DELETE") { removed.push(path); invites = invites.filter(i => "admin/invites/" + i.id !== path); return { ok: true } }
      return path === "admin/client-url" ? { url: null } : { vaults: [{ id: "v", name: "Fixture vault" }], users: [], memberships: [], invites };
    };
    administer(api, async () => {}); await flush(); await button(dom.body, "Invitations").click(); await button(dom.body, "Next").click();
    const list = dom.body.querySelector(".invite-list")!; expect(list.textContent).toContain("Invitation 60"); await button(list, "Cancel").click();
    expect(removed).toEqual(["admin/invites/i60"]); expect(dom.body.querySelectorAll(".invite-list strong").length).toBe(60); expect(button(dom.body, "Next").disabled).toBe(true);
  });
});
