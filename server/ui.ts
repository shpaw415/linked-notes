export const french = (new URLSearchParams(location.search).get("lang") || navigator.language || "fr").startsWith("fr");
export const tx = (fr: string, en: string): string => french ? fr : en;
document.documentElement.lang = french ? "fr" : "en";
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag); if (cls) node.className = cls; if (text) node.textContent = text; return node;
}
export function btn(text: string, action: () => unknown, cls = ""): HTMLButtonElement {
  const b = el("button", cls, text); b.type = "button";
  b.addEventListener("click", async () => { try { await action() } catch (e) { if (!superseded(e)) notice(errorText(e), true) } });
  return b;
}
export function field(label: string, input: HTMLElement): HTMLLabelElement {
  const l = el("label", "field"); l.append(el("span", "label", label), input); return l;
}
export function input(value = "", placeholder = ""): HTMLInputElement {
  const i = el("input"); i.value = value; i.placeholder = placeholder; return i;
}
export function credentialInput(name: string, autocomplete: "username" | "current-password" | "new-password" | "one-time-code"): HTMLInputElement {
  const i = input(); i.name = name; i.type = autocomplete === "username" ? "text" : "password";
  i.required = true; i.autocomplete = autocomplete; i.spellcheck = false; i.setAttribute("autocapitalize", "none"); return i;
}
export function clearPasswords(host: ParentNode): void {
  for (const input of host.querySelectorAll<HTMLInputElement>('input[type="password"]')) input.value = "";
}
export function select(items: { value: string; label: string }[], value?: string): HTMLSelectElement {
  const s = el("select"); for (const item of items) { const o = el("option", "", item.label); o.value = item.value; s.append(o) }
  if (value) s.value = value; return s;
}
const messages: Record<string, [string, string]> = {
  conflict: ["Cette note a changé ailleurs. Ton brouillon est conservé. Compare l’historique ou télécharge-le avant de recharger.", "This note changed elsewhere. Your draft is preserved. Compare history or download it before reloading."],
  unauthorized: ["Session expirée ou accès révoqué. Reconnecte-toi; ton brouillon reste dans cette page.", "Session expired or access revoked. Sign in again; your draft stays on this page."],
  forbidden: ["Tu n’as plus les droits pour cette action.", "You no longer have permission for this action."],
  quota_exceeded: ["Limite du coffre atteinte. Exporte son contenu avant de le réorganiser.", "Vault capacity reached. Export its content before reorganizing."],
  rate_limited: ["Trop de tentatives. Réessaie plus tard.", "Too many attempts. Try again later."],
  invalid_path: ["Chemin invalide. Utilise dossier/nom.md, sans .. ni caractère de contrôle.", "Invalid path. Use folder/name.md without .. or control characters."],
  not_found: ["Élément introuvable ou accès révoqué.", "Item not found or access revoked."],
};
export function errorText(e: unknown): string {
  const code = e instanceof Error ? e.message : String(e);
  return Object.hasOwn(messages, code) ? tx(...messages[code]) : tx("Action impossible : ", "Action failed: ") + code.slice(0, 180);
}
export const superseded = (e: unknown): boolean => e instanceof Error && e.message === "superseded";
let noticeTimer: ReturnType<typeof setTimeout>;
export function notice(message: string, danger = false): void {
  const box = document.getElementById("notice")!; clearTimeout(noticeTimer);
  box.textContent = message; box.className = danger ? "notice danger" : "notice"; box.hidden = false;
  box.setAttribute("role", danger ? "alert" : "status");
  noticeTimer = setTimeout(() => { box.hidden = true }, danger ? 18000 : 6500);
}
const dismissers = new WeakMap<HTMLDialogElement, () => void>();
export function setDialogBusy(body: HTMLElement, busy: boolean): void {
  const d = body.closest("dialog"); if (!d) return;
  d.dataset.busy = String(busy); d.setAttribute("aria-busy", String(busy));
  const close = d.querySelector<HTMLButtonElement>(".modal-top button"); if (close) close.disabled = busy;
}
export function dismissDialogs(): void { for (const d of document.querySelectorAll<HTMLDialogElement>("dialog.modal")) dismissers.get(d)?.() }
export function dialog(title: string, build: (body: HTMLElement, close: () => void) => void): void {
  const previous = document.activeElement as HTMLElement | null;
  const d = el("dialog", "modal"), body = el("div", "modal-body"), heading = el("h2", "", title);
  heading.id = "dialog-" + crypto.randomUUID(); d.setAttribute("aria-labelledby", heading.id);
  let closed = false;
  const dismiss = () => { if (closed) return; closed = true; clearPasswords(body); d.close(); d.remove(); if (previous?.isConnected) previous.focus() };
  dismissers.set(d, dismiss);
  const close = () => { if (d.dataset.busy !== "true") dismiss() };
  const top = el("div", "modal-top"); top.append(heading, btn("×", close, "icon-button"));
  top.lastElementChild!.setAttribute("aria-label", tx("Fermer", "Close"));
  d.append(top, body); document.body.append(d); build(body, close);
  d.addEventListener("cancel", e => { e.preventDefault(); close() }); d.showModal();
}
export function confirmAction(title: string, text: string, action: () => Promise<void>, danger = false): void {
  dialog(title, (body, close) => {
    body.append(el("p", "muted", text)); const actions = el("div", "actions");
    const ok = btn(tx("Confirmer", "Confirm"), async () => {
      if (ok.disabled || !body.isConnected) return;
      ok.disabled = cancel.disabled = true; setDialogBusy(body, true);
      try { await action(); setDialogBusy(body, false); close() }
      finally { setDialogBusy(body, false); ok.disabled = cancel.disabled = false }
    }, danger ? "danger-button" : "primary");
    const cancel = btn(tx("Annuler", "Cancel"), close);
    actions.append(cancel, ok); body.append(actions);
  });
}
export function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob), a = el("a"); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function invitationCodeBox(body: HTMLElement, code: string, label: string): void {
  body.append(el("p", "", label)); const c = input(code); c.readOnly = true; c.className = "secret";
  c.setAttribute("aria-label", label); c.autocomplete = "off"; c.spellcheck = false;
  body.append(c, btn(tx("Copier le code", "Copy code"), async () => {
    try { await navigator.clipboard.writeText(code); notice(tx("Code copié.", "Code copied.")) }
    catch { c.focus(); c.select(); notice(tx("Sélectionné : utilise Ctrl+C.", "Selected: use Ctrl+C.")) }
  }), btn(tx("Télécharger le code", "Download code"), () => download(new Blob([code + "\n"], { type: "text/plain" }), "linked-notes-invitation.txt")));
}
