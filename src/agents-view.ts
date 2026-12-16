import { ItemView, Notice, WorkspaceLeaf, parseYaml, setIcon } from "obsidian";
import type OpenCodePlugin from "./main";
import {
  AgentForm,
  AgentMode,
  AgentSource,
  ApiAgent,
  ApiModel,
  MANAGED_PERMISSIONS,
  ManagedPermission,
  PermissionEffect,
  copyName,
  emptyPermissions,
  uniqueName,
  modeLabel,
  parseAgentFile,
  serializeAgentFile,
  validateAgentName,
} from "./agents-model";
import { AgentFileEntry, AgentStore } from "./agents-store";
import { confirm } from "./confirm-modal";
import { ContextsPanel } from "./contexts-panel";
import { ToolsPanel } from "./tools-panel";
import {
  allLabels,
  groupByLabel,
  hasManualLabel,
  renameInLabels,
  resolveLabel,
  setManualLabel,
} from "./labels-model";
import { labelsPath, readLabels, writeLabels } from "./labels-store";
import { LabelsModal } from "./labels-modal";
import { buildContextStack } from "./context-stack";
import { utf8Bytes } from "./contexts-model";
import { t } from "./i18n";

export const VIEW_TYPE_OPENCODE_AGENTS = "opencode-agents-view";

type Tab = "agents" | "contexts" | "tools";

interface AgentEntry {
  name: string;
  source: AgentSource;
  api: ApiAgent | null;
}

interface Draft {
  /** `null` mientras el agente no se guardó por primera vez. */
  saved: AgentEntry | null;
  source: AgentSource;
  /** Texto original del archivo (para editar sin perder lo que no conocemos). */
  originalText: string | null;
  form: AgentForm;
  permissionsEditable: boolean;
  permissionRuleCount: number;
  dirty: boolean;
}

const NEW_AGENT_TEMPLATE = t("You are an agent in this vault.\n\n## What you do\n- …\n\n## How you work\n- …\n\n## What you don't do\n- …\n");

const PERMISSION_LABELS: Record<ManagedPermission, { name: string; desc: string }> = {
  edit: { name: t("Edit files"), desc: t("Create, change and delete notes and files.") },
  shell: { name: t("Run commands"), desc: t("Run commands in the terminal.") },
  webfetch: { name: t("Browse the web"), desc: t("Download web pages.") },
};

const EFFECT_LABELS: Array<[PermissionEffect, string]> = [
  ["", t("Default")],
  ["allow", t("Allow")],
  ["ask", t("Ask")],
  ["deny", t("Deny")],
];

const MODE_OPTIONS: Array<[AgentMode, string]> = [
  ["primary", t("In the chat selector")],
  ["subagent", t("Used by other agents")],
  ["all", t("Both")],
];

function entryKey(e: { name: string; source: AgentSource }): string {
  return `${e.source}:${e.name}`;
}

export class OpenCodeAgentsView extends ItemView {
  private store: AgentStore;
  private agents: AgentEntry[] = [];
  private models: ApiModel[] = [];
  private apiAvailable = true;
  private draft: Draft | null = null;
  private tab: Tab = "agents";
  private tabButtons: Record<Tab, HTMLButtonElement> | null = null;
  private toolsBody!: HTMLElement;
  private tools: ToolsPanel | null = null;
  private toolsLoaded = false;
  private agentsBody!: HTMLElement;
  private contextsBody!: HTMLElement;
  private contexts: ContextsPanel | null = null;
  private contextsLoaded = false;
  private loading = false;

  private statusEl!: HTMLElement;
  private listEl!: HTMLElement;
  private formEl!: HTMLElement;

  constructor(
    leaf: WorkspaceLeaf,
    private plugin: OpenCodePlugin,
  ) {
    super(leaf);
    this.store = new AgentStore(this.app);
  }

  getViewType(): string {
    return VIEW_TYPE_OPENCODE_AGENTS;
  }

  getDisplayText(): string {
    return t("OpenCode agents");
  }

  getIcon(): string {
    return "bot";
  }

