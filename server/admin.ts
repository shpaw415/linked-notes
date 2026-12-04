import type { Api } from "./model";
import { btn, confirmAction, dialog, el, errorText, field, input, invitationCodeBox, notice, select, setDialogBusy, tx } from "./ui";

const invitationPurpose = (purpose: "signup" | "reset") => purpose === "reset" ? tx("Réinitialisation du mot de passe", "Password reset") : tx("Création de compte", "Account creation");

export function administer(api: Api, changed: () => Promise<void>): void {
  dialog(tx("Coffres et accès", "Vaults and access"), (body) => {
    const intro = el("p", "muted", tx("Tu es propriétaire de cette installation. Les clients voient uniquement les coffres qui leur sont attribués.", "You own this installation. Clients only see vaults explicitly assigned to them."));
    const tabs = el("div", "segmented"), content = el("div", "admin-content");
    let active = "vaults", epoch = 0, invitePage = 0;
    body.append(intro, tabs, content);
    const tabButtons: Record<string, HTMLButtonElement> = {};
    for (const [id, label] of [["vaults", tx("Coffres", "Vaults")], ["people", tx("Membres", "Members")], ["invites", tx("Invitations", "Invitations")]]) {
      tabButtons[id] = btn(label, () => { active = id; invitePage = 0; return render() }); tabs.append(tabButtons[id]);
    }
    async function render(): Promise<void> {
      const request = ++epoch; for (const [key, b] of Object.entries(tabButtons)) b.setAttribute("aria-pressed", String(key === active));
      content.replaceChildren(el("p", "muted", tx("Chargement…", "Loading…")));
      const state = await api("admin/state"); if (request !== epoch || !body.isConnected) return;
      content.replaceChildren();
      const vaultName = (id: string) => state.vaults.find((v: any) => v.id === id)?.name || "—";
      const userName = (id: string) => state.users.find((u: any) => u.id === id)?.label || "—";
      if (active === "vaults") {
        const form = el("form", "inline-form"), name = input("", tx("Ex. Équipe, Personnel…", "e.g. Team, Personal…"));
        name.required = true; name.maxLength = 120;
        const add = el("button", "primary", tx("Créer un coffre", "Create vault")); add.type = "submit";
        form.append(field(tx("Nom du coffre", "Vault name"), name), add);
        form.onsubmit = async e => { e.preventDefault(); add.disabled = true; try { await api("admin/vaults", { name: name.value.trim() }, "POST"); await changed(); await render() } catch (e) { notice(errorText(e), true) } finally { add.disabled = false } };
        content.append(form);
        for (const vault of state.vaults) {
          const row = el("div", "admin-row"), text = el("div"); text.append(el("strong", "", vault.name), el("p", "muted", `${vault.noteCount} ${tx("notes", "notes")}`));
          row.append(text, btn(tx("Renommer", "Rename"), () => dialog(tx("Renommer le coffre", "Rename vault"), (b, close) => {
            const n = input(vault.name); n.maxLength = 120; b.append(field(tx("Nom", "Name"), n), btn(tx("Enregistrer", "Save"), async () => { await api("admin/vaults/" + vault.id, { name: n.value.trim() }, "PATCH"); await changed(); close(); await render() }, "primary"));
          }))); content.append(row);
        }
        if (!state.vaults.length) content.append(el("p", "empty", tx("Commence par créer ton premier coffre. Aucune note de démonstration n’est ajoutée.", "Create your first vault. No demonstration notes are added.")));
      } else if (active === "people") {
        if (!state.users.length) content.append(el("p", "empty", tx("Invite un premier membre depuis l’onglet Invitations.", "Invite your first member from the Invitations tab.")));
        for (const user of state.users) {
          const card = el("section", "member-card"), head = el("div", "admin-row"), identity = el("div");
          const setup = user.username ? tx("Réinitialisation requise", "Password reset required") : tx("Compte à configurer", "Account setup required");
          identity.append(el("strong", "", user.label), el("span", user.disabled ? "pill danger-text" : "pill", user.disabled ? tx("Révoqué", "Revoked") : user.needsSetup ? setup : tx("Actif", "Active")), el("p", "muted", tx("Nom d’utilisateur : ", "Username: ") + (user.username ?? "—")));
          head.append(identity, btn(user.disabled ? tx("Réactiver", "Re-enable") : tx("Révoquer", "Revoke"), () => confirmAction(user.disabled ? tx("Réactiver ce membre ?", "Re-enable this member?") : tx("Révoquer tous ses accès ?", "Revoke all their access?"), user.disabled ? tx("Une nouvelle invitation sera nécessaire : ", "A new invitation will be required: ") + invitationPurpose(user.username ? "reset" : "signup") : tx("Les sessions et les invitations en attente seront invalidées. Le nom d’utilisateur restera réservé.", "Sessions and pending invitations will be invalidated. The username stays reserved."), async () => { await api("admin/users/" + user.id, { disabled: !user.disabled }, "PATCH"); await changed(); await render() }, !user.disabled), user.disabled ? "" : "danger-text"));
          card.append(head);
          const memberships = state.memberships.filter((m: any) => m.userId === user.id);
          for (const membership of memberships) {
            const row = el("div", "membership-row"), role = select([{ value: "reader", label: tx("Lecture seule", "Read only") }, { value: "editor", label: tx("Édition", "Edit") }], membership.role);
            role.setAttribute("aria-label", tx("Droit dans ", "Permission in ") + vaultName(membership.vaultId));
            row.append(el("span", "", vaultName(membership.vaultId)), role, btn(tx("Appliquer", "Apply"), async () => { await api("admin/memberships", { userId: user.id, vaultId: membership.vaultId, role: role.value }, "PUT"); notice(tx("Droits mis à jour.", "Permissions updated.")); await changed(); await render() }), btn(tx("Retirer", "Remove"), () => confirmAction(tx("Retirer de ce coffre ?", "Remove from this vault?"), vaultName(membership.vaultId), async () => { await api("admin/memberships", { userId: user.id, vaultId: membership.vaultId }, "DELETE"); await changed(); await render() }, true), "danger-text")); card.append(row);
          }
          const missing = state.vaults.filter((v: any) => !memberships.some((m: any) => m.vaultId === v.id));
          if (missing.length && !user.disabled) {
            const row = el("div", "membership-row"), vault = select(missing.map((v: any) => ({ value: v.id, label: v.name }))), role = select([{ value: "reader", label: tx("Lecture seule", "Read only") }, { value: "editor", label: tx("Édition", "Edit") }]);
            row.append(field(tx("Ajouter un coffre", "Add vault"), vault), field(tx("Droit", "Permission"), role), btn(tx("Ajouter", "Add"), async () => { await api("admin/memberships", { userId: user.id, vaultId: vault.value, role: role.value }, "PUT"); await changed(); await render() })); card.append(row);
          }
          content.append(card);
        }
      } else {
        content.append(el("p", "muted", tx("Les codes à usage unique, valides 24 h, servent uniquement à créer un compte ou à réinitialiser son mot de passe. Ne partage jamais un code dans un lien. Réactive d’abord les membres révoqués.", "Single-use codes are valid for 24 hours and are only for account creation or password reset. Never share a code in a URL. Re-enable revoked members first.")));
        const sharing = el("div", "sharing-help");
        sharing.append(el("p", "", tx("Portail client : Config → Endpoints → Linked Notes. Ouvre l’URL publique suivie de /client/. Le lien ne contient aucun code.", "Client portal: Config → Endpoints → Linked Notes. Open the public URL followed by /client/. The link contains no code.")));
        void api("admin/client-url").then(data => {
          if (request !== epoch || !body.isConnected) return;
          if (typeof data.url === "string" && /^https?:\/\//.test(data.url)) { const link = el("a", "", data.url); link.href = data.url; link.target = "_blank"; link.rel = "noopener noreferrer"; sharing.append(link) }
        }).catch(() => {}); content.append(sharing);
        if (!state.vaults.length) { content.append(el("p", "empty", tx("Crée d’abord un coffre.", "Create a vault first."))); return }
        const form = el("form", "invite-form"), label = input("", tx("Nom ou pseudonyme", "Name or nickname")); label.required = true; label.maxLength = 120;
        const existing = select([{ value: "", label: invitationPurpose("signup") + " · " + tx("Nouveau membre", "New member") }, ...state.users.filter((u: any) => !u.disabled).map((u: any) => ({ value: u.id, label: invitationPurpose(u.username ? "reset" : "signup") + " · " + u.label + (u.username ? ` (${u.username})` : "") }))]);
        existing.onchange = () => { label.value = existing.value ? userName(existing.value) : ""; label.readOnly = !!existing.value };
        const vault = select(state.vaults.map((v: any) => ({ value: v.id, label: v.name }))), role = select([{ value: "reader", label: tx("Lecture seule", "Read only") }, { value: "editor", label: tx("Édition", "Edit") }]);
        const submit = el("button", "primary", tx("Générer l’invitation", "Generate invitation")); submit.type = "submit";
        form.append(field(tx("Destinataire", "Recipient"), existing), field(tx("Nom du membre", "Member name"), label), field(tx("Coffre", "Vault"), vault), field(tx("Droit", "Permission"), role), submit);
        form.onsubmit = async e => {
          e.preventDefault(); if (submit.disabled || request !== epoch || !form.isConnected) return;
          submit.disabled = true; setDialogBusy(body, true); for (const b of Object.values(tabButtons)) b.disabled = true;
          try {
            const invite = await api("admin/invites", { label: label.value.trim(), vaultId: vault.value, role: role.value, ...(existing.value ? { userId: existing.value } : {}) }, "POST");
            if (!body.isConnected) return;
            dialog(invitationPurpose(invite.purpose), (box, close) => { invitationCodeBox(box, invite.code, tx("Envoie ce code au destinataire par un canal privé. Expiration : ", "Send this code privately to its recipient. Expires: ") + new Date(invite.expiresAt).toLocaleString()); box.append(btn(tx("Terminé", "Done"), close, "primary")) });
            await changed(); if (request === epoch && body.isConnected) await render();
          } catch (e) { if (body.isConnected) notice(errorText(e), true) }
          finally { setDialogBusy(body, false); submit.disabled = false; for (const b of Object.values(tabButtons)) b.disabled = false }
        }; content.append(form);
        const list = el("div", "invite-list"), pageSize = 60, pages = Math.max(1, Math.ceil(state.invites.length / pageSize));
        invitePage = Math.min(invitePage, pages - 1);
        const pager = el("nav", "actions"); pager.setAttribute("aria-label", tx("Pages d’invitations", "Invitation pages"));
        const previous = btn(tx("Précédent", "Previous"), () => { invitePage--; return render() }), next = btn(tx("Suivant", "Next"), () => { invitePage++; return render() });
        previous.disabled = invitePage === 0; next.disabled = invitePage + 1 === pages;
        const count = el("span", "muted", `${state.invites.length} ${tx("invitations", "invitations")} · ${invitePage + 1}/${pages}`); count.setAttribute("aria-live", "polite");
        pager.append(previous, count, next);
        for (const invite of state.invites.slice(invitePage * pageSize, (invitePage + 1) * pageSize)) {
          const row = el("div", "admin-row"), text = el("div"); text.append(el("strong", "", invite.label || userName(invite.userId)), el("p", "muted", `${invitationPurpose(invite.purpose)} · ${vaultName(invite.vaultId)} · ${invite.role === "editor" ? tx("Édition", "Edit") : tx("Lecture", "Read")} · ${invite.usedAt ? tx("Utilisée", "Used") : invite.revoked ? tx("Révoquée", "Revoked") : new Date(invite.expiresAt).toLocaleString()}`)); row.append(text);
          if (!invite.usedAt && !invite.revoked) row.append(btn(tx("Annuler", "Cancel"), async () => { await api("admin/invites/" + invite.id, {}, "DELETE"); await render() })); list.append(row);
        }
        content.append(list, pager);
      }
    }
    void render().catch(e => notice(String(e), true));
  });
}
