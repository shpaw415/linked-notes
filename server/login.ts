import { btn, dialog, el, field, input, secretBox, setDialogBusy, superseded, tx } from "./ui";
import type { Api } from "./model";

interface LoginOptions { expectedUserId?: string; release?: (token: string) => Promise<void> }
export function loginView(api: Api, success: (token: string, user: { id: string; label: string }, expiresAt: number) => void | Promise<void>, options: LoginOptions = {}): HTMLElement {
  const wrap = el("main", "login-wrap"); wrap.id = "main";
  const card = el("section", "login-card"); card.append(el("div", "brand-mark", "⌘"), el("p", "eyebrow", "LINKED NOTES"), el("h1", "", tx("Tes idées, bien entourées.", "Your ideas, connected.")), el("p", "muted", tx("Un espace privé pour écrire, relier et partager tes connaissances.", "A private space to write, connect and share what you know.")));
  const form = el("form"), code = input("", tx("Code d’invitation ou code d’accès", "Invitation or access code"));
  code.required = true; code.type = "password"; code.autocomplete = "off"; code.spellcheck = false; code.maxLength = 160;
  form.append(field(tx("Ton code privé", "Your private code"), code));
  const submit = el("button", "primary full", tx("Entrer dans mon espace", "Open my workspace")); submit.type = "submit";
  const error = el("p", "form-error"); error.setAttribute("role", "alert");
  form.append(submit, error); card.append(form, el("p", "fineprint", tx("Première visite ? Utilise l’invitation de ton administrateur. Aucun compte public à créer. Ton code d’accès reste un secret.", "First visit? Use your administrator’s invitation. No public registration. Keep your access code private.")));
  form.onsubmit = async e => {
    e.preventDefault(); if (submit.disabled || !wrap.isConnected) return;
    submit.disabled = code.disabled = true; setDialogBusy(wrap, true); error.textContent = "";
    try {
      const data = await api("login", { code: code.value.trim() }, "POST"); code.value = "";
      if (!wrap.isConnected) { await options.release?.(data.token); return }
      const mismatch = !!options.expectedUserId && data.user.id !== options.expectedUserId;
      if (mismatch) await options.release?.(data.token);
      else { setDialogBusy(wrap, false); await success(data.token, data.user, data.expiresAt) }
      if (data.accessCode) dialog(tx("Garde ton code d’accès", "Keep your access code"), (body, close) => {
        secretBox(body, data.accessCode, tx("Ton invitation est utilisée. Ce nouveau code privé sert aux prochaines connexions. Il ne sera plus affiché.", "Your invitation has been used. This new private code is for future sign-ins. It will not be shown again."));
        body.append(btn(tx("J’ai conservé mon code", "I saved my code"), close, "primary"));
      });
      if (mismatch) error.textContent = tx("Ce code appartient à un autre compte. Ton espace n’a pas changé. Déconnecte-toi avant de changer de compte.", "This code belongs to a different account. Your workspace has not changed. Sign out before switching accounts.");
    } catch (e) {
      if (superseded(e) || !wrap.isConnected) return;
      error.textContent = e instanceof Error && e.message === "rate_limited" ? tx("Trop de tentatives. Réessaie plus tard.", "Too many attempts. Try again later.") : tx("Code invalide, expiré ou révoqué. Demande une nouvelle invitation à l’administrateur.", "Invalid, expired or revoked code. Ask your administrator for a new invitation.");
      code.focus();
    } finally { submit.disabled = code.disabled = false; setDialogBusy(wrap, false) }
  };
  wrap.append(card, el("p", "login-footer", tx("Markdown ouvert. Liens vivants. Accès maîtrisés.", "Open Markdown. Living links. Controlled access."))); return wrap;
}
