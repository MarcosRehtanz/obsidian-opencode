import { App, FuzzySuggestModal, Notice, TFile, setIcon } from "obsidian";
import type OpenCodePlugin from "./main";
import { estimateTokens, formatKB, formatTokens } from "./contexts-model";
import { ContextInfo } from "./contexts-store";
import { t } from "./i18n";

/** Agente que se puede asignar a un contexto. */
export interface AssignableAgent {
  name: string;
  /** Aparece en el chat (primary o all). */
  inChat: boolean;
}

interface ContextDraft {
  file: TFile;
  name: string;
  instruction: string;
  links: string[];
  dirty: boolean;
}

type Confirm = (title: string, message: string, confirmText: string, danger?: boolean) => Promise<boolean>;

const INVALID_NAME = /[\\/:*?"<>|#^[\]]/;

class NoteSuggestModal extends FuzzySuggestModal<TFile> {
  constructor(
    app: App,
    private files: TFile[],
    private onChoose: (file: TFile) => void,
  ) {
    super(app);
    this.setPlaceholder(t("Find a note to add to the context"));
  }

  getItems(): TFile[] {
    return this.files;
  }

  getItemText(file: TFile): string {
    return file.path.replace(/\.md$/i, "");
  }

  onChooseItem(file: TFile): void {
    this.onChoose(file);
  }
}

/** Sección «Contextos» de la pestaña de agentes. */
export class ContextsPanel {
  private files: TFile[] = [];
  private infos = new Map<string, ContextInfo>();
  /** `"rules"` = Reglas del vault; si no, la ruta del contexto. */
  private selected: string | null = null;
  private draft: ContextDraft | null = null;
  private saveBtn: HTMLButtonElement | null = null;

  constructor(
    private app: App,
    private plugin: OpenCodePlugin,
    private listEl: HTMLElement,
    private formEl: HTMLElement,
    private getAgents: () => AssignableAgent[],
    private confirm: Confirm,
  ) {}

  private get store() {
    return this.plugin.contextStore;
  }

  hasUnsavedChanges(): boolean {
    return !!this.draft?.dirty;
  }

  async confirmDiscard(): Promise<boolean> {
    if (!this.draft?.dirty) return true;
    const ok = await this.confirm(
      t("Unsaved changes"),
      t("The context “{0}” has unsaved changes. Discard them?", this.draft.name),
      t("Discard"),
      true,
    );
    if (ok) this.draft.dirty = false;
    return ok;
  }

  async load(selectPath?: string): Promise<void> {
    this.files = this.store.list();
    this.infos.clear();
    for (const f of this.files) {
      try {
        this.infos.set(f.path, await this.store.read(f));
      } catch {
        // Nota ilegible: queda sin datos.
      }
    }
    const want = selectPath ?? this.selected;
    if (want && (want === "rules" || this.files.some((f) => f.path === want))) {
      await this.select(want, true);
    } else {
      await this.select(this.files[0]?.path ?? "rules", true);
    }
  }

  private async select(key: string, force = false): Promise<void> {
    if (!force && !(await this.confirmDiscard())) return;
    this.selected = key;
    this.draft = null;
    if (key !== "rules") {
      const file = this.store.getFile(key);
      if (file) {
        const info = await this.store.read(file);
        this.infos.set(file.path, info);
        this.draft = {
          file,
          name: file.basename,
          instruction: info.instruction,
          links: info.notes.map((n) => n.link),
          dirty: false,
        };
      }
    }
    this.renderList();
    this.renderForm();
  }

  // -------------------------------------------------------------------------
  // Acciones
  // -------------------------------------------------------------------------

  private async createContext(): Promise<void> {
    if (!(await this.confirmDiscard())) return;
    const taken = new Set(this.files.map((f) => f.basename));
    let name = t("Untitled context");
    for (let i = 2; taken.has(name); i++) name = t("Untitled context {0}", i);
    try {
      const file = await this.store.create(name);
      // Esperar a que Obsidian indexe la propiedad antes de listar.
      await new Promise((r) => window.setTimeout(r, 300));
      await this.load(file.path);
      new Notice(t("Context created in {0}. Write the instruction and add notes.", file.path));
    } catch (err) {
      new Notice(t("Couldn't create the context: {0}", err instanceof Error ? err.message : String(err)));
    }
  }

  private async save(): Promise<void> {
    const d = this.draft;
    if (!d) return;
    const name = d.name.trim();
    if (!name || INVALID_NAME.test(name)) {
      new Notice(t("The name can't be empty or contain / \\ : * ? \" < > | # ^ [ ]"));
      return;
    }
    try {
      await this.store.save(d.file, d.instruction, d.links);
      if (name !== d.file.basename) {
        await this.store.rename(d.file, name);
      }
      d.dirty = false;
      new Notice(t("Context “{0}” saved. It applies from the next session.", name));
      await this.load(d.file.path);
    } catch (err) {
      new Notice(t("Couldn't save: {0}", err instanceof Error ? err.message : String(err)));
    }
  }

  private async remove(): Promise<void> {
    const d = this.draft;
    if (!d) return;
    const users = this.store.agentsUsing(d.file.path);
    const ok = await this.confirm(
      t("Delete context"),
      t("Delete “{0}”? The note {1} will be moved to the trash", d.file.basename, d.file.path) +
        (users.length ? t(" and removed from {0}.", users.join(", ")) : ".") +
        t(" The included notes are left alone."),
      t("Delete"),
      true,
    );
    if (!ok) return;
    d.dirty = false;
    await this.store.trash(d.file);
    this.selected = null;
    await this.load();
  }

  private addNote(): void {
    const d = this.draft;
    if (!d) return;
    const contextPaths = new Set(this.files.map((f) => f.path));
    const included = new Set(
      d.links.map((l) => this.app.metadataCache.getFirstLinkpathDest(l, d.file.path)?.path),
    );
    const candidates = this.app.vault
      .getMarkdownFiles()
      .filter((f) => !contextPaths.has(f.path) && !included.has(f.path))
      .sort((a, b) => a.path.localeCompare(b.path));
    new NoteSuggestModal(this.app, candidates, (file) => {
      d.links.push(this.store.linkFor(file));
      this.markDirty();
      this.renderForm();
    }).open();
  }

  private async toggleAgent(agent: string, assign: boolean): Promise<void> {
    const d = this.draft;
    if (!d) return;
    const info = this.infos.get(d.file.path);
    if (assign && info && this.store.isHeavy(info.totalBytes)) {
      const ok = await this.confirm(
        t("Large context"),
        t("“{0}” is {1}, about {2} tokens. ", info.name, formatKB(info.totalBytes), formatTokens(estimateTokens(info.totalBytes))) +
          t("{0} will receive all of it in every session. Assign it anyway?", agent),
        t("Assign"),
      );
      if (!ok) return;
    }
    await this.store.setAssigned(agent, d.file.path, assign);
    this.renderList();
    this.renderForm();
  }

  private markDirty(): void {
    if (!this.draft || this.draft.dirty) return;
    this.draft.dirty = true;
    if (this.saveBtn) this.saveBtn.disabled = false;
  }

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  private renderList(): void {
    const el = this.listEl;
    el.empty();
    const newBtn = el.createEl("button", { cls: "opencode-agents-new" });
    setIcon(newBtn.createSpan(), "plus");
    newBtn.createSpan({ text: t("New context") });
    newBtn.addEventListener("click", () => void this.createContext());

    const where = el.createDiv({ cls: "opencode-agents-hint" });
    where.createSpan({ text: t("New ones are created in ") });
    where.createEl("code", { text: this.store.newContextFolder() || "/" });
    where.createSpan({ text: t(". You can change this in the plugin settings.") });

    const g1 = el.createDiv({ cls: "opencode-agents-group" });
    g1.createDiv({ cls: "opencode-agents-group-title", text: t("Always active") });
    const rules = this.store.vaultRules();
    const rulesItem = this.item(
      g1,
      t("Vault rules"),
      rules ? `AGENTS.md · ${formatKB(rules.stat.size)}` : t("No AGENTS.md"),
      this.selected === "rules",
      "is-builtin",
    );
    rulesItem.addEventListener("click", () => void this.select("rules"));

    const g2 = el.createDiv({ cls: "opencode-agents-group" });
    g2.createDiv({ cls: "opencode-agents-group-title", text: t("To assign to agents") });
    if (this.files.length === 0) {
      g2.createDiv({ cls: "opencode-agents-hint", text: t("No contexts yet.") });
    }
    for (const f of this.files) {
      const info = this.infos.get(f.path);
      const heavy = info ? this.store.isHeavy(info.totalBytes) : false;
      const sub = info
        ? `${info.notes.length} ${info.notes.length === 1 ? t("note") : t("notes")}, ${formatKB(info.totalBytes)}${heavy ? ` · ${t("large")}` : ""}`
        : "";
      const isSel = this.selected === f.path;
      const label = isSel && this.draft?.dirty ? `${f.basename} •` : f.basename;
      const it = this.item(g2, label, sub, isSel, "is-context");
      it.addEventListener("click", () => {
        if (!isSel) void this.select(f.path);
      });
    }
  }

  private item(parent: HTMLElement, name: string, sub: string, selected: boolean, cls: string): HTMLElement {
    const item = parent.createDiv({
      cls: `opencode-agents-item ${cls}${selected ? " is-selected" : ""}`,
    });
    item.createDiv({ cls: "opencode-agents-avatar", text: (name[0] ?? "?").toUpperCase() });
    const text = item.createDiv({ cls: "opencode-agents-item-text" });
    text.createDiv({ cls: "opencode-agents-item-name", text: name });
    text.createDiv({ cls: "opencode-agents-item-sub", text: sub });
    return item;
  }

  private renderForm(): void {
    const el = this.formEl;
    el.empty();
    this.saveBtn = null;
    if (this.selected === "rules") {
      this.renderRules(el);
      return;
    }
    const d = this.draft;
    if (!d) {
      el.createDiv({ cls: "opencode-agents-empty", text: t("Create a context to get started.") });
      return;
    }
    const info = this.infos.get(d.file.path);

    // Cabecera
    const head = el.createDiv({ cls: "opencode-agents-head" });
    head.createDiv({
      cls: "opencode-agents-avatar is-big is-context",
      text: (d.name[0] ?? "?").toUpperCase(),
    });
    const headText = head.createDiv({ cls: "opencode-agents-head-text" });
    const nameInput = headText.createEl("input", {
      cls: "opencode-agents-name",
      attr: { type: "text", "aria-label": t("Context name") },
    });
    nameInput.value = d.name;
    nameInput.addEventListener("input", () => {
      d.name = nameInput.value;
      this.markDirty();
    });
    const openBtn = head.createEl("button");
    setIcon(openBtn.createSpan(), "file-text");
    openBtn.createSpan({ text: t("Open note") });
    openBtn.addEventListener("click", () => {
      void this.app.workspace.getLeaf("tab").openFile(d.file);
    });

    // Barra
    const bar = el.createDiv({ cls: "opencode-agents-bar" });
    const barInfo = bar.createDiv({ cls: "opencode-agents-bar-info" });
    setIcon(barInfo.createSpan(), "file-text");
    barInfo.createSpan({ text: t("This is a regular note: ") });
    barInfo.createEl("code", { text: d.file.path });
    barInfo.createSpan({
      text: t("The plugin recognizes it by the property “opencode: context”, not by its folder. Changes made here show up in the note, and the other way around."),
    });
    const del = barInfo.createEl("a", { cls: "opencode-agents-delete", text: t("Delete") });
    del.addEventListener("click", () => void this.remove());
    const actions = bar.createDiv({ cls: "opencode-agents-actions" });
    this.saveBtn = actions.createEl("button", { cls: "mod-cta", text: t("Save changes") });
    this.saveBtn.disabled = !d.dirty;
    this.saveBtn.addEventListener("click", () => void this.save());

    // Instrucción
    const instr = this.section(el, t("Instruction"), t("What the agent should do with these notes. It goes before their content."));
    const ta = instr.createEl("textarea", {
      cls: "opencode-agents-instructions is-short",
      attr: { rows: "4", placeholder: t("For example: “Project status and decisions. Don't reverse decisions without asking.”") },
    });
    ta.value = d.instruction;
    ta.addEventListener("input", () => {
      d.instruction = ta.value;
      this.markDirty();
    });

    // Notas incluidas
    const notes = this.section(el, t("Included notes"), t("The full content of each one is sent. In the context note they appear as links."));
    let total = new TextEncoder().encode(d.instruction).length;
    d.links.forEach((link, i) => {
      const target = this.app.metadataCache.getFirstLinkpathDest(link, d.file.path);
      total += target?.stat.size ?? 0;
      const row = notes.createDiv({ cls: "opencode-context-note" });
      const a = row.createEl("a", { cls: "opencode-context-note-link", text: link });
      if (target) {
        a.addEventListener("click", () => void this.app.workspace.getLeaf("tab").openFile(target));
      } else {
        a.addClass("is-broken");
        a.setAttr("title", t("Note not found: it won't be sent"));
      }
      row.createSpan({
        cls: "opencode-agents-muted",
        text: target ? formatKB(target.stat.size) : t("not found"),
      });
      const rm = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Remove from context") } });
      setIcon(rm, "x");
      rm.addEventListener("click", () => {
        d.links.splice(i, 1);
        this.markDirty();
        this.renderForm();
      });
    });
    const addBtn = notes.createEl("button", { cls: "opencode-context-add" });
    setIcon(addBtn.createSpan(), "plus");
    addBtn.createSpan({ text: t("Add note") });
    addBtn.addEventListener("click", () => this.addNote());

    const heavy = this.store.isHeavy(total);
    const size = notes.createDiv({ cls: `opencode-context-size${heavy ? " is-heavy" : ""}` });
    if (heavy) setIcon(size.createSpan(), "alert-triangle");
    size.createSpan({
      text: t("{0}, about {1} tokens per session.", formatKB(total), formatTokens(estimateTokens(total))) +
        (heavy ? t(" Every agent that uses it receives all of it.") : ""),
    });

    // Agentes que lo usan
    const usedBy = this.section(
      el,
      t("Agents that use it"),
      t("Loaded when a chat session starts with that agent. Only chat agents can have contexts: subagents run in sessions opened by another agent."),
    );
    const chips = usedBy.createDiv({ cls: "opencode-context-chips" });
    const using = this.store.agentsUsing(d.file.path);
    for (const agent of using) {
      const chip = chips.createDiv({ cls: "opencode-context-agent" });
      chip.createSpan({ text: agent });
      const x = chip.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Remove from {0}", agent) } });
      setIcon(x, "x");
      x.addEventListener("click", () => void this.toggleAgent(agent, false));
    }
    const available = this.getAgents().filter((a) => a.inChat && !using.includes(a.name));
    if (available.length > 0) {
      const sel = chips.createEl("select", { cls: "dropdown" });
      sel.createEl("option", { value: "", text: t("Assign to an agent…") });
      for (const a of available) sel.createEl("option", { value: a.name, text: a.name });
      sel.addEventListener("change", () => {
        const v = sel.value;
        sel.value = "";
        if (v) void this.toggleAgent(v, true);
      });
    } else if (using.length === 0) {
      chips.createSpan({ cls: "opencode-agents-muted", text: t("No chat agents to assign.") });
    }
    if (info && d.dirty) {
      usedBy.createDiv({ cls: "opencode-agents-muted", text: t("Save your changes so new sessions receive them.") });
    }
  }

  private renderRules(el: HTMLElement): void {
    const rules = this.store.vaultRules();
    const head = el.createDiv({ cls: "opencode-agents-head" });
    head.createDiv({ cls: "opencode-agents-avatar is-big is-builtin", text: "R" });
    const headText = head.createDiv({ cls: "opencode-agents-head-text" });
    headText.createEl("h2", { cls: "opencode-agents-title", text: t("Vault rules") });
    headText.createDiv({
      cls: "opencode-agents-muted",
      text: t("AGENTS.md at the root of the vault. OpenCode loads it on its own in every session, with any agent."),
    });
    const bar = el.createDiv({ cls: "opencode-agents-bar" });
    const info = bar.createDiv({ cls: "opencode-agents-bar-info" });
    const actions = bar.createDiv({ cls: "opencode-agents-actions" });
    if (rules) {
      setIcon(info.createSpan(), "file-text");
      info.createEl("code", { text: rules.path });
      info.createSpan({
        text: t(" · {0}, about {1} tokens per session.", formatKB(rules.stat.size), formatTokens(estimateTokens(rules.stat.size))),
      });
      const open = actions.createEl("button", { cls: "mod-cta" });
      setIcon(open.createSpan(), "file-text");
      open.createSpan({ text: t("Open note") });
      open.addEventListener("click", () => void this.app.workspace.getLeaf("tab").openFile(rules));
    } else {
      setIcon(info.createSpan(), "info");
      info.createSpan({
        text: t("This vault has no AGENTS.md. With /init, OpenCode walks you through creating one from what is in the vault."),
      });
      const init = actions.createEl("button", { cls: "mod-cta" });
      setIcon(init.createSpan(), "sparkles");
      init.createSpan({ text: t("Create with /init") });
      init.addEventListener("click", () => {
        void (async () => {
          const chat = await this.plugin.activateView();
          chat?.setComposerText("/init");
        })();
      });
    }
  }

  private section(parent: HTMLElement, title: string, desc?: string): HTMLElement {
    const s = parent.createDiv({ cls: "opencode-agents-section" });
    s.createEl("h3", { text: title });
    if (desc) s.createDiv({ cls: "opencode-agents-muted", text: desc });
    return s;
  }
}