  async onOpen(): Promise<void> {
    const root = this.contentEl;
    root.empty();
    root.addClass("opencode-agents");

    const header = root.createDiv({ cls: "opencode-agents-header" });
    const titleBox = header.createDiv();
    titleBox.createEl("h2", { text: t("OpenCode agents") });
    this.statusEl = titleBox.createDiv({ cls: "opencode-agents-status" });

    const tabs = header.createDiv({ cls: "opencode-agents-tabs" });
    const agentsTab = tabs.createEl("button", { text: t("Agents"), cls: "is-active" });
    const contextsTab = tabs.createEl("button", { text: t("Contexts") });
    const toolsTab = tabs.createEl("button", { text: t("Tools") });
    this.tabButtons = { agents: agentsTab, contexts: contextsTab, tools: toolsTab };
    agentsTab.addEventListener("click", () => void this.showTab("agents"));
    contextsTab.addEventListener("click", () => void this.showTab("contexts"));
    toolsTab.addEventListener("click", () => void this.showTab("tools"));

    const refresh = tabs.createEl("button", {
      cls: "clickable-icon",
      attr: { "aria-label": t("Reload") },
    });
    setIcon(refresh, "rotate-cw");
    refresh.addEventListener("click", () => {
      void (async () => {
        if (this.tab === "tools") {
          await this.tools?.load();
          return;
        }
        if (this.tab === "contexts") {
          if (this.contexts && (await this.contexts.confirmDiscard())) {
            await this.contexts.load();
          }
          return;
        }
        if (!(await this.confirmDiscard())) return;
        if (this.draft && !this.draft.saved) this.draft = null;
        else if (this.draft) this.draft.dirty = false;
        await this.reload();
      })();
    });

    this.agentsBody = root.createDiv({ cls: "opencode-agents-body" });
    this.listEl = this.agentsBody.createDiv({ cls: "opencode-agents-list" });
    this.formEl = this.agentsBody.createDiv({ cls: "opencode-agents-form" });

    this.contextsBody = root.createDiv({ cls: "opencode-agents-body is-hidden" });
    this.contexts = new ContextsPanel(
      this.app,
      this.plugin,
      this.contextsBody.createDiv({ cls: "opencode-agents-list" }),
      this.contextsBody.createDiv({ cls: "opencode-agents-form" }),
      () =>
        this.agents.map((a) => ({
          name: a.name,
          inChat: (a.api?.mode ?? "all") !== "subagent",
        })),
      (title, message, confirmText, danger) =>
        confirm(this.app, title, message, confirmText, danger),
    );

    this.toolsBody = root.createDiv({ cls: "opencode-agents-body is-tools is-hidden" });
    this.tools = new ToolsPanel(
      this.app,
      this.plugin,
      this.toolsBody,
      (title, message, confirmText, danger) =>
        confirm(this.app, title, message, confirmText, danger),
    );

    await this.reload();
  }

  /** Cambia de sección. Cada una conserva lo que se estaba editando. */
  async showTab(tab: Tab): Promise<void> {
    this.tab = tab;
    if (this.tabButtons) {
      for (const [k, b] of Object.entries(this.tabButtons)) b.toggleClass("is-active", k === tab);
    }
    this.agentsBody.toggleClass("is-hidden", tab !== "agents");
    this.contextsBody.toggleClass("is-hidden", tab !== "contexts");
    this.toolsBody.toggleClass("is-hidden", tab !== "tools");
    if (tab === "tools" && !this.toolsLoaded && this.tools) {
      this.toolsLoaded = true;
      await this.tools.load();
    }
    if (tab === "agents") void this.renderStack();
    if (tab === "contexts" && !this.contextsLoaded && this.contexts) {
      this.contextsLoaded = true;
      await this.contexts.load();
    }
  }

  async onClose(): Promise<void> {
    this.contentEl.empty();
  }

  // -------------------------------------------------------------------------
  // Datos
  // -------------------------------------------------------------------------

  /** OpenCode ya responde: completa la lista si antes no se pudo. No toca una ficha sin guardar. */
  async onConnected(): Promise<void> {
    if (!this.apiAvailable && !this.draft?.dirty) await this.reload();
  }

