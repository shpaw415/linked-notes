import { btn, clearPasswords, credentialInput, el, field, notice, setDialogBusy, superseded, tx } from "./ui";
import type { Api } from "./model";

export interface Identity { id: string; label: string; username: string }
type Mode = "login" | "register" | "reset-password";
interface LoginOptions { renew?: Identity; valid?: () => boolean; release: (token: string) => void }
const usernameLabel = () => tx("Nom d’utilisateur", "Username");
const passwordRule = () => tx("Le mot de passe doit contenir de 12 à 256 caractères Unicode valides. Les espaces sont conservés.", "Use 12 to 256 valid Unicode characters for your password. Spaces are kept exactly as entered.");
const usernameRule = () => tx("Utilise de 3 à 40 caractères : commence par une lettre (a–z) ou un chiffre; les points, tirets et traits de soulignement sont permis ensuite.", "Use 3 to 40 characters: start with a letter (a–z) or digit; dots, hyphens and underscores are allowed after that.");

function passwordPair(form: HTMLFormElement, label: string, name: "password" | "newPassword" = "newPassword") {
  const password = credentialInput(name, "new-password"), confirmation = credentialInput("confirmPassword", "new-password");
  const help = el("p", "fineprint", passwordRule()); help.id = "password-help-" + crypto.randomUUID();
  password.setAttribute("aria-describedby", help.id);
  form.append(field(label, password), help, field(tx("Confirmer le mot de passe", "Confirm password"), confirmation));
  const validate = (reject: Reject) => {
    const count = password.value.length <= 512 ? [...password.value].length : 257;
    // In Unicode mode the range matches lone surrogates, not valid pairs.
    if (count < 12 || count > 256 || /[\uD800-\uDFFF]/u.test(password.value)) return reject(password, passwordRule());
    if (password.value !== confirmation.value) return reject(confirmation, tx("Les mots de passe ne correspondent pas.", "Passwords do not match."));
    return true;
  };
  return { password, validate };
}

type Reject = (control: HTMLInputElement, message: string) => false;
function credentialForm(form: HTMLFormElement, label: string, valid: () => boolean, validate: (reject: Reject) => boolean,
  send: () => Promise<any>, accept: (data: any) => unknown, failure: (code: string) => string,
  retry: HTMLInputElement, navigation: HTMLButtonElement[] = []) {
  form.method = "post";
  const submit = el("button", "primary full", label); submit.type = "submit";
  const error = el("p", "form-error"); error.setAttribute("role", "alert");
  const controls = [...form.querySelectorAll<HTMLInputElement>("input"), submit, ...navigation];
  form.append(submit, error);
  form.onsubmit = async e => {
    e.preventDefault(); if (submit.disabled || !form.isConnected || !valid()) return;
    error.textContent = "";
    if (!validate((control, message) => { error.textContent = message; control.focus(); return false })) return;
    for (const control of controls) control.disabled = true;
    form.setAttribute("aria-busy", "true"); setDialogBusy(form, true);
    let failed = false;
    try {
      const data = await send(); clearPasswords(form);
      await accept(data);
    } catch (e) {
      if (!superseded(e) && form.isConnected && valid()) {
        error.textContent = failure(e instanceof Error ? e.message : ""); failed = true;
      }
    } finally {
      clearPasswords(form);
      form.setAttribute("aria-busy", "false"); setDialogBusy(form, false);
      for (const control of controls) control.disabled = false;
      if (failed && form.isConnected && valid()) retry.focus();
    }
  };
}

const titles: Record<Mode, () => string> = {
  login: () => tx("Connexion", "Sign in"),
  register: () => tx("Créer mon compte", "Create account"),
  "reset-password": () => tx("Réinitialiser mon mot de passe", "Reset password"),
};
const genericFailure = () => tx("Impossible de terminer cette demande. Réessaie plus tard.", "Could not complete this request. Try again later.");
function authFailure(mode: Mode | "change", code: string): string {
  if (code === "rate_limited") return tx("Trop de tentatives. Réessaie plus tard.", "Too many attempts. Try again later.");
  if (code === "invalid_password" && mode !== "login") return passwordRule();
  if (code === "invalid_username" && mode !== "login" && mode !== "change") return usernameRule();
  if (code === "username_unavailable" && mode === "register") return tx("Ce nom d’utilisateur est indisponible. Choisis-en un autre; ton invitation reste valide.", "That username is unavailable. Choose another; your invitation is still usable.");
  if (code === "unauthorized" || code === "invalid_code") {
    if (mode === "login") return tx("Nom d’utilisateur ou mot de passe incorrect.", "Incorrect username or password.");
    if (mode === "change") return tx("Mot de passe actuel incorrect ou session expirée. Si nécessaire, reconnecte-toi depuis « Mon accès ».", "Incorrect current password or expired session. If needed, sign in again from My access.");
    return tx("Ce code ou ces renseignements n’ont pas été acceptés. Vérifie le formulaire ou demande un nouveau code à ton administrateur.", "The code or details were not accepted. Check the form or ask your administrator for a new code.");
  }
  return genericFailure();
}

