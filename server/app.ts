import { type Api, type Note, type NoteMeta, type Vault, noteById, resolveLink, tagsOf, titleOf, zipMarkdown } from "./model";
import { btn, clearPasswords, dialog, dismissDialogs, download, el, errorText, field, input, notice, setDialogBusy, superseded, tx } from "./ui";
import { Editor } from "./editor";
import { administer } from "./admin";
import { graphView } from "./graph";
import { changePasswordForm, loginView, type Identity } from "./login";

// Canonical /client/ URL also works under the /hooks/user/plugin/ proxy.
export function startApp(root: HTMLElement, client = /\/client\/?$/.test(location.pathname)): () => void {
const prefix = client ? "../client-api/" : "api/";
let token = "", user: Identity | null = null, expiresAt = 0;
let authEpoch = 0, disposed = false, signingOut = false;
const pending = new Set<AbortController>();
const alive = (auth: number) => !disposed && auth === authEpoch;
function releaseSession(credential: string): void {
  // Cleanup is independent of the active epoch, and can never replace the active session.
  if (!credential || credential === token) return;
  void fetch(prefix + "logout", { method: "POST", headers: { "x-linked-notes-session": credential, "content-type": "application/json" }, body: JSON.stringify({}), cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(10000) }).catch(() => {});
}
async function request(path: string, body?: unknown, method = body === undefined ? "GET" : "POST", credential = token): Promise<any> {
  const auth = authEpoch; if (!alive(auth)) throw new Error("superseded");
  const createsSession = path === "login" || path === "register" || path === "reset-password";
  const controller = new AbortController(); pending.add(controller);
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (credential && !createsSession) headers["x-linked-notes-session"] = credential;
  try {
    const response = await fetch(prefix + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }), cache: "no-store", credentials: "omit", ...(createsSession || path === "change-password" ? { redirect: "error" } : {}), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]) });
    const data = await response.json().catch(() => ({ error: "invalid_response" }));
    if (!alive(auth)) {
      if (createsSession && response.ok && typeof data?.token === "string") releaseSession(data.token);
      throw new Error("superseded");
    }
    if (!response.ok) throw new Error(data?.error || (response.status === 401 ? "unauthorized" : response.status === 429 ? "rate_limited" : "request_failed"));
    return data;
  } catch (e) { if (!alive(auth)) throw new Error("superseded"); throw e }
  finally { pending.delete(controller) }
}
const api: Api = (path, body, method) => request(path, body, method);
let vaults: Vault[] = [], current: Vault | null = null, notes: NoteMeta[] = [], index: Note[] = [];
let filter: "notes" | "tags" | "trash" = "notes", query = "", view = "editor", epoch = 0, noteEpoch = 0;
let tree = el("div"), main = el("main"), editor: Editor, vaultSelect = el("select"), info = el("span");
let syncing = false, refreshEpoch = 0;
function invalidateAuth(): void { authEpoch++; epoch++; noteEpoch++; refreshEpoch++; syncing = false; for (const c of pending) c.abort(); pending.clear(); editor?.cancelPending() }
function clearWorkspace(): void {
  editor?.empty(); tree.replaceChildren(); vaultSelect.replaceChildren(); info.textContent = "";
  current = null; vaults = []; notes = []; index = []; query = ""; filter = "notes"; view = "editor";
}
function report(e: unknown): void { if (!superseded(e) && !disposed) notice(errorText(e), true) }
function hideMenu(): void { root.querySelector(".shell")?.classList.remove("mobile-menu"); root.querySelector(".mobile-only")?.setAttribute("aria-expanded", "false") }
async function navigate(work: (valid: () => boolean) => Promise<void> | void): Promise<void> {
  const auth = authEpoch, ed = editor, id = current?.id;
  if (!await ed.canLeave() || !alive(auth) || ed !== editor || id !== current?.id) return;
  const op = ed.begin(); if (!op) return;
  const navigation = ++noteEpoch, valid = () => alive(auth) && ed === editor && id === current?.id && navigation === noteEpoch && op.valid();
  try { await work(valid) } catch (e) { if (alive(auth)) report(e) } finally { op.release() }
}