  async reload(selectKey?: string): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    this.statusEl.setText(t("Loading agents…"));
    try {
      const files = await this.store.list();
      const [apiAgents, models] = await Promise.all([
        this.plugin.acpClient.listAgents(files.map((f) => f.name)),
        this.plugin.acpClient.listModels(),
      ]);
      this.apiAvailable = apiAgents !== null;
      this.models = models;

      const byId = new Map((apiAgents ?? []).map((a) => [a.id, a]));
      const entries: AgentEntry[] = files.map((f) => ({
        name: f.name,
        source: f.source,
        api: byId.get(f.name) ?? null,
      }));
      const fileNames = new Set(files.map((f) => f.name));
      for (const a of apiAgents ?? []) {
        if (!a.hidden && !fileNames.has(a.id)) {
          entries.push({ name: a.id, source: "builtin", api: a });
        }
      }
      this.agents = entries;

      const vaultName = this.app.vault.getName();
      this.statusEl.setText(
        this.apiAvailable
          ? t("Connected to vault {0} · {1} agents · {2} models", vaultName, entries.length, models.length)
          : this.plugin.acpClient.notFound
            ? t("OpenCode wasn't found: only agents stored in files are shown. Open the chat to see how to install it.")
            : t("Couldn't reach OpenCode: only agents stored in files are shown (vault {0}).", vaultName),
      );
      this.statusEl.toggleClass("is-error", !this.apiAvailable);
    } catch (err) {
      this.statusEl.setText(
        t("Couldn't load agents: {0}", err instanceof Error ? err.message : String(err)),
      );
      this.statusEl.addClass("is-error");
    } finally {
      this.loading = false;
    }