export function loginView(api: Api, success: (token: string, user: Identity, expiresAt: number) => void | Promise<void>, options: LoginOptions): HTMLElement {
  const wrap = el(options.renew ? "section" : "main", "login-wrap"); if (!options.renew) wrap.id = "main";
  const card = el("section", "login-card"), heading = el(options.renew ? "h3" : "h1"), panel = el("div");
  if (!options.renew) card.append(el("div", "brand-mark", "⌘"), el("p", "eyebrow", "LINKED NOTES"));
  card.append(heading, panel); wrap.append(card);
  if (!options.renew) wrap.append(el("p", "login-footer", tx("Markdown ouvert. Liens vivants. Accès maîtrisés.", "Open Markdown. Living links. Controlled access.")));
  const valid = options.valid ?? (() => true);
  const render = (mode: Mode, focus = false) => {
    clearPasswords(panel);
    heading.textContent = titles[mode]();
    const form = el("form"), username = credentialInput("username", "username"); username.value = options.renew?.username ?? "";
    form.setAttribute("data-auth-mode", mode === "reset-password" ? "reset" : mode);
    const code = mode === "login" ? null : credentialInput("code", "one-time-code");
    if (code) {
      code.maxLength = 160;
      form.append(field(mode === "register" ? tx("Code d’invitation", "Invitation code") : tx("Code de récupération", "Recovery code"), code));
    }
    form.append(field(usernameLabel(), username));
    const current = mode === "login" ? credentialInput("password", "current-password") : null;
    if (current) form.append(field(tx("Mot de passe", "Password"), current));
    const pair = current ? null : passwordPair(form, tx("Nouveau mot de passe", "New password"), "password");
    const intro = mode === "register" ? tx("Utilise l’invitation à usage unique de ton administrateur, puis choisis ton nom d’utilisateur et ton mot de passe.", "Use your administrator’s single-use invitation, then choose your username and password.")
      : mode === "reset-password" ? tx("Demande un code de récupération à usage unique à ton administrateur. Utilise le nom d’utilisateur de ton compte.", "Ask your administrator for a single-use recovery code. Use your existing username.")
      : options.renew ? tx("Reconnecte-toi avec le même compte pour garder ton brouillon.", "Sign in with the same account to keep your draft.")
      : tx("Entre dans ton espace privé de notes.", "Open your private notes workspace.");
    const nav = el("nav", "actions"); nav.setAttribute("aria-label", tx("Options de connexion", "Sign-in options"));
    const other = (Object.keys(titles) as Mode[]).filter(m => m !== mode && !options.renew);
    const links = other.map(m => btn(titles[m](), () => { if (form.isConnected && valid()) render(m, true) })); nav.append(...links);
    credentialForm(form, titles[mode](), valid, reject => {
      if (code && !code.value.trim()) return reject(code, tx("Saisis ton code à usage unique.", "Enter your single-use code."));
      if (code && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,39}$/.test(username.value.trim())) return reject(username, usernameRule());
      if (pair) return pair.validate(reject);
      const invalid = !username.value.trim() ? username : !current!.value ? current : null;
      return !invalid || reject(invalid, authFailure("login", "unauthorized"));
    }, () => api(mode, { username: username.value.trim(), password: (current ?? pair!.password).value, ...(code ? { code: code.value.trim() } : {}) }, "POST"), data => {
      const { token, user, expiresAt } = data ?? {};
      if (!form.isConnected || !valid()) { if (typeof token === "string") options.release(token); return }
      if (typeof token !== "string" || !token || typeof user?.id !== "string" || typeof user.label !== "string" || typeof user.username !== "string" || !Number.isFinite(expiresAt)) {
        if (typeof token === "string") options.release(token);
        throw new Error("invalid_response");
      }
      if (options.renew && user.id !== options.renew.id) {
        options.release(token);
        throw new Error("different_account");
      }
      return success(token, { id: user.id, label: user.label, username: user.username }, expiresAt);
    }, error => error === "different_account" ? tx("C’est un autre compte. Ton espace et ton brouillon n’ont pas changé. Déconnecte-toi avant de changer de compte.", "That is a different account. Your workspace and draft have not changed. Sign out before switching accounts.") : authFailure(mode, error), code ?? current!, links);
    panel.replaceChildren(el("p", "muted", intro), form, nav);
    if (focus) (code ?? username).focus();
  };
  render("login"); return wrap;
}

export function changePasswordForm(body: HTMLElement, close: () => void, api: Api, usernameValue: string, valid: () => boolean): void {
  const form = el("form"), username = credentialInput("username", "username");
  form.setAttribute("data-auth-mode", "change-password");
  username.value = usernameValue; username.readOnly = true;
  const current = credentialInput("currentPassword", "current-password");
  form.append(field(usernameLabel(), username), field(tx("Mot de passe actuel", "Current password"), current));
  const pair = passwordPair(form, tx("Nouveau mot de passe", "New password"));
  credentialForm(form, tx("Enregistrer le mot de passe", "Save password"), valid, reject =>
    (current.value ? true : reject(current, tx("Saisis ton mot de passe actuel.", "Enter your current password."))) && pair.validate(reject),
  () => api("change-password", { currentPassword: current.value, newPassword: pair.password.value }, "POST"), data => {
    if (!form.isConnected || !valid()) return;
    if (data?.ok !== true) throw new Error("invalid_response");
    setDialogBusy(form, false); close();
    notice(tx("Mot de passe modifié. Tes autres sessions ont été fermées.", "Password changed. Your other sessions were signed out."));
  }, error => authFailure("change", error), current);
  body.append(el("p", "muted", tx("Ta session actuelle reste ouverte. Les autres sessions et invitations en attente de ce compte seront invalidées.", "Your current session stays open. Other sessions and pending invitations for this account will be invalidated.")), form);
}
