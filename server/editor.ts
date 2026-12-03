import { type Api, type Note, backlinksOf, resolveLink, tagsOf, titleOf, wikiLinks } from "./model";
import { btn, confirmAction, dialog, download, el, errorText, field, input, notice, setDialogBusy, superseded, tx } from "./ui";
import { renderMarkdown } from "./markdown";

interface Options {
  api: Api; index: () => Note[]; follow: (target: string, from: string) => void;
  changed: (note: Note) => Promise<void>;
}
export class Editor {
  note: Note | null = null; dirty = false; busy = false; private role = "reader";
  private path = input(); private source = el("textarea", "source"); private preview = el("div", "preview");
  private status = el("span", "save-status"); private count = el("span", "muted");
  private saveButton = btn(tx("Enregistrer", "Save"), () => this.save(), "primary");
  private mode: "write" | "split" | "read" = "split";
  private inspector = el("aside", "inspector"); private panes = el("div", "editor-panes");
  private previewTimer?: ReturnType<typeof setTimeout>;
  private generation = 0; private edits = 0; private operation: symbol | null = null; private leaving = false;
  private mutable: HTMLButtonElement[] = [];
  constructor(private host: HTMLElement, private options: Options) {
    this.source.spellcheck = false; this.source.setAttribute("aria-label", tx("Source Markdown", "Markdown source"));
    this.source.addEventListener("input", () => this.mark()); this.path.addEventListener("input", () => this.mark());
    this.source.addEventListener("keydown", e => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); void this.save().catch(() => {}) }
      if (e.key === "Tab" && !e.shiftKey && !this.source.readOnly) { e.preventDefault(); this.insert("  ", "") }
    });
    this.source.setAttribute("aria-description", tx("Tab insère des espaces. Maj+Tab permet de quitter l’éditeur.", "Tab inserts spaces. Shift+Tab leaves the editor."));
    this.empty();
  }
  capture(): () => boolean { const generation = this.generation, edits = this.edits; return () => generation === this.generation && edits === this.edits }
  cancelPending(): void {
    this.generation++; this.operation = null; this.busy = false; clearTimeout(this.previewTimer); this.updateStatus();
  }
  begin(): { valid: () => boolean; release: () => void } | null {
    if (this.busy) return null;
    const operation = Symbol(), owns = this.capture(); this.operation = operation; this.busy = true; this.updateStatus();
    return { valid: () => this.operation === operation && owns(), release: () => {
      if (this.operation !== operation) return;
      this.operation = null; this.busy = false; this.updateStatus();
    } };
  }
  empty(): void {
    this.cancelPending(); this.note = null; this.dirty = false; this.role = "reader";
    this.path.value = this.source.value = ""; this.preview.replaceChildren(); this.inspector.replaceChildren(); this.mutable = [];
    this.host.replaceChildren(); this.updateStatus();
    const welcome = el("div", "welcome"); welcome.append(el("div", "welcome-symbol", "✦"), el("p", "eyebrow", "LINKED NOTES"), el("h1", "", tx("Une idée en amène une autre.", "One idea leads to another.")), el("p", "muted", tx("Choisis une note à gauche, ou crée la première page de ton coffre.", "Choose a note on the left, or create the first page in your vault.")));
    const tips = el("div", "welcome-tips");
    for (const [title, text] of [[tx("Écris librement", "Write freely"), tx("Markdown, dossiers et recherche plein texte.", "Markdown, folders and full-text search.")], [tx("Relie tes idées", "Connect ideas"), tx("[[Liens internes]], tags et liens entrants.", "[[Internal links]], tags and backlinks.")], [tx("Partage à ton rythme", "Share on your terms"), tx("Un coffre, des invitations, des droits précis.", "A vault, invitations, precise permissions.")]]) {
      const tip = el("div"); tip.append(el("h2", "", title), el("p", "muted", text)); tips.append(tip);
    }
    welcome.append(tips); this.host.append(welcome);
  }
  show(note: Note, role: string): void {
    this.cancelPending();
    this.note = note; this.role = role; this.dirty = false; this.path.value = note.path; this.source.value = note.content;
    this.draw();
  }
  setRole(role: string): void { if (this.role !== role) { this.role = role; if (this.note) this.draw() } }
  private writable(): boolean { return this.role === "owner" || this.role === "editor" }
  private draw(): void {
    const note = this.note!; this.mutable = [];
    const generation = this.generation, owns = () => generation === this.generation;
    const readonly = !this.writable() || !!note.deletedAt;
    this.path.readOnly = readonly; this.source.readOnly = readonly; this.saveButton.hidden = readonly;
    const top = el("header", "note-top"), heading = el("div", "note-heading");
    heading.append(field(tx("Chemin de la note", "Note path"), this.path));
    const controls = el("div", "note-controls");
    controls.append(btn(tx("Historique", "History"), () => this.history()), btn(tx("Brouillon ↓", "Draft ↓"), () => this.downloadDraft()), this.saveButton);
    top.append(heading, controls);
    const tools = el("div", "format-bar");
    const modes = el("div", "segmented"); modes.setAttribute("aria-label", tx("Affichage", "View"));
    const modeButtons = [["write", tx("Écrire", "Write")], ["split", tx("Côte à côte", "Split")], ["read", tx("Lire", "Read")]];
    for (const [value, label] of modeButtons) {
      const b = btn(label, () => { this.mode = value as typeof this.mode; this.applyMode(); for (const x of modes.children) x.setAttribute("aria-pressed", String(x === b)) });
      b.setAttribute("aria-pressed", String(value === this.mode)); modes.append(b);
    }
    tools.append(modes);
    if (!readonly) {
      const formats = el("div", "format-actions");
      for (const [label, before, after] of [["B", "**", "**"], ["I", "*", "*"], ["H2", "\n## ", ""], ["[[ ]]", "[[", "]]"], ["☑", "\n- [ ] ", ""]]) {
        const b = btn(label, () => { if (owns()) this.insert(before, after) }); b.setAttribute("aria-label", ({ B: tx("Gras", "Bold"), I: tx("Italique", "Italic"), H2: tx("Titre niveau 2", "Heading level 2"), "[[ ]]": tx("Lien interne", "Internal link"), "☑": tx("Case à cocher", "Task checkbox") } as Record<string, string>)[label]); formats.append(b); this.mutable.push(b);
      }
      tools.append(formats);
    }
    if (this.writable()) {
      const mutation = note.deletedAt
        ? btn(tx("Restaurer la note", "Restore note"), async () => { if (owns()) await this.mutate("restore") }, "primary")
        : btn(tx("Corbeille", "Trash"), async () => {
          if (!owns() || !await this.canLeave() || !owns()) return;
          confirmAction(tx("Mettre à la corbeille ?", "Move to trash?"), tx("Le texte enregistré et son historique restent restaurables.", "Saved text and history remain restorable."), async () => { if (owns()) await this.mutate("trash") }, true);
        }, "text-button danger-text");
      tools.append(mutation); this.mutable.push(mutation);
    }
    this.panes = el("div", "editor-panes"); this.inspector = el("aside", "inspector"); this.panes.append(this.source, this.preview);
    const work = el("div", "note-work"); work.append(this.panes, this.inspector);
    const footer = el("footer", "editor-footer"); footer.append(this.status, this.count);
    this.host.replaceChildren(top, tools, work, footer); this.applyMode(); this.renderPreview(); this.updateStatus();
  }
  private base(): string { return `vaults/${this.note!.vaultId}/notes/${this.note!.id}` }
  private applyMode(): void { this.panes.dataset.mode = this.mode }
  private insert(before: string, after: string): void {
    if (this.source.readOnly || this.busy) return;
    const start = this.source.selectionStart, end = this.source.selectionEnd, text = this.source.value.slice(start, end);
    this.source.setRangeText(before + text + after, start, end, "select"); this.source.focus(); this.mark();
  }
  private mark(): void {
    if (!this.note) return;
    this.edits++;
    this.dirty = this.path.value !== this.note.path || this.source.value !== this.note.content; this.updateStatus();
    clearTimeout(this.previewTimer); this.previewTimer = setTimeout(() => this.renderPreview(), 220);
  }
  private updateStatus(): void {
    this.status.textContent = this.busy ? tx("Opération en cours…", "Working…") : this.dirty ? tx("● Modifications non enregistrées", "● Unsaved changes") : tx("✓ Enregistré", "✓ Saved");
    this.status.setAttribute("aria-live", "polite"); this.host.setAttribute("aria-busy", String(this.busy));
    this.status.classList.toggle("unsaved", this.dirty);
    this.count.textContent = `${this.source.value.trim().split(/\s+/u).filter(Boolean).length} ${tx("mots", "words")} · ${this.source.value.length} ${tx("caractères", "characters")}`;
    this.source.disabled = this.path.disabled = this.busy;
    this.saveButton.disabled = this.busy || !this.dirty || !this.writable() || !!this.note?.deletedAt;
    for (const b of this.mutable) b.disabled = this.busy || !this.writable();
  }
  private renderPreview(): void {
    if (!this.note) return;
    const notes = this.options.index(), from = this.path.value;
    this.preview.replaceChildren(renderMarkdown(this.source.value, {
      follow: target => this.options.follow(target, from), exists: target => !!resolveLink(target, from, notes),
    }));
    this.inspector.replaceChildren(el("h3", "", tx("Connexions", "Connections")));
    this.inspector.append(el("p", "section-label", tx("TAGS", "TAGS")));
    const tags = el("div", "tags"); for (const tag of tagsOf(this.source.value)) tags.append(el("span", "tag", "#" + tag));
    if (!tags.childElementCount) tags.append(el("span", "muted", tx("Aucun tag", "No tags"))); this.inspector.append(tags);
    this.inspector.append(el("p", "section-label", tx("LIENS SORTANTS", "OUTGOING LINKS")));
    const outgoing = [...new Set(wikiLinks(this.source.value))];
    for (const target of outgoing.slice(0, 60)) this.inspector.append(btn((resolveLink(target, from, notes) ? "↗ " : "? ") + target, () => this.options.follow(target, from), "connection"));
    if (!outgoing.length) this.inspector.append(el("p", "muted", tx("Ajoute [[une autre note]].", "Add [[another note]].")));
    this.inspector.append(el("p", "section-label", tx("LIENS ENTRANTS", "BACKLINKS")));
    const backlinks = backlinksOf(notes, this.note.id);
    for (const note of backlinks.slice(0, 60)) this.inspector.append(btn("↙ " + titleOf(note.path), () => this.options.follow(note.path, from), "connection"));
    if (!backlinks.length) this.inspector.append(el("p", "muted", tx("Aucun pour le moment.", "None yet.")));
  }
  async save(): Promise<boolean> {
    if (this.busy) return false;
    if (!this.note || !this.dirty) return true;
    return this.mutate("save");
  }
  private async mutate(kind: "save" | "trash" | "restore"): Promise<boolean> {
    if (!this.note || !this.writable() || (kind === "save" && this.note.deletedAt)) return false;
    const base = this.base(), snapshot = kind === "save"
      ? { path: this.path.value.trim(), content: this.source.value, revision: this.note.revision }
      : { revision: this.note.revision };
    const op = this.begin(); if (!op) return false;
    try {
      const { note } = await this.options.api(base + (kind === "restore" ? "/restore" : ""), snapshot, kind === "save" ? "PUT" : kind === "trash" ? "DELETE" : "POST");
      if (!op.valid()) return false;
      try { await this.options.changed(note) } catch (e) { if (op.valid() && !superseded(e)) notice(tx("Texte enregistré; actualisation impossible. ", "Saved; list refresh failed. ") + errorText(e), true) }
      if (!op.valid()) return false;
      this.show(note, this.role); return true;
    } catch (e) { if (op.valid() && !superseded(e)) notice(errorText(e), true); return false }
    finally { op.release() }
  }
  downloadDraft(): void {
    if (!this.note) return; download(new Blob([this.source.value], { type: "text/markdown;charset=utf-8" }), this.path.value.split("/").at(-1) || "draft.md");
  }
  async canLeave(): Promise<boolean> {
    if (this.busy || this.leaving) return false;
    if (!this.dirty) return true;
    const owns = this.capture(), selected = this.note; this.leaving = true;
    try { return await new Promise<boolean>(resolve => dialog(tx("Un brouillon est ouvert", "You have an unsaved draft"), (body, close) => {
      const d = body.closest("dialog")!; let settled = false;
      d.addEventListener("close", () => { if (!settled) resolve(false) }, { once: true });
      body.append(el("p", "", tx("Enregistre-le avant de changer de note, ou abandonne explicitement tes modifications.", "Save before leaving, or explicitly discard your changes.")));
      const actions = el("div", "actions");
      const discard = btn(tx("Abandonner", "Discard"), () => { if (!owns() || this.busy) return; settled = true; close(); resolve(true) });
      const save = btn(tx("Enregistrer et continuer", "Save and continue"), async () => {
        if (this.busy) return; discard.disabled = save.disabled = true; setDialogBusy(body, true);
        try { if (await this.save() && this.note?.id === selected?.id && this.note?.vaultId === selected?.vaultId && !this.dirty) { settled = true; setDialogBusy(body, false); close(); resolve(true) } }
        finally { discard.disabled = save.disabled = false; setDialogBusy(body, false) }
      }, "primary");
      actions.append(btn(tx("Rester", "Stay"), close), discard, save); body.append(actions);
    })); } finally { this.leaving = false }
  }
  private async history(): Promise<void> {
    if (!this.note) return;
    const base = this.base(), owns = this.capture();
    const data = await this.options.api(base + "/history");
    if (!owns()) return;
    dialog(tx("Historique de la note", "Note history"), (body, close) => {
      body.append(el("p", "muted", tx("Jusqu’à 30 versions. Restaurer ouvre un brouillon : enregistre pour confirmer.", "Up to 30 revisions. Restore opens a draft: save to confirm.")));
      const list = el("div", "history-list"), detail = el("div"); let epoch = 0;
      for (const revision of data.revisions) list.append(btn(`v${revision.revision} · ${new Date(revision.createdAt).toLocaleString()} · ${revision.actor}`, async () => {
        const request = ++epoch; if (!owns() || !body.isConnected) return;
        const old = (await this.options.api(base + "/history/" + revision.id)).revision;
        if (request !== epoch || !owns() || !body.isConnected) return;
        const text = el("textarea", "revision-source"); text.readOnly = true; text.value = old.content; text.setAttribute("aria-label", tx("Ancienne version", "Previous revision"));
        detail.replaceChildren(el("h3", "", old.path), text);
        if (this.writable() && !this.note?.deletedAt) detail.append(btn(tx("Utiliser cette version comme brouillon", "Use this revision as draft"), async () => {
          if (!owns() || !await this.canLeave() || !owns() || !this.writable() || this.busy || !body.isConnected) return;
          this.path.value = old.path; this.source.value = old.content; this.mark(); close();
        }, "primary"));
      }, "history-row"));
      if (!data.revisions.length) list.append(el("p", "muted", tx("Pas de version précédente.", "No previous revisions."))); body.append(list, detail);
    });
  }
}