    const key =
      selectKey ??
      (this.draft?.saved ? entryKey(this.draft.saved) : undefined);
    const target =
      (key && this.agents.find((a) => entryKey(a) === key)) ||
      (this.draft ? null : this.agents[0]);
    if (target) {
      await this.openAgent(target, true);
    } else {
      this.renderList();
      this.renderForm();
    }
  }

  private takenNames(): string[] {
    return this.agents.map((a) => a.name);
  }

  /** Abre un agente en la ficha. Pide confirmar si hay cambios sin guardar. */
  private async openAgent(entry: AgentEntry, force = false): Promise<void> {
    if (!force && !(await this.confirmDiscard())) return;

    if (entry.source === "builtin") {
      const a = entry.api;
      this.draft = {
        saved: entry,
        source: "builtin",
        originalText: null,
        form: {
          name: entry.name,
          description: a?.description ?? "",
          instructions: a?.system ?? "",
          model: a?.model ?? "",
          mode: a?.mode ?? "all",
          permissions: emptyPermissions(),
        },
        permissionsEditable: false,
        permissionRuleCount: 0,
        dirty: false,
      };
    } else {
      let text = "";
      try {
        text = await this.store.read(entry as AgentFileEntry);
      } catch (err) {
        new Notice(t("Couldn't read the agent: {0}", err instanceof Error ? err.message : String(err)));
      }
      const parsed = parseAgentFile(entry.name, text, parseYaml);
      this.draft = {
        saved: entry,
        source: entry.source,
        originalText: text,
        form: parsed.form,
        permissionsEditable: parsed.permissionsEditable,
        permissionRuleCount: parsed.permissionRuleCount,
        dirty: false,
      };
    }
    this.renderList();
    this.renderForm();
  }

  private async confirmDiscard(): Promise<boolean> {
    if (!this.draft?.dirty) return true;
    return confirm(
      this.app,
      t("Unsaved changes"),
      t("“{0}” has unsaved changes. Discard them?", this.draft.form.name),
      t("Discard"),
      true,
    );
  }

  private async newAgent(): Promise<void> {
    if (!(await this.confirmDiscard())) return;
    this.draft = {
      saved: null,
      source: "vault",
      originalText: null,
      form: {
        name: uniqueName(t("new-agent"), this.takenNames()),
        description: "",
        instructions: NEW_AGENT_TEMPLATE,
        model: "",
        mode: "primary",
        permissions: emptyPermissions(),
      },
      permissionsEditable: true,
      permissionRuleCount: 0,
      dirty: true,
    };
    this.renderList();
    this.renderForm();
  }

  private async duplicate(): Promise<void> {
    const d = this.draft;
    if (!d) return;
    if (!(await this.confirmDiscard())) return;
    const name = copyName(d.form.name, this.takenNames());
    const fromFile = d.source !== "builtin";
    this.draft = {
      saved: null,
      source: "vault",
      // Al duplicar un archivo se parte de su texto: se conservan comentarios
      // y permisos propios.
      originalText: fromFile ? d.originalText : null,
      form: { ...d.form, name, permissions: { ...d.form.permissions } },
      permissionsEditable: fromFile ? d.permissionsEditable : true,
      permissionRuleCount: fromFile ? d.permissionRuleCount : 0,
      dirty: true,
    };
    if (!fromFile && !d.form.instructions.trim()) {
      this.draft.form.instructions = NEW_AGENT_TEMPLATE;
    }
    this.renderList();
    this.renderForm();
  }

  private async save(): Promise<void> {
    const d = this.draft;
    if (!d || d.source === "builtin") return;
    const name = d.form.name.trim();
    const current = d.saved?.name ?? null;
    const error = validateAgentName(name, this.takenNames(), current);
    if (error) {
      new Notice(error);
      return;
    }
    if (!d.form.description.trim()) {
      new Notice(t("Write a description: OpenCode uses it to decide when to use the agent."));
      return;
    }
    const source = d.source;
    const target: AgentFileEntry = { name, source };
    try {
      if (d.saved && current !== name) {
        await this.store.rename({ name: current as string, source }, name);
        await writeLabels(renameInLabels(readLabels(), current as string, name));
      }
      const text = serializeAgentFile(
        d.originalText,
        { ...d.form, name },
        d.permissionsEditable,
      );
      await this.store.write(target, text);
      d.dirty = false;
      new Notice(t("Agent “{0}” saved. It applies from the next chat session.", name));
      this.draft = null;
      await this.reload(entryKey({ name, source }));
    } catch (err) {
      new Notice(t("Couldn't save: {0}", err instanceof Error ? err.message : String(err)));
    }
  }

  private async remove(): Promise<void> {
    const d = this.draft;
    if (!d?.saved || d.source === "builtin") return;
    const entry = d.saved as AgentFileEntry;
    const ok = await confirm(
      this.app,
      t("Delete agent"),
      t("Delete “{0}”? The file {1} will be moved to the trash.", entry.name, this.store.displayPath(entry)),
      t("Delete"),
      true,
    );
    if (!ok) return;
    try {
      await this.store.trash(entry);
      new Notice(t("Agent “{0}” deleted.", entry.name));
      this.draft = null;
      await this.reload();
    } catch (err) {
      new Notice(t("Couldn't delete: {0}", err instanceof Error ? err.message : String(err)));
    }
  }

  private async tryInChat(): Promise<void> {
    const d = this.draft;
    if (!d?.saved) return;
    if (d.dirty) {
      new Notice(t("Save your changes before trying it."));
      return;
    }
    const chat = await this.plugin.activateView();
    await chat?.enterDraft(d.saved.name);
  }

  private markDirty(): void {
    this.scheduleStack();
    if (!this.draft || this.draft.source === "builtin") return;
    if (!this.draft.dirty) {
      this.draft.dirty = true;
      this.updateActionButtons();
      this.renderList();
    }
  }

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  private renderList(): void {
    const el = this.listEl;
    el.empty();
    const top = el.createDiv({ cls: "opencode-agents-top" });
    const newBtn = top.createEl("button", { cls: "opencode-agents-new" });
    setIcon(newBtn.createSpan(), "plus");
    newBtn.createSpan({ text: t("New agent") });
    newBtn.addEventListener("click", () => void this.newAgent());
    const labelsBtn = top.createEl("button", {
      cls: "opencode-agents-new is-icon",
      attr: { "aria-label": t("Manage labels") },
    });
    setIcon(labelsBtn, "tags");
    labelsBtn.addEventListener("click", () => {
      new LabelsModal(this.app, () => {
        this.renderList();
        this.renderForm();
        this.plugin.getChatView()?.refreshSelectors();
      }).open();
    });

    const selectedKey = this.draft?.saved ? entryKey(this.draft.saved) : null;
    const sourceLabel: Record<AgentSource, string> = {
      vault: t("From the vault"),
      global: t("Global"),
      builtin: "OpenCode",
    };

    if (this.draft && !this.draft.saved) {
      const g = el.createDiv({ cls: "opencode-agents-group" });
      g.createDiv({ cls: "opencode-agents-group-title", text: t("Not saved") });
      this.renderListItem(g, this.draft.form.name, t("From the vault · not saved"), "vault", true, true);
    }

    // Agrupados por etiqueta (archivo global de etiquetas).
    for (const group of groupByLabel(this.agents, (a) => a.name, readLabels())) {
      const g = el.createDiv({ cls: "opencode-agents-group" });
      g.createDiv({ cls: "opencode-agents-group-title", text: group.label });
      for (const a of group.items) {
        const isSel = entryKey(a) === selectedKey;
        const mode = isSel && this.draft ? this.draft.form.mode : (a.api?.mode ?? "all");
        const sub =
          isSel && this.draft?.dirty
            ? t("Unsaved changes")
            : `${sourceLabel[a.source]} · ${modeLabel(mode)}`;
        const item = this.renderListItem(g, a.name, sub, a.source, isSel, false);
        item.setAttr(
          "title",
          a.source === "global" ? t("Global: available in every vault (~/.config/opencode/agents)") : "",
        );
        item.addEventListener("click", () => {
          if (!isSel) void this.openAgent(a);
        });
      }
    }
  }

  private renderListItem(
    parent: HTMLElement,
    name: string,
    sub: string,
    source: AgentSource,
    selected: boolean,
    unsaved: boolean,
  ): HTMLElement {
    const item = parent.createDiv({
      cls: `opencode-agents-item is-${source}${selected ? " is-selected" : ""}${unsaved ? " is-unsaved" : ""}`,
    });
    item.createDiv({ cls: "opencode-agents-avatar", text: (name[0] ?? "?").toUpperCase() });
    const text = item.createDiv({ cls: "opencode-agents-item-text" });
    text.createDiv({ cls: "opencode-agents-item-name", text: name });
    text.createDiv({ cls: "opencode-agents-item-sub", text: sub });
    return item;
  }

  private saveBtn: HTMLButtonElement | null = null;

  private updateActionButtons(): void {
    if (this.saveBtn && this.draft) {
      this.saveBtn.disabled = !this.draft.dirty;
    }
  }

  private stackEl: HTMLElement | null = null;
  private stackTimer: number | null = null;

  /** Recalcula la pila un momento después de escribir. */
  private scheduleStack(): void {
    if (this.stackTimer) window.clearTimeout(this.stackTimer);
    this.stackTimer = window.setTimeout(() => void this.renderStack(), 150);
  }

  /** Columna «Lo que recibe el modelo». */
  private async renderStack(): Promise<void> {
    const el = this.stackEl;
    const d = this.draft;
    if (!el || !d) return;
    const store = this.plugin.contextStore;
    const f = d.form;

    // Los contextos se asignan con el nombre guardado del agente.
    const agentId = d.saved?.name ?? null;
    const contexts = [];
    for (const file of agentId ? store.assignedTo(agentId) : []) {
      const info = await store.read(file);
      contexts.push({
        name: info.name,
        path: file.path,
        bytes: info.totalBytes,
        notes: info.notes.length,
        heavy: store.isHeavy(info.totalBytes),
      });
    }
    if (el !== this.stackEl || d !== this.draft) return;

    const chatModel = this.plugin.getChatView()?.getCurrentModel() ?? null;
    const model = f.model || chatModel;
    const rules = store.vaultRules();
    const builtinHidden = d.source === "builtin" && !f.instructions;
    const stack = buildContextStack({
      agentName: f.name,
      rulesBytes: rules ? rules.stat.size : null,
      rulesPath: rules?.path,
      agentBytes: builtinHidden ? null : utf8Bytes(f.instructions),
      agentFromFile: d.source !== "builtin",
      contexts,
      isSubagent: f.mode === "subagent",
      model,
      modelFromChat: !f.model && !!chatModel,
      contextWindow: this.models.find((m) => m.id === model)?.contextWindow ?? 0,
    });

    el.empty();
    el.createEl("h4", { text: t("What the model receives") });
    el.createDiv({
      cls: "opencode-agents-muted",
      text: t("When a session starts with {0}, in this order.", f.name || t("this agent")),
    });
    const list = el.createDiv({ cls: "opencode-stack" });
    const max = Math.max(1, ...stack.layers.map((l) => l.bytes ?? 0));
    for (const layer of stack.layers) {
      const item = list.createDiv({
        cls: `opencode-stack-layer is-${layer.kind}${layer.bytes === null ? " is-empty" : ""}${layer.heavy ? " is-heavy" : ""}`,
      });
      // Alto proporcional al peso, con un mínimo legible.
      if (layer.bytes) {
        item.style.minHeight = `${Math.round(44 + 90 * Math.sqrt(layer.bytes / max))}px`;
      }
      const name = item.createDiv({ cls: "opencode-stack-name", text: layer.label });
      if (layer.heavy) name.createSpan({ cls: "opencode-stack-heavy", text: ` (${t("large")})` });
      item.createDiv({ cls: "opencode-stack-detail", text: layer.detail });
      if (layer.path) {
        const path = layer.path;
        item.addClass("is-clickable");
        item.setAttr("title", layer.kind === "context" ? t("View context") : t("Open note"));
        item.addEventListener("click", () => {
          void (async () => {
            if (layer.kind === "context") {
              await this.showTab("contexts");
              await this.contexts?.load(path);
            } else {
              const file = store.getFile(path);
              if (file) await this.app.workspace.getLeaf("tab").openFile(file);
            }
          })();
        });
      }
    }
    if (agentId === null && d.source !== "builtin") {
      el.createDiv({
        cls: "opencode-agents-muted",
        text: t("You can assign contexts once the agent exists, from the Contexts section."),
      });
    }
    const bar = el.createDiv({ cls: "opencode-stack-bar" });
    const win = this.models.find((m) => m.id === model)?.contextWindow ?? 0;
    const fill = bar.createDiv({ cls: "opencode-stack-bar-fill" });
    fill.style.width = win > 0 ? `${Math.min(100, Math.max(0.5, (stack.totalTokens / win) * 100))}%` : "0";
    el.createDiv({ cls: "opencode-stack-total", text: stack.title });
    el.createDiv({ cls: "opencode-agents-muted", text: stack.detail });
  }

  private renderForm(): void {
    this.formEl.empty();
    this.stackEl = null;
    const grid = this.formEl.createDiv({ cls: "opencode-agents-form-grid" });
    const el = grid.createDiv({ cls: "opencode-agents-form-main" });
    if (this.draft) {
      this.stackEl = grid.createDiv({ cls: "opencode-stack-aside" });
      void this.renderStack();
    }
    this.saveBtn = null;
    const d = this.draft;
    if (!d) {
      el.createDiv({ cls: "opencode-agents-empty", text: t("Pick an agent from the list or create a new one.") });
      return;
    }
    const readOnly = d.source === "builtin";
    const f = d.form;

    // Cabecera: avatar, nombre y descripción
    const head = el.createDiv({ cls: "opencode-agents-head" });
    const avatar = head.createDiv({
      cls: `opencode-agents-avatar is-big is-${d.source}`,
      text: (f.name[0] ?? "?").toUpperCase(),
    });
    const headText = head.createDiv({ cls: "opencode-agents-head-text" });
    const nameInput = headText.createEl("input", {
      cls: "opencode-agents-name",
      attr: { type: "text", spellcheck: "false", "aria-label": t("Name") },
    });
    nameInput.value = f.name;
    nameInput.readOnly = readOnly;
    const nameError = headText.createDiv({ cls: "opencode-agents-error" });
    nameInput.addEventListener("input", () => {
      f.name = nameInput.value.trim();
      avatar.setText((f.name[0] ?? "?").toUpperCase());
      const err = validateAgentName(f.name, this.takenNames(), d.saved?.name ?? null);
      nameError.setText(err ?? "");
      this.markDirty();
    });

    const descInput = headText.createEl("textarea", {
      cls: "opencode-agents-desc",
      attr: {
        rows: "3",
        placeholder: t("What it does and when to use it. OpenCode reads this to decide when to call it."),
        "aria-label": t("Description"),
      },
    });
    descInput.value = f.description;
    descInput.readOnly = readOnly;
    descInput.addEventListener("input", () => {
      f.description = descInput.value;
      this.markDirty();
    });

    // Barra: dónde se guarda y acciones
    const bar = el.createDiv({ cls: "opencode-agents-bar" });
    const info = bar.createDiv({ cls: "opencode-agents-bar-info" });
    if (readOnly) {
      setIcon(info.createSpan(), "lock");
      info.createSpan({ text: t("Built into OpenCode, so it can't be edited. Duplicate it to get your own copy.") });
    } else {
      setIcon(info.createSpan(), "file-text");
      const where = d.saved
        ? this.store.displayPath(d.saved as AgentFileEntry)
        : `.opencode/agents/${f.name || "…"}.md`;
      info.createSpan({ text: d.saved ? t("Saved in ") : t("Will be saved in ") });
      info.createEl("code", { text: where });
      if (d.source === "global") {
        info.createSpan({ cls: "opencode-agents-muted", text: t(" (available in every vault)") });
      }
      if (d.saved) {
        const del = info.createEl("a", { cls: "opencode-agents-delete", text: t("Delete") });
        del.addEventListener("click", () => void this.remove());
      }
    }
    const actions = bar.createDiv({ cls: "opencode-agents-actions" });
    if (d.saved && f.mode !== "subagent") {
      const tryBtn = actions.createEl("button");
      setIcon(tryBtn.createSpan(), "play");
      tryBtn.createSpan({ text: t("Try in chat") });
      tryBtn.addEventListener("click", () => void this.tryInChat());
    }
    if (d.saved) {
      const dupBtn = actions.createEl("button", { cls: readOnly ? "mod-cta" : "" });
      setIcon(dupBtn.createSpan(), "copy");
      dupBtn.createSpan({ text: t("Duplicate") });
      dupBtn.addEventListener("click", () => void this.duplicate());
    }
    if (!readOnly) {
      this.saveBtn = actions.createEl("button", {
        cls: "mod-cta",
        text: d.saved ? t("Save changes") : t("Create agent"),
      });
      this.saveBtn.addEventListener("click", () => void this.save());
      this.updateActionButtons();
    }

    // Instrucciones
    const instr = this.section(el, t("Instructions"), t("What this agent does and how it works. This is the text below the file's properties."));
    const instrInput = instr.createEl("textarea", {
      cls: "opencode-agents-instructions",
      attr: { rows: "14", spellcheck: "false", "aria-label": t("Instructions") },
    });
    if (readOnly && !f.instructions) {
      instrInput.placeholder = t("This agent's instructions are built into OpenCode and can't be viewed here.");
    }
    instrInput.value = f.instructions;
    instrInput.readOnly = readOnly;
    instrInput.addEventListener("input", () => {
      f.instructions = instrInput.value;
      this.markDirty();
    });

    // Modelo y uso
    const use = this.section(el, t("Model and usage"));
    this.renderLabelField(use, d);
    const freeCount = this.models.filter((m) => m.free).length;
    const modelRow = this.field(
      use,
      t("Model"),
      this.models.length > 0
        ? t("Only the {0} models the server accepts right now are listed. {1} are free.", this.models.length, freeCount)
        : t("Couldn't load the list of OpenCode models."),
    );
    const modelSelect = modelRow.createEl("select", { cls: "dropdown opencode-agents-model" });
    modelSelect.createEl("option", { value: "", text: t("Whichever is selected in the chat") });
    if (f.model && !this.models.some((m) => m.id === f.model)) {
      modelSelect.createEl("option", { value: f.model, text: t("{0} (unavailable)", f.model) });
    }
    const freeGroup = modelSelect.createEl("optgroup", { attr: { label: t("Free") } });
    const paidGroup = modelSelect.createEl("optgroup", { attr: { label: t("Paid") } });
    for (const m of this.models) {
      (m.free ? freeGroup : paidGroup).createEl("option", { value: m.id, text: m.id });
    }
    if (freeGroup.childElementCount === 0) freeGroup.remove();
    if (paidGroup.childElementCount === 0) paidGroup.remove();
    modelSelect.value = f.model;
    modelSelect.disabled = readOnly;
    modelSelect.addEventListener("change", () => {
      f.model = modelSelect.value;
      this.markDirty();
    });

    const modeRow = this.field(
      use,
      t("Where it appears"),
      t("A subagent can't be picked in the chat: other agents call it."),
    );
    const seg = modeRow.createDiv({ cls: "opencode-agents-segmented" });
    for (const [value, label] of MODE_OPTIONS) {
      const b = seg.createEl("button", { text: label, cls: f.mode === value ? "is-active" : "" });
      b.disabled = readOnly;
      b.addEventListener("click", () => {
        if (f.mode === value) return;
        f.mode = value;
        seg.querySelectorAll("button").forEach((x) => x.removeClass("is-active"));
        b.addClass("is-active");
        this.markDirty();
      });
    }

    // Permisos
    const perms = this.section(
      el,
      t("Permissions"),
      t("“Default” keeps whatever OpenCode or your configuration decides. Changes apply from the next session."),
    );
    if (readOnly) {
      perms.createDiv({ cls: "opencode-agents-muted", text: t("This agent's permissions are built into OpenCode.") });
    } else if (!d.permissionsEditable) {
      const note = perms.createDiv({ cls: "opencode-agents-note" });
      setIcon(note.createSpan(), "shield");
      note.createSpan({
        text: t("This agent defines {0} permission rules of its own in its file. They are kept as they are, but you need to edit them in the file.", d.permissionRuleCount),
      });
    } else {
      for (const action of MANAGED_PERMISSIONS) {
        const row = this.field(perms, PERMISSION_LABELS[action].name, PERMISSION_LABELS[action].desc, true);
        const sel = row.createEl("select", { cls: "dropdown" });
        for (const [value, label] of EFFECT_LABELS) {
          sel.createEl("option", { value, text: label });
        }
        sel.value = f.permissions[action];
        sel.addEventListener("change", () => {
          f.permissions[action] = sel.value as PermissionEffect;
          this.markDirty();
        });
      }
    }
  }

  /** Campo «Etiqueta»: agrupa el agente en el selector del chat y en la lista. */
  private renderLabelField(parent: HTMLElement, d: Draft): void {
    const row = this.field(
      parent,
      t("Label"),
      t("Groups the agent in the chat selector and in this list. Shared by every vault."),
    );
    const name = d.saved?.name;
    if (!name) {
      row.createDiv({ cls: "opencode-agents-muted", text: t("You can set it once the agent exists.") });
      return;
    }
    const file = readLabels();
    const box = row.createDiv({ cls: "opencode-agents-label-box" });
    const listId = `opencode-labels-${Math.random().toString(36).slice(2)}`;
    const input = box.createEl("input", {
      attr: { type: "text", list: listId, placeholder: t("No label"), "aria-label": t("Label") },
    });
    input.value = resolveLabel(file, name);
    const datalist = box.createEl("datalist", { attr: { id: listId } });
    for (const l of allLabels(file)) datalist.createEl("option", { value: l });

    const apply = async (label: string | null) => {
      try {
        await writeLabels(setManualLabel(readLabels(), name, label));
        this.renderList();
        this.renderForm();
        this.plugin.getChatView()?.refreshSelectors();
      } catch (err) {
        new Notice(t("Couldn't save the label in {0}: {1}", labelsPath(), err instanceof Error ? err.message : String(err)));
      }
    };
    const commit = () => {
      const value = input.value.trim();
      if (value !== resolveLabel(readLabels(), name)) void apply(value);
    };
    input.addEventListener("change", commit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") input.blur();
    });
    if (hasManualLabel(file, name)) {
      const reset = box.createEl("a", { cls: "opencode-agents-reset", text: t("Reset") });
      reset.setAttr("title", t("Go back to the default label"));
      reset.addEventListener("click", () => void apply(null));
    }
  }

  private section(parent: HTMLElement, title: string, desc?: string): HTMLElement {
    const s = parent.createDiv({ cls: "opencode-agents-section" });
    s.createEl("h3", { text: title });
    if (desc) s.createDiv({ cls: "opencode-agents-muted", text: desc });
    return s;
  }

  private field(parent: HTMLElement, name: string, desc: string, inline = false): HTMLElement {
    const row = parent.createDiv({ cls: `opencode-agents-field${inline ? " is-inline" : ""}` });
    const text = row.createDiv({ cls: "opencode-agents-field-text" });
    text.createDiv({ cls: "opencode-agents-field-name", text: name });
    text.createDiv({ cls: "opencode-agents-muted", text: desc });
    return row.createDiv({ cls: "opencode-agents-field-control" });
  }
}