function launch(): void {
  if (client && !token) { root.replaceChildren(loginView(api, signedIn, { release: releaseSession })); return }
  const shell = el("div", "shell"), header = el("header", "topbar"), brand = el("div", "brand");
  const menu = btn("☰", () => { const open = shell.classList.toggle("mobile-menu"); menu.setAttribute("aria-expanded", String(open)) }, "icon-button mobile-only");
  menu.setAttribute("aria-label", tx("Afficher les notes", "Show notes")); menu.setAttribute("aria-expanded", "false");
  brand.append(menu, el("span", "brand-logo", "⌘"), el("strong", "", "Linked Notes"));
  vaultSelect = el("select", "vault-select"); vaultSelect.setAttribute("aria-label", tx("Coffre actif", "Current vault"));
  vaultSelect.onchange = async () => { const next = vaultSelect.value; await navigate(valid => { if (valid()) return activateVault(next) }); vaultSelect.value = current?.id || "" };
  const topActions = el("div", "top-actions"); info = el("span", "identity", client ? user?.label || "" : tx("Propriétaire", "Owner"));
  topActions.append(info, btn("↻", () => refresh(), "icon-button")); topActions.lastElementChild!.setAttribute("aria-label", tx("Actualiser", "Refresh"));
  topActions.append(client ? btn(tx("Mon accès", "My access"), account) : btn(tx("Coffres et accès", "Vaults & access"), () => administer(api, refresh), "owner-access"));
  header.append(brand, vaultSelect, topActions);
  const workspace = el("div", "workspace"), sidebar = el("aside", "sidebar"); sidebar.setAttribute("aria-label", tx("Explorateur de notes", "Note explorer"));
  const search = input(query, tx("Rechercher dans le coffre…", "Search this vault…")); search.type = "search"; search.id = "note-search";
  search.setAttribute("aria-label", tx("Rechercher dans les titres et textes", "Search titles and content"));
  let searchTimer: ReturnType<typeof setTimeout>;
  search.oninput = () => { query = search.value; clearTimeout(searchTimer); searchTimer = setTimeout(renderTree, 120) };
  const tools = el("div", "sidebar-tools"); tools.append(btn(tx("＋ Nouvelle note", "＋ New note"), newNote, "primary"), btn("◎", showGraph, "icon-button")); tools.lastElementChild!.setAttribute("aria-label", tx("Graphe des liens", "Link graph"));
  const tabs = el("nav", "sidebar-tabs"); tabs.setAttribute("aria-label", tx("Filtrer les notes", "Filter notes"));
  for (const [id, label] of [["notes", tx("Notes", "Notes")], ["tags", tx("Tags", "Tags")], ["trash", tx("Corbeille", "Trash")]]) {
    const b = btn(label, () => { filter = id as typeof filter; for (const x of tabs.children) x.setAttribute("aria-pressed", String(x === b)); renderTree() });
    b.setAttribute("aria-pressed", String(filter === id)); tabs.append(b);
  }
  tree = el("div", "note-tree"); tree.setAttribute("aria-live", "polite");
  const bottom = el("div", "sidebar-bottom"); bottom.append(btn(tx("Importer", "Import"), importNotes), btn(tx("Exporter ↓", "Export ↓"), exportNotes));
  sidebar.append(tools, search, tabs, tree, bottom);
  main = el("main", "main-content"); main.id = "main"; main.tabIndex = -1;
  workspace.append(sidebar, main); shell.append(header, workspace); root.replaceChildren(shell);
  editor = new Editor(main, { api, index: () => index, follow, changed: afterChange });
  void refresh().catch(report);
}
function signedIn(next: string, identity: Identity, until: number): void {
  invalidateAuth(); clearWorkspace(); dismissDialogs();
  token = next; user = identity; expiresAt = until; launch();
}
function renderTree(): void {
  tree.replaceChildren();
  const create = root.querySelector<HTMLButtonElement>(".sidebar-tools .primary"); if (create) create.disabled = !current || current.role === "reader";
  if (!current) { tree.append(el("p", "empty", client ? tx("Aucun coffre attribué. Contacte ton administrateur.", "No vault assigned. Contact your administrator.") : tx("Crée ton premier coffre dans « Coffres et accès ».", "Create your first vault under “Vaults & access”."))); return }
  const needle = query.toLocaleLowerCase().trim();
  const wanted = notes.filter(n => (filter === "trash" ? !!n.deletedAt : !n.deletedAt) && (!needle || n.path.toLocaleLowerCase().includes(needle) || (noteById(index, n.id)?.content || "").toLocaleLowerCase().includes(needle)));
  const count = el("p", "tree-count", `${wanted.length} ${tx("notes", "notes")} · ${current.role === "reader" ? tx("lecture seule", "read only") : tx("édition", "editing")}`); tree.append(count);
  const add = (note: NoteMeta, host: HTMLElement) => {
    const b = btn("", () => openNote(note.id), "note-item" + (editor.note?.id === note.id ? " active" : ""));
    b.append(el("span", "note-glyph", note.deletedAt ? "↶" : "▤"), el("span", "note-label", titleOf(note.path)));
    b.title = note.path; b.setAttribute("aria-current", String(editor.note?.id === note.id)); host.append(b);
  };
  if (filter === "tags") {
    const tags = new Map<string, NoteMeta[]>();
    for (const note of wanted) for (const tag of tagsOf(noteById(index, note.id)?.content || "")) { const group = tags.get(tag) || []; group.push(note); tags.set(tag, group) }
    for (const [tag, tagged] of [...tags].sort((a, b) => a[0].localeCompare(b[0]))) { const group = el("details", "folder"); group.open = true; group.append(el("summary", "", `#${tag} · ${tagged.length}`)); tagged.forEach(n => add(n, group)); tree.append(group) }
    if (!tags.size) tree.append(el("p", "empty", tx("Ajoute #un-tag dans tes notes.", "Add #a-tag to your notes.")));
  } else {
    const folders = new Map<string, HTMLElement>();
    for (const note of wanted.sort((a, b) => a.path.localeCompare(b.path))) {
      const parts = note.path.split("/"); parts.pop(); let key = ""; let parent: HTMLElement = tree;
      for (const part of parts) {
        key += part + "/";
        if (!folders.has(key)) { const folder = el("details", "folder"); folder.open = true; folder.append(el("summary", "", part)); parent.append(folder); folders.set(key, folder) }
        parent = folders.get(key)!;
      }
      add(note, parent);
    }
    if (!wanted.length) tree.append(el("p", "empty", needle ? tx("Aucun résultat.", "No results.") : filter === "trash" ? tx("La corbeille est vide.", "Trash is empty.") : tx("Un coffre tout neuf. Écris ta première note.", "A fresh vault. Write your first note.")));
  }
}
async function refresh(): Promise<void> {
  if (syncing || editor.busy) return; syncing = true;
  const auth = authEpoch, request = ++refreshEpoch, selected = current?.id;
  try {
    const data = await api("vaults"); if (!alive(auth) || request !== refreshEpoch || selected !== current?.id) return; vaults = data.vaults;
    const previous = current?.id; current = vaults.find(v => v.id === previous) || null;
    vaultSelect.replaceChildren(...vaults.map(v => { const o = el("option", "", v.name); o.value = v.id; return o }));
    if (!current && vaults.length && !editor.dirty && !editor.busy) { await activateVault(vaults[0].id); return }
    if (current) { vaultSelect.value = current.id; await loadIndex() }
    else { notes = []; index = []; editor.setRole("reader"); if (!editor.dirty && !editor.busy) editor.empty(); renderTree() }
  } finally { if (alive(auth) && request === refreshEpoch) syncing = false }
}
async function activateVault(id: string): Promise<void> {
  current = vaults.find(v => v.id === id) || null; epoch++; noteEpoch++; notes = []; index = []; view = "editor"; editor.empty();
  if (current) { vaultSelect.value = current.id; await loadIndex() } else renderTree();
}
async function loadIndex(): Promise<void> {
  if (!current) return; const request = ++epoch, id = current.id, auth = authEpoch;
  const [metadata, contents] = await Promise.all([api(`vaults/${id}/notes`), api(`vaults/${id}/index`)]);
  if (!alive(auth) || request !== epoch || id !== current?.id) return;
  notes = metadata.notes; index = contents.notes.map((n: Note) => ({ ...n, vaultId: id, deletedAt: null }));
  current.role = metadata.role || current.role;
  if (editor.note?.vaultId === id) editor.setRole(current.role || "reader"); renderTree();
  if (view === "graph") main.replaceChildren(graphView(index, id => void openNote(id)));
}
async function openNote(id: string): Promise<void> {
  if (!current) return; const vaultId = current.id;
  await navigate(async valid => {
    const { note } = await api(`vaults/${vaultId}/notes/${id}`);
    if (!valid()) return;
    view = "editor"; editor.show({ ...note, vaultId }, current?.role || "reader"); renderTree(); hideMenu();
  });
}
function follow(target: string, from: string): void {
  const note = resolveLink(target, from, notes);
  if (note) void openNote(note.id);
  else notice(tx("Lien absent ou ambigu : ", "Missing or ambiguous link: ") + target + tx(". Crée la note ou utilise son chemin complet.", ". Create the note or use its full path."));
}
async function afterChange(note: Note): Promise<void> {
  if (current?.id === note.vaultId) await loadIndex();
}
async function newNote(): Promise<void> {
  if (!current || current.role === "reader") return;
  const auth = authEpoch, vaultId = current.id, ed = editor;
  if (!await ed.canLeave() || !alive(auth) || current?.id !== vaultId || ed !== editor) return;
  dialog(tx("Nouvelle note", "New note"), (body, close) => {
    const form = el("form"), path = input("", tx("Dossier/Ma note.md", "Folder/My note.md")); path.required = true; path.maxLength = 240;
    const submit = el("button", "primary", tx("Créer la note", "Create note")); submit.type = "submit";
    form.append(field(tx("Nom ou chemin (.md)", "Name or path (.md)"), path), el("p", "muted", tx("Les dossiers se créent à partir du chemin. Les liens existants ne sont pas renommés automatiquement.", "Folders follow the path. Existing links are not automatically renamed.")), submit); body.append(form); path.focus();
    form.onsubmit = async e => {
      e.preventDefault(); if (submit.disabled || !body.isConnected || !alive(auth) || current?.id !== vaultId || current.role === "reader") return;
      const op = ed.begin(); if (!op) return;
      const navigation = ++noteEpoch, valid = () => alive(auth) && body.isConnected && current?.id === vaultId && navigation === noteEpoch && op.valid();
      submit.disabled = true; setDialogBusy(body, true);
      try {
        const name = /\.md$/i.test(path.value.trim()) ? path.value.trim() : path.value.trim() + ".md";
        const { note } = await api(`vaults/${vaultId}/notes`, { path: name, content: "" }, "POST");
        if (!valid()) return;
        try { await loadIndex() } catch (e) { if (valid()) report(e) }
        if (valid()) { editor.show({ ...note, vaultId }, current?.role || "reader"); view = "editor"; renderTree(); hideMenu(); setDialogBusy(body, false); close() }
      } catch (e) { if (alive(auth)) report(e) } finally { op.release(); submit.disabled = false; setDialogBusy(body, false) }
    };
  });
}
async function showGraph(): Promise<void> {
  if (!current) return;
  await navigate(valid => { if (valid()) { view = "graph"; editor.empty(); main.replaceChildren(graphView(index, id => void openNote(id))); hideMenu() } });
}
function account(): void {
  const auth = authEpoch, identity = user; if (!identity || signingOut) return;
  const valid = () => alive(auth) && user?.id === identity.id && !signingOut;
  dialog(tx("Mon accès", "My access"), (body, close) => {
    body.append(el("p", "", identity.label + " · " + tx("Nom d’utilisateur : ", "Username: ") + identity.username), el("p", "muted", tx("Session jusqu’à ", "Session until ") + new Date(expiresAt).toLocaleString()), el("p", "muted", tx("La session reste uniquement dans cette page. Après un rechargement, reconnecte-toi avec ton nom d’utilisateur et ton mot de passe. Les brouillons non enregistrés ne sont pas conservés.", "The session lives only in this page. After a reload, sign in with your username and password. Unsaved drafts are not persisted.")));
    body.append(btn(tx("Me reconnecter", "Sign in again"), () => { if (valid() && body.isConnected) dialog(tx("Renouveler ma session", "Renew my session"), box => {
      box.append(loginView(api, async (next, renewedIdentity, until) => {
        invalidateAuth(); token = next; user = renewedIdentity; expiresAt = until; info.textContent = renewedIdentity.label;
        if (current) current.role = "reader"; editor.setRole("reader"); dismissDialogs();
        const renewed = authEpoch; try { await refresh(); if (alive(renewed)) notice(tx("Session renouvelée. Brouillon conservé.", "Session renewed. Draft preserved.")) } catch (e) { if (alive(renewed)) report(e) }
      }, { renew: identity, valid, release: releaseSession }));
    }) }), btn(tx("Changer mon mot de passe", "Change my password"), () => {
      if (valid() && body.isConnected) dialog(tx("Changer mon mot de passe", "Change my password"), (box, done) => changePasswordForm(box, () => { done(); close() }, api, identity.username, valid));
    }), btn(tx("Me déconnecter", "Sign out"), async () => {
      if (!valid() || !body.isConnected || !await editor.canLeave() || !valid() || !body.isConnected) return;
      const op = editor.begin(); if (!op) return; let failed = false;
      signingOut = true; setDialogBusy(body, true);
      try { await api("logout", {}, "POST") } catch (e) { failed = !superseded(e) }
      finally {
        signingOut = false;
        if (alive(auth)) { invalidateAuth(); clearWorkspace(); token = ""; user = null; expiresAt = 0; dismissDialogs(); launch(); if (failed) notice(tx("Déconnecté de cette page. La déconnexion du serveur n’a pas pu être confirmée.", "Signed out on this page. Server logout could not be confirmed."), true) }
        op.release();
      }
    }, "danger-text"));
  });
}
function importNotes(): void {
  if (!current || current.role === "reader") { notice(tx("Un accès d’édition est nécessaire.", "Editing permission is required.")); return }
  const vaultId = current.id, auth = authEpoch, ed = editor;
  dialog(tx("Importer des notes", "Import notes"), (body, close) => {
    body.append(el("p", "muted", tx("Markdown .md ou export JSON Linked Notes. 100 fichiers / 2 Mio par import. Aucun fichier existant n’est écrasé. Les pièces jointes et .canvas ne sont pas importées.", "Markdown .md or Linked Notes JSON export. 100 files / 2 MiB per import. Existing files are never overwritten. Attachments and .canvas are not imported.")));
    const files = el("input"); files.type = "file"; files.multiple = true; files.accept = ".md,.json";
    const folder = el("input"); folder.type = "file"; folder.multiple = true; folder.setAttribute("webkitdirectory", "");
    body.append(field(tx("Choisir des fichiers", "Choose files"), files), field(tx("Ou un dossier Markdown", "Or a Markdown folder"), folder));
    const submit = btn(tx("Importer sans écraser", "Import without overwriting"), async () => {
      if (submit.disabled || !body.isConnected || !alive(auth) || current?.id !== vaultId || current.role === "reader") return;
      const op = ed.begin(); if (!op) return; submit.disabled = true; setDialogBusy(body, true);
      const valid = () => alive(auth) && body.isConnected && current?.id === vaultId && op.valid();
      try {
      const selected = [...(folder.files?.length ? folder.files : files.files) || []];
      if (!selected.length) { notice(tx("Choisis des fichiers.", "Choose files.")); return }
      const accepted = selected.filter(f => /\.(md|json)$/i.test(f.name));
      if (!accepted.length || accepted.length > 100 || accepted.reduce((n, f) => n + f.size, 0) > 2 * 1024 * 1024) throw new Error(tx("Limite : 100 fichiers et 2 Mio.", "Limit: 100 files and 2 MiB."));
      const imported: { path: string; content: string }[] = [];
      for (const file of accepted) {
        if (/\.json$/i.test(file.name)) {
          const data = JSON.parse(await file.text()); if (data.format !== "linked-notes-v1" || !Array.isArray(data.notes)) throw new Error("invalid_import"); imported.push(...data.notes);
        } else { const relative = file.webkitRelativePath; imported.push({ path: relative ? relative.split("/").slice(1).join("/") : file.name, content: await file.text() }) }
      }
      if (imported.length > 100) throw new Error("too_many_files");
      if (!valid()) return;
      const result = await api(`vaults/${vaultId}/import`, { notes: imported }, "POST");
      if (!valid()) return; await loadIndex(); if (valid()) { notice(`${result.imported} ${tx("notes importées.", "notes imported.")}`); setDialogBusy(body, false); close() }
      } finally { op.release(); submit.disabled = false; setDialogBusy(body, false) }
    }, "primary"); body.append(submit);
  });
}
function exportNotes(): void {
  if (!current) return;
  const vault = current, auth = authEpoch;
  dialog(tx("Exporter le coffre", "Export vault"), (body, close) => {
    body.append(el("p", "muted", tx("Notes enregistrées uniquement, hors corbeille et historique. Les brouillons ne sont pas inclus. Le ZIP contient de vrais fichiers .md et leurs dossiers, compatibles avec Obsidian.", "Saved notes only, excluding trash and history. Unsaved drafts are not included. The ZIP contains real .md files and folders, compatible with Obsidian.")));
    const name = vault.name.replace(/[^\p{L}\p{N}_-]+/gu, "-").slice(0, 80) || "vault";
    for (const [label, format] of [[tx("Markdown (.zip)", "Markdown (.zip)"), "zip"], [tx("Export réimportable (.json)", "Re-importable export (.json)"), "json"]]) body.append(btn(label, async () => {
      const data = await api(`vaults/${vault.id}/export`);
      if (!alive(auth) || !body.isConnected) return;
      download(format === "zip" ? zipMarkdown(data.notes) : new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), `${name}.${format}`); close();
    }, "primary"));
  });
}
const beforeUnload = (e: BeforeUnloadEvent) => { if (editor?.dirty || editor?.busy) { e.preventDefault(); e.returnValue = "" } };
const shortcut = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !document.querySelector("dialog[open]")) { e.preventDefault(); document.getElementById("note-search")?.focus() } };
window.addEventListener("beforeunload", beforeUnload); document.addEventListener("keydown", shortcut);
// Metadata polling only: never replace a dirty editor or repeatedly fetch all text.
const poll = setInterval(async () => {
  if (document.hidden || !current || syncing || editor.busy || (client && !token)) return;
  const id = current.id;
  try {
    const data = await api(`vaults/${id}/notes`); if (current?.id !== id) return;
    if (JSON.stringify(data.notes) !== JSON.stringify(notes)) {
      notice(tx("Le coffre a changé. Actualise la liste; ton brouillon reste intact.", "This vault changed. Refresh the list; your draft stays intact."));
    }
  } catch { /* Explicit actions surface session/network errors; keep any draft. */ }
}, 30000);
launch();
return () => { disposed = true; invalidateAuth(); clearInterval(poll); window.removeEventListener("beforeunload", beforeUnload); document.removeEventListener("keydown", shortcut); clearWorkspace(); dismissDialogs(); clearPasswords(root); token = ""; user = null; expiresAt = 0; root.replaceChildren() };
}
const appRoot = document.getElementById("app"); if (appRoot) startApp(appRoot);
