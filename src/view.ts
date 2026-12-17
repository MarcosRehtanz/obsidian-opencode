import { existsSync, readFileSync } from "fs";
import {
  ItemView,
  MarkdownRenderer,
  MarkdownView,
  Menu,
  Notice,
  TFile,
  ViewStateResult,
  WorkspaceLeaf,
  setIcon,
} from "obsidian";
import { ChangesCard, renderProposedChanges } from "./changes-card";
import { ChangedFile, FileState, groupByFile } from "./changes-model";
import { ChatsModal } from "./chats-modal";
import { chatToMarkdown, forkTitle, openCodeMessageId } from "./chat-actions-model";
import { linkedNotes } from "./links-model";
import { friendlyError, isDefaultTitle, relativeTime, sessionTitle } from "./sessions-model";
import { renderSetupGuide } from "./setup-guide";
import { slashPath } from "./platform";
import {
  ComposerPopover,
  PopoverOption,
  TriggerMatch,
} from "./autocomplete";
import {
  applySessionUpdate,
  extractAvailableCommands,
  extractUsageInfo,
  formatTokenUsage,
} from "./chat-state";
import {
  FALLBACK_VISION_MODELS,
  pickVisionModel,
} from "./vision-models";
import { decideAgentModel } from "./opencode-api";
import { diffEntries, formatKB } from "./contexts-model";
import { NO_LABEL, groupByLabel } from "./labels-model";
import { readLabels } from "./labels-store";
import { buildPromptParts, formatAttachmentLabel } from "./context";
import { PromptQueue } from "./queue";
import type OpenCodePlugin from "./main";
import {
  createNoteFromMarkdown,
  insertMarkdownIntoActiveNote,
  toVaultRelativePath,
} from "./markdown-actions";
import {
  AcpAvailableCommand,
  AcpConfigOption,
  AcpConfigOptionsUpdate,
  AcpPermissionOption,
  AcpPermissionRequest,
  AcpSessionSummary,
  AcpSessionUpdate,
  ChatItem,
  ConnectionStatus,
  ContextAttachment,
  ToolCallEntry,
  UsageInfo,
} from "./types";
import { t } from "./i18n";

export const VIEW_TYPE_OPENCODE = "opencode-agents-chat-view";

interface RenderedMessageNode {
  kind: "message";
  rootEl: HTMLElement;
  headerEl: HTMLElement;
  thoughtDetailsEl: HTMLDetailsElement | null;
  thoughtBodyEl: HTMLElement | null;
  toolsEl: HTMLElement;
  bodyEl: HTMLElement;
  typingEl: HTMLElement | null;
  actionsEl: HTMLElement | null;
  lastThought: string;
  lastToolsSig: string;
  lastText: string;
  lastShowThoughts: boolean;
  lastShowTools: boolean;
}

interface RenderedStaticNode {
  kind: "permission" | "system" | "changes";
  rootEl: HTMLElement;
  sig: string;
}

type RenderedNode = RenderedMessageNode | RenderedStaticNode;

const QUICK_PROMPTS: Array<{
  id: string;
  icon: string;
  title: string;
  subtitle: string;
  action: "note" | "selection" | "prompt";
  prompt: string;
}> = [
  {
    id: "summarize",
    icon: "file-text",
    title: t("Summarize active note"),
    subtitle: t("Extracts key ideas and open points"),
    action: "note",
    prompt: t("Summarize the attached note as clear, actionable key points."),
  },
  {
    id: "links",
    icon: "link",
    title: t("Check links and format"),
    subtitle: t("Checks properties and [[wikilinks]]"),
    action: "note",
    prompt:
      t("Review the attached note against the conventions in AGENTS.md (properties, tags and links)."),
  },
  {
    id: "selection",
    icon: "scissors",
    title: t("Explain selection"),
    subtitle: t("Clarifies or improves the selected text"),
    action: "selection",
    prompt: t("Explain this passage clearly and suggest improvements if any apply."),
  },
  {
    id: "search",
    icon: "search",
    title: t("Explore the vault"),
    subtitle: t("Finds related notes by topic"),
    action: "prompt",
    prompt: t("Which notes in my vault are related to "),
  },
];

/** Contenido actual de un archivo, leído en el momento. */
function readFileState(path: string): FileState | undefined {
  try {
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  } catch {
    return undefined;
  }
}

function permissionTitle(files: ChangedFile[]): string {
  if (files.length === 0) return "";
  if (files.length > 1) return t("Change {0} files?", files.length);
  const name = (files[0].path.split("/").pop() ?? files[0].path).replace(/\.md$/, "");
  return files[0].status === "added" ? t("Create “{0}”?", name) : t("Edit “{0}”?", name);
}

/** OpenCode manda los nombres en inglés: los conocidos se muestran en el idioma del usuario. */
function permissionOptionLabel(opt: AcpPermissionOption): string {
  switch (opt.kind) {
    case "allow_once":
      return t("Allow once");
    case "allow_always":
      return t("Always allow");
    case "reject_once":
      return t("Reject");
    default:
      return opt.name;
  }
}

/** Máximo de notas enlazadas que se adjuntan de una vez. */
const MAX_LINKED_NOTES = 20;

export class OpenCodeChatView extends ItemView {
  private items: ChatItem[] = [];
  private attachments: ContextAttachment[] = [];
  private messageQueue = new PromptQueue();
  private currentSessionId: string | null = null;
  private sessions: AcpSessionSummary[] = [];
  private configOptions: AcpConfigOption[] = [];
  /** Modelo del usuario guardado al entrar a un agente con modelo propio. */
  private modelBeforeAgent: string | null = null;
  /** Sesión guardada en el estado del panel (se retoma al abrir). */
  private restoredSessionId: string | null = null;
  /** Hay un `session/new` en curso: se aceptan sus avisos aunque no haya id todavía. */
  private creatingSession = false;
  private connected = false;
  /** Agente y modelo elegidos en un chat nuevo antes de mandar el primer mensaje. */
  private pendingMode: string | null = null;
  private pendingModel: string | null = null;
  /** La versión de OpenCode no tiene instrucciones de sesión. */
  private contextsUnsupported = false;
  private contextRowEl!: HTMLElement;
  private availableCommands: AcpAvailableCommand[] = [];
  private usageInfo: UsageInfo | null = null;
  private isGenerating = false;
  /** Notas adjuntadas como enlazadas de otra: su etiqueta no ofrece sumar las suyas. */
  private attachedViaLinks = new Set<string>();
  private isReplayingHistory = false;
  private renderTimer: number | null = null;

  private renderedNodes = new Map<string, RenderedNode>();
  /** Cambios deshechos desde este panel. */
  private undoneChanges = new Set<string>();
  private emptyEl: HTMLElement | null = null;

  private statusPillEl!: HTMLElement;
  private statusDotEl!: HTMLElement;
  private statusTextEl!: HTMLElement;
  private usagePillEl!: HTMLElement;
  private sessionSelectEl!: HTMLSelectElement;
  private modeSelectEl!: HTMLSelectElement;
  private modelSelectEl!: HTMLSelectElement;
  private messagesEl!: HTMLElement;
  private queueEl!: HTMLElement;
  private attachmentsEl!: HTMLElement;
  private inputEl!: HTMLTextAreaElement;
  private stopBtnEl!: HTMLButtonElement;
  private sendBtnEl!: HTMLButtonElement;
  private popover!: ComposerPopover;

  constructor(
    leaf: WorkspaceLeaf,
    private plugin: OpenCodePlugin,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_OPENCODE;
  }

  getDisplayText(): string {
    if (!this.currentSessionId) return t("OpenCode · new chat");
    const s = this.sessions.find((x) => x.sessionId === this.currentSessionId);
    return `OpenCode · ${s ? sessionTitle(s) : "chat"}`;
  }

  getSessionId(): string | null {
    return this.currentSessionId;
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), sessionId: this.currentSessionId };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const s = state as { sessionId?: unknown } | null;
    if (s && typeof s.sessionId === "string" && s.sessionId !== this.currentSessionId) {
      this.restoredSessionId = s.sessionId;
      if (this.connected) await this.openSession(s.sessionId);
    }
    await super.setState(state, result);
  }

  /** Actualiza el título de la pestaña y guarda la sesión del panel. */
  private persistSession(): void {
    this.updateTitle();
    this.app.workspace.requestSaveLayout();
    if (this.currentSessionId && this.plugin.settings.lastSessionId !== this.currentSessionId) {
      this.plugin.settings.lastSessionId = this.currentSessionId;
      void this.plugin.saveSettings();
    }
  }

  getIcon(): string {
    return "bot";
  }

  async onOpen(): Promise<void> {
    const root = this.contentEl;
    root.empty();
    root.addClass("opencode-view");

    this.buildHeader(root);
    this.messagesEl = root.createDiv({ cls: "opencode-messages" });
    this.registerLinkHandler();
    this.buildComposer(root);

    this.updateStatusUI(this.plugin.acpClient.getStatus());
    this.updateUsageUI();
    this.syncMessagesDOM(true);

    if (this.plugin.settings.autoStart) {
      void this.connectAndInitSession();
    }
  }

  async onClose(): Promise<void> {
    if (this.renderTimer) {
      window.clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    this.renderedNodes.clear();
  }

  private buildHeader(root: HTMLElement): void {
    const header = root.createDiv({ cls: "opencode-header" });

    const topRow = header.createDiv({ cls: "opencode-header-top" });

    const brand = topRow.createDiv({ cls: "opencode-brand" });
    const brandIcon = brand.createSpan({ cls: "opencode-brand-icon" });
    setIcon(brandIcon, "bot");
    brand.createSpan({ cls: "opencode-brand-name", text: "OpenCode" });

    this.statusPillEl = brand.createDiv({ cls: "opencode-status-pill" });
    this.statusDotEl = this.statusPillEl.createSpan({
      cls: "opencode-status-dot",
    });
    this.statusTextEl = this.statusPillEl.createSpan({
      cls: "opencode-status-text",
      text: t("Stopped"),
    });

    const actions = topRow.createDiv({ cls: "opencode-header-actions" });

    this.usagePillEl = actions.createSpan({
      cls: "opencode-usage-pill is-hidden",
      attr: { title: t("Tokens used in the current context") },
    });

    const newBtn = actions.createEl("button", {
      cls: "clickable-icon opencode-icon-btn",
      attr: { "aria-label": t("New session") },
    });
    setIcon(newBtn, "plus");
    newBtn.addEventListener("click", () => {
      void this.enterDraft();
    });

    const chatsBtn = actions.createEl("button", {
      cls: "clickable-icon opencode-icon-btn",
      attr: { "aria-label": t("Chats: open, rename, delete") },
    });
    setIcon(chatsBtn, "messages-square");
    chatsBtn.addEventListener("click", () => {
      new ChatsModal(this.app, this.plugin, this).open();
    });

    const chatMenuBtn = actions.createEl("button", {
      cls: "clickable-icon opencode-icon-btn",
      attr: { "aria-label": t("Chat actions: fork, summarize") },
    });
    setIcon(chatMenuBtn, "git-branch");
    chatMenuBtn.addEventListener("click", (evt) => {
      const menu = new Menu();
      menu.addItem((item) =>
        item
          .setTitle(t("Fork chat"))
          .setIcon("git-branch")
          .setDisabled(!this.currentSessionId)
          .onClick(() => void this.forkChat()),
      );
      menu.addItem((item) =>
        item
          .setTitle(t("Summarize chat"))
          .setIcon("fold-vertical")
          .setDisabled(!this.currentSessionId)
          .onClick(() => void this.summarizeChat()),
      );
      menu.addItem((item) =>
        item
          .setTitle(t("Export chat as note"))
          .setIcon("file-output")
          .setDisabled(!this.items.some((i) => i.type === "message"))
          .onClick(() => void this.exportChat()),
      );
      menu.showAtMouseEvent(evt);
    });

    const splitBtn = actions.createEl("button", {
      cls: "clickable-icon opencode-icon-btn",
      attr: { "aria-label": t("Another chat in a new panel") },
    });
    setIcon(splitBtn, "copy-plus");
    splitBtn.addEventListener("click", () => {
      void this.plugin.openNewChat(this.leaf);
    });

    const agentsBtn = actions.createEl("button", {
      cls: "clickable-icon opencode-icon-btn",
      attr: { "aria-label": t("OpenCode agents") },
    });
    setIcon(agentsBtn, "settings");
    agentsBtn.addEventListener("click", () => {
      void this.plugin.activateAgentsView();
    });

    const restartBtn = actions.createEl("button", {
      cls: "clickable-icon opencode-icon-btn",
      attr: { "aria-label": t("Restart OpenCode") },
    });
    setIcon(restartBtn, "rotate-cw");
    restartBtn.addEventListener("click", () => {
      void this.restartAndConnect();
    });

    const sessionRow = header.createDiv({ cls: "opencode-session-row" });
    this.sessionSelectEl = sessionRow.createEl("select", {
      cls: "dropdown opencode-select-session",
      attr: { "aria-label": t("Session") },
    });
    this.sessionSelectEl.addEventListener("change", () => {
      const value = this.sessionSelectEl.value;
      if (value === "__new__") {
        void this.enterDraft();
      } else if (value && value !== this.currentSessionId) {
        void this.openSession(value);
      }
    });

    this.refreshSessionSelector();

    this.contextRowEl = header.createDiv({ cls: "opencode-context-row is-hidden" });
  }

  private buildComposer(root: HTMLElement): void {
    const footer = root.createDiv({ cls: "opencode-composer-wrap" });

    this.popover = new ComposerPopover(footer, (option, match) => {
      void this.applyAutocompleteSelection(option, match);
    });

    this.queueEl = footer.createDiv({ cls: "opencode-queue is-hidden" });

    const box = footer.createDiv({ cls: "opencode-composer-box" });
    this.attachmentsEl = box.createDiv({ cls: "opencode-attachments" });

    this.inputEl = box.createEl("textarea", {
      cls: "opencode-input",
      attr: {
        placeholder:
          t("Ask about your vault… (@ note, / command, Enter to send)"),
        rows: "2",
      },
    });

    this.inputEl.addEventListener("input", () => {
      this.autoResizeInput();
      this.updateAutocomplete();
    });

    this.inputEl.addEventListener("click", () => {
      this.updateAutocomplete();
    });

    this.inputEl.addEventListener("blur", () => {
      window.setTimeout(() => this.popover.close(), 120);
    });

    this.inputEl.addEventListener("keydown", (evt) => {
      if (this.popover.handleKeyDown(evt)) return;
      if (evt.key === "Enter" && !evt.shiftKey) {
        evt.preventDefault();
        void this.handleSubmit();
      }
    });

    this.inputEl.addEventListener("paste", (evt) => {
      const clipboardItems = evt.clipboardData?.items;
      if (!clipboardItems) return;
      const imageFiles: File[] = [];
      for (let i = 0; i < clipboardItems.length; i++) {
        const item = clipboardItems[i];
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) imageFiles.push(file);
        }
      }
      if (imageFiles.length > 0) {
        evt.preventDefault();
        for (const file of imageFiles) {
          void this.attachImageFile(file);
        }
      }
    });

    box.addEventListener("dragover", (evt) => {
      if (evt.dataTransfer?.types.includes("Files")) {
        evt.preventDefault();
        box.addClass("is-drag-over");
      }
    });

    box.addEventListener("dragleave", () => {
      box.removeClass("is-drag-over");
    });

    box.addEventListener("drop", (evt) => {
      box.removeClass("is-drag-over");
      const files = evt.dataTransfer?.files;
      if (!files || files.length === 0) return;
      const imageFiles = Array.from(files).filter((f) =>
        f.type.startsWith("image/"),
      );
      if (imageFiles.length > 0) {
        evt.preventDefault();
        for (const file of imageFiles) {
          void this.attachImageFile(file);
        }
      }
    });

    const toolbar = box.createDiv({ cls: "opencode-composer-toolbar" });
    const leftTools = toolbar.createDiv({ cls: "opencode-composer-left" });

    const addNoteBtn = leftTools.createEl("button", {
      cls: "opencode-pill-btn",
      attr: { "aria-label": t("Attach active note") },
    });
    setIcon(addNoteBtn.createSpan({ cls: "opencode-pill-icon" }), "file-text");
    addNoteBtn.createSpan({ text: t("Note") });
    addNoteBtn.addEventListener("click", () => {
      void this.attachActiveNote();
    });

    const addSelBtn = leftTools.createEl("button", {
      cls: "opencode-pill-btn",
      attr: { "aria-label": t("Attach current selection") },
    });
    setIcon(addSelBtn.createSpan({ cls: "opencode-pill-icon" }), "scissors");
    addSelBtn.createSpan({ text: t("Selection") });
    addSelBtn.addEventListener("click", () => {
      this.attachCurrentSelection();
    });

    this.modeSelectEl = leftTools.createEl("select", {
      cls: "opencode-pill-select opencode-select-mode",
      attr: { "aria-label": t("Mode") },
    });
    this.modeSelectEl.addEventListener("change", () => {
      void this.changeConfigOption("mode", this.modeSelectEl.value);
    });

    this.modelSelectEl = leftTools.createEl("select", {
      cls: "opencode-pill-select opencode-select-model",
      attr: { "aria-label": t("Model") },
    });
    this.modelSelectEl.addEventListener("change", () => {
      void this.changeConfigOption("model", this.modelSelectEl.value);
    });

    const rightActions = toolbar.createDiv({ cls: "opencode-composer-right" });

    this.stopBtnEl = rightActions.createEl("button", {
      cls: "opencode-stop-btn mod-warning is-hidden",
      attr: { "aria-label": t("Stop current reply") },
    });
    setIcon(this.stopBtnEl, "square");
    this.stopBtnEl.addEventListener("click", () => {
      this.handleStopCurrent();
    });

    this.sendBtnEl = rightActions.createEl("button", {
      cls: "opencode-send-btn mod-cta",
      attr: { "aria-label": t("Send message") },
    });
    setIcon(this.sendBtnEl, "arrow-up");
    this.sendBtnEl.addEventListener("click", () => {
      void this.handleSubmit();
    });

    this.refreshConfigSelectors();
    this.renderQueue();
    this.renderAttachments();
    this.autoResizeInput();
  }

  private autoResizeInput(): void {
    if (!this.inputEl) return;
    this.inputEl.setCssProps({ "--opencode-input-height": "auto" });
    const nextHeight = Math.min(Math.max(this.inputEl.scrollHeight, 44), 180);
    this.inputEl.setCssProps({ "--opencode-input-height": `${nextHeight}px` });
  }

  private updateAutocomplete(): void {
    if (!this.inputEl || !this.popover) return;
    const cursorPos = this.inputEl.selectionStart ?? this.inputEl.value.length;
    const files = this.app.vault.getMarkdownFiles();
    this.popover.update(
      this.inputEl.value,
      cursorPos,
      this.availableCommands,
      files,
    );
  }

  private async applyAutocompleteSelection(
    option: PopoverOption,
    match: TriggerMatch,
  ): Promise<void> {
    const val = this.inputEl.value;
    if (option.kind === "command" && option.command) {
      const replacement = `/${option.command.name} `;
      this.inputEl.value =
        val.slice(0, match.startOffset) + replacement + val.slice(match.endOffset);
      const pos = match.startOffset + replacement.length;
      this.inputEl.setSelectionRange(pos, pos);
    } else if (option.kind === "note" && option.file) {
      await this.attachFile(option.file);
      const before = val.slice(0, match.startOffset);
      const after = val.slice(match.endOffset).replace(/^\s+/, "");
      const joined = before && after ? `${before}${after}` : `${before}${after}`;
      this.inputEl.value = joined;
      this.inputEl.setSelectionRange(before.length, before.length);
    }
    this.autoResizeInput();
    this.inputEl.focus();
  }

  private registerLinkHandler(): void {
    this.messagesEl.addEventListener("click", (evt) => {
      const target = evt.target as HTMLElement | null;
      const link = target?.closest("a.internal-link") as HTMLAnchorElement | null;
      if (!link) return;
      evt.preventDefault();
      const href = link.getAttribute("data-href") || link.getAttribute("href");
      if (!href) return;
      const activeFile = this.app.workspace.getActiveFile();
      void this.app.workspace.openLinkText(
        href,
        activeFile?.path ?? "",
        evt.ctrlKey || evt.metaKey,
      );
    });
  }

  updateStatusUI(status: ConnectionStatus, detail?: string): void {
    if (!this.statusDotEl || !this.statusTextEl) return;
    this.statusDotEl.dataset.status = status;
    this.statusPillEl.dataset.status = status;
    const labels: Record<ConnectionStatus, string> = {
      stopped: t("Stopped"),
      starting: t("Connecting…"),
      connected: t("Connected"),
      error: this.plugin.acpClient.notFound ? t("Not found") : t("Error"),
    };
    this.statusTextEl.setText(labels[status]);
    if (detail && status === "error") {
      this.statusPillEl.setAttr("title", detail);
    } else {
      this.statusPillEl.removeAttribute("title");
    }
  }

  private updateUsageUI(): void {
    if (!this.usagePillEl) return;
    if (!this.usageInfo) {
      this.usagePillEl.addClass("is-hidden");
      return;
    }
    this.usagePillEl.removeClass("is-hidden");
    this.usagePillEl.setText(formatTokenUsage(this.usageInfo));
  }

  /** ¿Este panel atiende los avisos de esa sesión? */
  ownsSession(sessionId: string): boolean {
    if (!sessionId) return true;
    if (sessionId === this.currentSessionId) return true;
    return this.creatingSession && !this.currentSessionId;
  }

  handleAcpUpdate(sessionId: string, update: AcpSessionUpdate): void {
    if (!this.ownsSession(sessionId)) {
      return;
    }
    if (update.sessionUpdate === "config_options_update") {
      const cfg = update as AcpConfigOptionsUpdate;
      if (Array.isArray(cfg.configOptions)) {
        this.configOptions = cfg.configOptions;
        this.refreshConfigSelectors();
      }
      return;
    }

    const usage = extractUsageInfo(update);
    if (usage) {
      this.usageInfo = usage;
      if (!this.isReplayingHistory) this.updateUsageUI();
      return;
    }

    const cmds = extractAvailableCommands(update);
    if (cmds) {
      this.availableCommands = cmds;
      return;
    }

    // Al reabrir un chat no se lee: lo que hay ahora no es lo que había antes.
    const changed = applySessionUpdate(this.items, update, this.isReplayingHistory ? undefined : readFileState);
    if (changed && !this.isReplayingHistory) {
      this.scheduleRenderMessages();
    }
  }

  handlePermissionRequest(request: AcpPermissionRequest): void {
    this.items.push({
      type: "permission",
      id: `perm-${request.requestId}`,
      request,
    });
    this.syncMessagesDOM(true);
  }

  /**
   * Conecta y retoma un chat: el guardado en el panel o, si no, el último que
   * se usó en el vault (si no está abierto en otro panel). Si no hay, queda un
   * chat nuevo en borrador: la sesión se crea con el primer mensaje.
   */
  async connectAndInitSession(): Promise<void> {
    try {
      await this.plugin.acpClient.ensureStarted();
      this.connected = true;
      await this.refreshSessionList();
      if (this.currentSessionId) return;
      const candidates = [this.restoredSessionId, this.plugin.settings.lastSessionId];
      for (const id of candidates) {
        if (
          id &&
          this.sessions.some((s) => s.sessionId === id) &&
          !this.plugin.findChatViewBySession(id, this)
        ) {
          await this.switchSession(id);
          return;
        }
      }
      await this.enterDraft();
    } catch (err) {
      this.connected = false;
      if (!this.plugin.acpClient.notFound) {
        const msg = err instanceof Error ? err.message : String(err);
        this.pushSystemMessage(t("Couldn't start OpenCode: {0}", msg), true);
      } else if (this.items.length === 0) {
        // El chat vacío muestra cómo instalarlo.
        this.syncMessagesDOM(false);
      } else {
        this.pushSystemMessage(t("OpenCode wasn't found. Open a new chat to see how to install it."), true);
      }
    }
  }

  async restartAndConnect(): Promise<void> {
    const previous = this.currentSessionId;
    this.plugin.acpClient.stop();
    this.currentSessionId = null;
    this.restoredSessionId = previous;
    this.usageInfo = null;
    this.updateUsageUI();
    await this.connectAndInitSession();
  }

  /**
   * Chat nuevo en borrador: no crea la sesión todavía (se crea con el primer
   * mensaje), así abrir o tocar «+» no deja chats vacíos.
   */
  async enterDraft(agentId?: string): Promise<void> {
    this.currentSessionId = null;
    this.restoredSessionId = null;
    this.modelBeforeAgent = null;
    this.usageInfo = null;
    this.updateUsageUI();
    this.resetTimeline();
    this.pendingMode = agentId ?? null;
    // La lista de modelos puede tardar la primera vez: el panel no espera en blanco.
    this.syncMessagesDOM(true);
    const base = await this.plugin.getDraftConfigOptions();
    // Mientras cargaba se envió un mensaje o se abrió otro chat: ese manda.
    if (this.currentSessionId || this.creatingSession) return;
    this.configOptions = base.map((o) => ({ ...o, options: [...o.options] }));
    const modeOpt = this.configOptions.find((o) => o.id === "mode");
    const wanted = agentId ?? this.plugin.settings.defaultMode;
    if (modeOpt && wanted && modeOpt.options.some((o) => o.value === wanted)) {
      modeOpt.currentValue = wanted;
    } else if (agentId) {
      new Notice(t("OpenCode doesn't offer the agent “{0}” in the chat yet.", agentId));
    }
    this.pendingMode = modeOpt?.currentValue ?? null;
    this.pendingModel = null;
    this.refreshConfigSelectors();
    this.refreshSessionSelector();
    void this.refreshContextRow();
    this.syncMessagesDOM(true);
    this.persistSession();
  }

  /** Abre un chat; si ya está abierto en otro panel, muestra ese panel. */
  async openSession(sessionId: string): Promise<void> {
    const other = this.plugin.findChatViewBySession(sessionId, this);
    if (other) {
      await this.app.workspace.revealLeaf(other.leaf);
      this.refreshSessionSelector();
      return;
    }
    await this.switchSession(sessionId);
  }

  /** Vuelve a leer la lista de chats (por ejemplo, tras renombrar o borrar). */
  async reloadSessionList(): Promise<void> {
    await this.refreshSessionList();
    this.updateTitle();
  }

  /** Título de la pestaña y del encabezado del panel. */
  private updateTitle(): void {
    (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
    (this as unknown as { titleEl?: HTMLElement }).titleEl?.setText(this.getDisplayText());
  }

  /** El chat que muestra este panel se borró. */
  async onSessionDeleted(sessionId: string): Promise<void> {
    if (this.currentSessionId === sessionId) await this.enterDraft();
    else await this.refreshSessionList();
  }

  /** Abre una sesión nueva; con `agentId`, la arranca con ese agente. */
  async startNewSession(agentId?: string): Promise<void> {
    const pendingModel = this.pendingModel;
    agentId = agentId ?? this.pendingMode ?? undefined;
    this.creatingSession = true;
    try {
      const res = await this.plugin.acpClient.newSession();
      this.currentSessionId = res.sessionId;
      this.creatingSession = false;
      this.pendingMode = null;
      this.pendingModel = null;
      this.configOptions = res.configOptions ?? [];
      this.plugin.rememberConfigOptions(this.configOptions);
      this.modelBeforeAgent = null;
      this.usageInfo = null;
      this.updateUsageUI();
      this.resetTimeline();

      const modeOpt = this.configOptions.find((o) => o.id === "mode");
      let defaultMode = this.plugin.settings.defaultMode;
      if (agentId) {
        if (modeOpt?.options.some((o) => o.value === agentId)) {
          defaultMode = agentId;
        } else {
          new Notice(
            t("OpenCode doesn't offer the agent “{0}” in the chat yet. Check that it is saved and set to appear in the chat selector.", agentId),
          );
        }
      }
      if (modeOpt && defaultMode && modeOpt.currentValue !== defaultMode) {
        const updated = await this.plugin.acpClient.setConfigOption(
          res.sessionId,
          "mode",
          defaultMode,
        );
        this.configOptions = updated.configOptions ?? this.configOptions;
      }
      const currentMode = this.configOptions.find((o) => o.id === "mode")?.currentValue;
      if (currentMode) {
        await this.syncModelWithAgent(currentMode);
      }
      // El modelo elegido a mano en el borrador manda sobre el del agente.
      const modelOpt = this.configOptions.find((o) => o.id === "model");
      if (
        pendingModel &&
        modelOpt &&
        modelOpt.currentValue !== pendingModel &&
        modelOpt.options.some((o) => o.value === pendingModel)
      ) {
        const upd = await this.plugin.acpClient.setConfigOption(res.sessionId, "model", pendingModel);
        this.configOptions = upd.configOptions ?? this.configOptions;
        this.modelBeforeAgent = null;
      }
      if (currentMode) {
        await this.applyAgentContexts(currentMode);
      }

      this.refreshConfigSelectors();
      await this.refreshSessionList();
      this.syncMessagesDOM(true);
      this.persistSession();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.pushSystemMessage(t("Couldn't create the session: {0}", msg), true);
    } finally {
      this.creatingSession = false;
    }
  }

  async switchSession(sessionId: string): Promise<void> {
    try {
      this.currentSessionId = sessionId;
      this.modelBeforeAgent = null;
      this.usageInfo = null;
      this.updateUsageUI();
      this.resetTimeline();
      this.isReplayingHistory = true;

      this.restoredSessionId = null;
      const res = await this.plugin.acpClient.loadSession(sessionId);
      this.configOptions = res.configOptions ?? [];
      this.plugin.rememberConfigOptions(this.configOptions);
      this.refreshConfigSelectors();
      this.refreshSessionSelector();
      void this.refreshContextRow();
      this.persistSession();
      this.updateUsageUI();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.pushSystemMessage(t("Couldn't load the session: {0}", msg), true);
    } finally {
      this.isReplayingHistory = false;
      this.syncMessagesDOM(true);
    }
  }

  private resetTimeline(): void {
    this.items = [];
    this.messageQueue.clear();
    this.renderedNodes.clear();
    this.emptyEl = null;
    this.messagesEl?.empty();
    this.renderQueue();
  }

  private async refreshSessionList(): Promise<void> {
    try {
      this.sessions = await this.plugin.acpClient.listSessions();
      this.refreshSessionSelector();
      this.updateTitle();
    } catch {
      // Non-fatal before initialization completes.
    }
  }

  private refreshSessionSelector(): void {
    if (!this.sessionSelectEl) return;
    this.sessionSelectEl.empty();

    const newOpt = this.sessionSelectEl.createEl("option", {
      value: "__new__",
      text: t("+ New chat"),
    });
    if (!this.currentSessionId) {
      newOpt.selected = true;
    }

    if (
      this.currentSessionId &&
      !this.sessions.some((s) => s.sessionId === this.currentSessionId)
    ) {
      const opt = this.sessionSelectEl.createEl("option", {
        value: this.currentSessionId,
        text: t("Current chat"),
      });
      opt.selected = true;
    }

    for (const ses of this.sessions.slice(0, 25)) {
      const when = ses.updatedAt ? relativeTime(Date.parse(ses.updatedAt), Date.now()) : "";
      const label = `${sessionTitle(ses)}${when ? ` · ${when}` : ""}`;
      const opt = this.sessionSelectEl.createEl("option", {
        value: ses.sessionId,
        text: label,
      });
      if (ses.sessionId === this.currentSessionId) {
        opt.selected = true;
      }
    }
  }

  private refreshConfigSelectors(): void {
    this.populateSelect(this.modeSelectEl, "mode", t("Mode"));
    this.populateSelect(this.modelSelectEl, "model", t("Model"));
  }

  private populateSelect(
    selectEl: HTMLSelectElement | undefined,
    configId: string,
    fallbackLabel: string,
  ): void {
    if (!selectEl) return;
    selectEl.empty();
    const optGroup = this.configOptions.find((o) => o.id === configId);
    if (!optGroup) {
      selectEl.createEl("option", { value: "", text: fallbackLabel });
      selectEl.disabled = true;
      return;
    }
    selectEl.disabled = false;
    const addOption = (parent: HTMLElement, option: { value: string; name: string }) => {
      const shortName = option.name.replace(/^opencode(-go)?\//i, "");
      const el = parent.createEl("option", {
        value: option.value,
        text: shortName,
      });
      if (option.value === optGroup.currentValue) {
        el.selected = true;
      }
    };
    // Los agentes se agrupan por etiqueta (archivo global de etiquetas).
    const groups =
      configId === "mode" ? groupByLabel(optGroup.options, (o) => o.value, readLabels()) : [];
    if (groups.length > 1 || (groups.length === 1 && groups[0].label !== NO_LABEL)) {
      for (const g of groups) {
        const og = selectEl.createEl("optgroup", { attr: { label: g.label } });
        for (const option of g.items) addOption(og, option);
      }
    } else {
      for (const option of optGroup.options) addOption(selectEl, option);
    }
  }

  private async changeConfigOption(
    configId: string,
    value: string,
  ): Promise<void> {
    if (!value) return;
    if (!this.currentSessionId) {
      // Chat en borrador: se guarda la elección y se aplica al crear la sesión.
      const opt = this.configOptions.find((o) => o.id === configId);
      if (opt) opt.currentValue = value;
      if (configId === "mode") this.pendingMode = value;
      if (configId === "model") this.pendingModel = value;
      this.refreshConfigSelectors();
      return;
    }
    try {
      const res = await this.plugin.acpClient.setConfigOption(
        this.currentSessionId,
        configId,
        value,
      );
      if (res.configOptions) {
        this.configOptions = res.configOptions;
      }
      if (configId === "mode") {
        await this.syncModelWithAgent(value);
        await this.applyAgentContexts(value);
      } else if (configId === "model") {
        // Elección manual: manda sobre el modelo del agente.
        this.modelBeforeAgent = null;
      }
      this.refreshConfigSelectors();
    } catch (err) {
      this.refreshConfigSelectors();
      new Notice(
        t("Couldn't change {0}: {1}", configId, err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /**
   * ACP no cambia la opción `model` al cambiar de agente aunque el agente
   * declare uno propio, así que el selector mostraba el modelo anterior. Se
   * lee el modelo del agente por la API y se fija en la sesión; al volver a un
   * agente sin modelo se restaura el que había elegido el usuario.
   */
  private async syncModelWithAgent(agentId: string): Promise<void> {
    const sessionId = this.currentSessionId;
    const modelOpt = this.configOptions.find((o) => o.id === "model");
    if (!sessionId || !modelOpt) return;

    const agentModel = await this.plugin.acpClient.getAgentModel(agentId);
    if (sessionId !== this.currentSessionId) return;

    const decision = decideAgentModel({
      agentModel,
      currentModel: modelOpt.currentValue,
      savedModel: this.modelBeforeAgent,
      availableModels: modelOpt.options.map((o) => o.value),
    });
    this.modelBeforeAgent = decision.savedModel;

    if (decision.unavailable) {
      new Notice(
        t("The agent {0} uses {1}, which the server doesn't offer. Keeping the current model.", agentId, agentModel ?? ""),
      );
      return;
    }
    if (!decision.target) return;

    try {
      const updated = await this.plugin.acpClient.setConfigOption(
        sessionId,
        "model",
        decision.target,
      );
      if (updated.configOptions) {
        this.configOptions = updated.configOptions;
      }
    } catch (err) {
      new Notice(
        t("Couldn't apply the agent's model: {0}", err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /** Vuelve a dibujar los selectores (por ejemplo, tras cambiar etiquetas). */
  refreshSelectors(): void {
    this.refreshConfigSelectors();
  }

  /** Modelo elegido ahora en el chat, o `null` si no hay sesión. */
  getCurrentModel(): string | null {
    return this.configOptions.find((o) => o.id === "model")?.currentValue || null;
  }

  /** Pone un texto en el cuadro de mensaje (por ejemplo, `/init`). */
  setComposerText(text: string): void {
    if (!this.inputEl) return;
    this.inputEl.value = text;
    this.inputEl.dispatchEvent(new Event("input"));
    this.inputEl.focus();
  }

  /**
   * Deja en la sesión exactamente los contextos asignados al agente: quita
   * los del plugin que sobran y pone (o actualiza) los que corresponden.
   * Solo toca entradas propias (`obsidian-ctx-…`).
   */
  async applyAgentContexts(agentId: string): Promise<void> {
    const sessionId = this.currentSessionId;
    if (!sessionId || this.contextsUnsupported) {
      void this.refreshContextRow();
      return;
    }
    const client = this.plugin.acpClient;
    const store = this.plugin.contextStore;
    try {
      const existing = await client.listInstructionEntries(sessionId);
      if (existing === null) {
        this.contextsUnsupported = true;
        new Notice(
          t("This version of OpenCode doesn't accept session instructions, so contexts aren't sent."),
        );
        return;
      }
      const entries: Array<{ key: string; value: string }> = [];
      for (const file of store.assignedTo(agentId)) {
        entries.push(...(await store.buildEntries(file)).entries);
      }
      const diff = diffEntries(existing, entries.map((e) => e.key));
      for (const key of diff.remove) {
        await client.deleteInstructionEntry(sessionId, key);
      }
      for (const e of entries) {
        await client.putInstructionEntry(sessionId, e.key, e.value);
      }
    } catch (err) {
      new Notice(
        t("Couldn't load the contexts: {0}", err instanceof Error ? err.message : String(err)),
      );
    }
    if (sessionId === this.currentSessionId) await this.refreshContextRow();
  }

  /** Fila «Contexto:» con las reglas del vault y los contextos de la sesión. */
  private async refreshContextRow(): Promise<void> {
    const row = this.contextRowEl;
    if (!row) return;
    const store = this.plugin.contextStore;
    const chips: Array<{ label: string; title: string; path: string | null; heavy: boolean; rules?: boolean }> = [];

    const rules = store.vaultRules();
    if (rules) {
      chips.push({
        label: t("Vault rules"),
        title: t("{0} · loaded by OpenCode in every session", rules.path),
        path: rules.path,
        heavy: false,
        rules: true,
      });
    }
    const sessionId = this.currentSessionId;
    if (sessionId && !this.contextsUnsupported) {
      try {
        const keys = (await this.plugin.acpClient.listInstructionEntries(sessionId)) ?? [];
        if (sessionId !== this.currentSessionId) return;
        const seen = new Set<string>();
        for (const key of keys) {
          const file = store.fileForKey(key);
          if (!file || seen.has(file.path)) continue;
          seen.add(file.path);
          const info = await store.read(file);
          const heavy = store.isHeavy(info.totalBytes);
          chips.push({
            label: info.name,
            title: `${file.path} · ${formatKB(info.totalBytes)}${heavy ? ` (${t("large")})` : ""}`,
            path: file.path,
            heavy,
          });
        }
      } catch {
        // Sin conexión con el servicio: se muestran solo las reglas.
      }
    }

    row.empty();
    row.toggleClass("is-hidden", chips.length === 0);
    row.createSpan({ cls: "opencode-context-label", text: t("Context:") });
    for (const c of chips) {
      const chip = row.createEl("button", {
        cls: `opencode-context-chip${c.heavy ? " is-heavy" : ""}${c.rules ? " is-rules" : ""}`,
        text: c.label,
        attr: { title: c.title },
      });
      chip.addEventListener("click", () => {
        if (c.path) void this.app.workspace.openLinkText(c.path, "", "tab");
      });
    }
  }

  async attachActiveNote(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice(t("There is no active note."));
      return;
    }
    await this.attachFile(file);
    this.inputEl?.focus();
  }

  /** Adjunta la nota activa y las notas que enlaza. */
  async attachActiveNoteWithLinks(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice(t("There is no active note."));
      return;
    }
    await this.attachFile(file);
    await this.attachLinkedNotes(file.path);
    this.inputEl?.focus();
  }

  /** Suma las notas que enlaza `path`, hasta un máximo, y avisa cuántas y cuánto pesan. */
  private async attachLinkedNotes(path: string): Promise<void> {
    const { notes, total } = linkedNotes(this.app.metadataCache.resolvedLinks, path, MAX_LINKED_NOTES);
    if (total === 0) {
      new Notice(t("This note doesn't link to other notes."));
      return;
    }
    let bytes = 0;
    for (const notePath of notes) {
      const linked = this.app.vault.getFileByPath(notePath);
      if (!linked) continue;
      if (!this.attachments.some((a) => a.kind === "note" && a.filePath === notePath)) {
        this.attachedViaLinks.add(notePath);
      }
      await this.attachFile(linked);
      bytes += linked.stat.size;
    }
    const kb = formatKB(bytes);
    new Notice(
      total > notes.length
        ? t("Attached {0} of the {1} linked notes ({2}): the ones it links to most.", notes.length, total, kb)
        : t("Attached {0} linked notes ({1}).", notes.length, kb),
    );
  }

  /** Guarda la charla como una nota nueva. */
  private async exportChat(): Promise<void> {
    // OpenCode le pone nombre al chat después de la primera respuesta.
    await this.refreshSessionList();
    const current = this.sessions.find((s) => s.sessionId === this.currentSessionId);
    const title =
      current && !isDefaultTitle(current.title)
        ? sessionTitle(current)
        : `${t("OpenCode chat")} ${new Date().toISOString().slice(0, 10)}`;
    await createNoteFromMarkdown(this.app, chatToMarkdown(title, this.items, new Date()));
  }

  private async attachFile(file: TFile): Promise<void> {
    const content = this.plugin.settings.includeNoteContent
      ? await this.app.vault.cachedRead(file)
      : "";
    this.attachments = this.attachments.filter(
      (a) => !(a.kind === "note" && a.filePath === file.path),
    );
    this.attachments.push({
      id: `note-${file.path}`,
      kind: "note",
      filePath: file.path,
      content,
    });
    this.renderAttachments();
  }

  private findTargetMarkdownView(): MarkdownView | null {
    const direct = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (direct?.file) return direct;

    const activeFile = this.app.workspace.getActiveFile();
    const mdLeaves = this.app.workspace.getLeavesOfType("markdown");
    if (activeFile) {
      const matching = mdLeaves.find(
        (leaf) =>
          leaf.view instanceof MarkdownView &&
          leaf.view.file?.path === activeFile.path,
      );
      if (matching?.view instanceof MarkdownView) {
        return matching.view;
      }
    }

    const first = mdLeaves.find((leaf) => leaf.view instanceof MarkdownView);
    return first?.view instanceof MarkdownView ? first.view : null;
  }

  attachCurrentSelection(): void {
    const mdView = this.findTargetMarkdownView();
    if (!mdView || !mdView.file) {
      new Notice(t("Open a Markdown note to attach a selection."));
      return;
    }

    const editor = mdView.editor;
    const editorSelection = editor.getSelection();
    if (editorSelection.trim()) {
      const from = editor.getCursor("from");
      const to = editor.getCursor("to");
      this.attachments.push({
        id: `sel-${Date.now()}`,
        kind: "selection",
        filePath: mdView.file.path,
        content: editorSelection,
        startLine: from.line + 1,
        endLine: to.line + 1,
      });
      this.renderAttachments();
      this.inputEl?.focus();
      return;
    }

    // Fallback for Reading View where CodeMirror selection is empty
    const domSel = window.getSelection();
    const domText = domSel?.toString() ?? "";
    const anchorNode = domSel?.anchorNode ?? null;
    if (domText.trim() && anchorNode && mdView.contentEl.contains(anchorNode)) {
      this.attachments.push({
        id: `sel-${Date.now()}`,
        kind: "selection",
        filePath: mdView.file.path,
        content: domText,
      });
      this.renderAttachments();
      this.inputEl?.focus();
      return;
    }

    new Notice(
      t("Select some text in your note first, then press Selection."),
    );
  }

  private readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          resolve(reader.result);
        } else {
          reject(new Error(t("Couldn't read the image")));
        }
      };
      reader.onerror = () => reject(reader.error ?? new Error(t("Couldn't load the image")));
      reader.readAsDataURL(file);
    });
  }

  private async attachImageFile(file: File): Promise<void> {
    try {
      const dataUrl = await this.readFileAsDataUrl(file);
      const commaIdx = dataUrl.indexOf("base64,");
      if (commaIdx === -1) {
        new Notice(t("Unsupported image format."));
        return;
      }
      const base64Data = dataUrl.slice(commaIdx + "base64,".length);
      const mimeType = file.type || "image/png";
      const ext = mimeType.split("/")[1]?.split("+")[0] || "png";
      const displayName = file.name && file.name !== "image.png"
        ? file.name
        : t("image-{0}.{1}", this.attachments.filter((a) => a.kind === "image").length + 1, ext);

      this.attachments.push({
        id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: "image",
        filePath: displayName,
        mimeType,
        base64Data,
        dataUrl,
      });
      this.renderAttachments();
      this.inputEl?.focus();
      await this.ensureVisionModelSelected();
    } catch (err) {
      new Notice(
        t("Couldn't attach the image: {0}", err instanceof Error ? err.message : String(err)),
      );
    }
  }

  private async ensureVisionModelSelected(): Promise<void> {
    if (!this.currentSessionId) return;
    const modelOpt = this.configOptions.find((o) => o.id === "model");
    if (!modelOpt) return;

    const visionModels = await this.plugin.acpClient
      .listVisionModels()
      .catch(() => FALLBACK_VISION_MODELS);
    const availableValues = modelOpt.options.map((o) => o.value);
    const chosen = pickVisionModel(
      modelOpt.currentValue,
      availableValues,
      visionModels,
    );
    if (!chosen || !chosen.switched) return;

    try {
      const updated = await this.plugin.acpClient.setConfigOption(
        this.currentSessionId,
        "model",
        chosen.modelId,
      );
      if (updated.configOptions) {
        this.configOptions = updated.configOptions;
        this.refreshConfigSelectors();
      }
      new Notice(t("Switched to {0} (vision).", chosen.modelName));
    } catch (err) {
      new Notice(
        t("Couldn't switch to a vision model: {0}", err instanceof Error ? err.message : String(err)),
      );
    }
  }

  private renderAttachments(): void {
    if (!this.attachmentsEl) return;
    this.attachmentsEl.empty();
    this.attachmentsEl.toggleClass("is-empty", this.attachments.length === 0);

    for (const att of this.attachments) {
      const chip = this.attachmentsEl.createDiv({
        cls:
          att.kind === "image"
            ? "opencode-chip opencode-chip-image"
            : "opencode-chip",
      });

      if (att.kind === "image") {
        chip.createEl("img", {
          cls: "opencode-chip-thumb",
          attr: { src: att.dataUrl, alt: att.filePath },
        });
      } else {
        const iconEl = chip.createSpan({ cls: "opencode-chip-icon" });
        setIcon(iconEl, att.kind === "selection" ? "scissors" : "file-text");
      }

      chip.createSpan({
        cls: "opencode-chip-label",
        text: formatAttachmentLabel(att, true),
        attr: { title: att.filePath },
      });

      const linked =
        att.kind === "note" && !this.attachedViaLinks.has(att.filePath)
          ? linkedNotes(this.app.metadataCache.resolvedLinks, att.filePath, MAX_LINKED_NOTES)
          : { notes: [], total: 0 };
      const linkCount = linked.total;
      const attached = new Set(this.attachments.filter((a) => a.kind === "note").map((a) => a.filePath));
      if (linked.notes.some((n) => !attached.has(n))) {
        const linksBtn = chip.createEl("button", {
          cls: "opencode-chip-links",
          text: t("+ linked ({0})", linkCount),
          attr: { "aria-label": t("Also attach the notes it links to") },
        });
        linksBtn.addEventListener("click", () => void this.attachLinkedNotes(att.filePath));
      }

      const removeBtn = chip.createEl("button", {
        cls: "opencode-chip-remove",
        attr: { "aria-label": t("Remove attachment") },
      });
      setIcon(removeBtn, "x");
      removeBtn.addEventListener("click", () => {
        this.attachments = this.attachments.filter((a) => a.id !== att.id);
        this.attachedViaLinks.delete(att.filePath);
        this.renderAttachments();
      });
    }
  }

  private async runQuickPrompt(item: (typeof QUICK_PROMPTS)[number]): Promise<void> {
    if (item.action === "note") {
      await this.attachActiveNote();
      if (this.attachments.length === 0) return;
      this.inputEl.value = item.prompt;
      this.autoResizeInput();
      await this.handleSubmit();
    } else if (item.action === "selection") {
      this.attachCurrentSelection();
      if (this.attachments.length === 0) return;
      this.inputEl.value = item.prompt;
      this.autoResizeInput();
      await this.handleSubmit();
    } else {
      this.inputEl.value = item.prompt;
      this.autoResizeInput();
      this.inputEl.focus();
    }
  }

  private renderQueue(): void {
    if (!this.queueEl) return;
    this.queueEl.empty();
    if (this.messageQueue.length === 0) {
      this.queueEl.addClass("is-hidden");
      return;
    }
    this.queueEl.removeClass("is-hidden");

    const header = this.queueEl.createDiv({ cls: "opencode-queue-header" });
    header.createSpan({
      cls: "opencode-queue-title",
      text: t("Queued ({0})", this.messageQueue.length),
    });
    const clearBtn = header.createEl("button", {
      cls: "opencode-queue-clear",
      text: t("Clear"),
    });
    clearBtn.addEventListener("click", () => {
      this.messageQueue.clear();
      this.renderQueue();
    });

    for (const q of this.messageQueue.all()) {
      const row = this.queueEl.createDiv({ cls: "opencode-queue-item" });
      const previewText =
        q.text || `(${q.attachments.length} adjunto${q.attachments.length > 1 ? "s" : ""})`;
      row.createSpan({
        cls: "opencode-queue-text",
        text: previewText,
        attr: { title: previewText },
      });
      const removeBtn = row.createEl("button", {
        cls: "opencode-chip-remove",
        attr: { "aria-label": t("Remove from queue") },
      });
      setIcon(removeBtn, "x");
      removeBtn.addEventListener("click", () => {
        this.messageQueue.remove(q.id);
        this.renderQueue();
      });
    }
  }

  private handleStopCurrent(): void {
    if (this.isGenerating && this.currentSessionId) {
      this.plugin.acpClient.cancel(this.currentSessionId);
    }
  }

  private async handleSubmit(): Promise<void> {
    const text = this.inputEl.value.trim();
    if (!text && this.attachments.length === 0) return;

    if (!this.currentSessionId) {
      if (!this.connected) await this.connectAndInitSession();
      if (!this.connected) return;
      if (!this.currentSessionId) await this.startNewSession();
      if (!this.currentSessionId) return;
    }

    const attachmentsToSend = [...this.attachments];

    if (this.isGenerating) {
      this.messageQueue.enqueue(
        this.currentSessionId,
        text,
        attachmentsToSend,
      );
      this.inputEl.value = "";
      this.autoResizeInput();
      this.popover.close();
      this.attachments = [];
    this.attachedViaLinks.clear();
      this.attachedViaLinks.clear();
      this.renderAttachments();
      this.renderQueue();
      return;
    }

    this.inputEl.value = "";
    this.autoResizeInput();
    this.popover.close();
    this.attachments = [];
    this.attachedViaLinks.clear();
    this.renderAttachments();

    await this.executePromptTurn(this.currentSessionId, text, attachmentsToSend);
  }

  private async executePromptTurn(
    sessionId: string,
    text: string,
    sentAttachments: ContextAttachment[],
  ): Promise<void> {
    if (sentAttachments.some((a) => a.kind === "image")) {
      await this.ensureVisionModelSelected();
    }

    const parts = buildPromptParts(
      text,
      sentAttachments,
      this.plugin.settings.includeNoteContent,
    );

    this.items.push({
      type: "message",
      id: `local-user-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      role: "user",
      text: text || t("(Attached context)"),
      thought: "",
      attachments: sentAttachments,
      toolCalls: [],
    });

    this.setGenerating(true);
    this.syncMessagesDOM(true);

    try {
      await this.plugin.acpClient.prompt(sessionId, parts);
      await this.refreshSessionList();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const friendly = friendlyError(msg);
      this.pushSystemMessage(friendly ?? t("OpenCode error: {0}", msg), true);
      // El mensaje que falló vuelve al cuadro para reenviarlo sin reescribirlo.
      if (this.inputEl && !this.inputEl.value.trim() && text) {
        this.inputEl.value = text;
        this.autoResizeInput();
      }
    } finally {
      this.setGenerating(false);
      this.syncMessagesDOM(true);

      this.runNextQueued(sessionId);
    }
  }

  private setGenerating(generating: boolean): void {
    this.isGenerating = generating;
    if (this.stopBtnEl) {
      this.stopBtnEl.toggleClass("is-hidden", !generating);
    }
    if (!this.sendBtnEl) return;
    this.sendBtnEl.empty();
    setIcon(this.sendBtnEl, generating ? "list-plus" : "arrow-up");
    this.sendBtnEl.setAttr(
      "aria-label",
      generating ? t("Add to queue") : t("Send message"),
    );
  }

  /**
   * Abre en este panel una copia del chat. Con `beforeItemId`, la copia llega
   * hasta justo antes de ese mensaje; con `edit`, ese mensaje vuelve al cuadro
   * para cambiarlo y reenviarlo. El chat original no cambia.
   */
  private async forkChat(beforeItemId?: string, edit = false): Promise<void> {
    const sessionId = this.currentSessionId;
    if (!sessionId) return;
    if (this.isGenerating) {
      new Notice(t("Wait for the reply to finish, or stop it, before forking the chat."));
      return;
    }
    const message = beforeItemId
      ? this.items.find(
          (i): i is Extract<ChatItem, { type: "message" }> => i.type === "message" && i.id === beforeItemId,
        )
      : undefined;
    try {
      let before: string | undefined;
      if (beforeItemId) {
        const ids = await this.plugin.acpClient.listUserMessageIds(sessionId);
        before = openCodeMessageId(this.items, beforeItemId, ids) ?? undefined;
        if (!before) {
          new Notice(t("Couldn't find this message in OpenCode. Reopen the chat and try again."));
          return;
        }
      }
      const forkId = await this.plugin.acpClient.forkSession(sessionId, before);
      const original = this.sessions.find((s) => s.sessionId === sessionId)?.title;
      const title = isDefaultTitle(original) ? null : forkTitle(original, this.sessions.map((s) => s.title ?? ""));
      if (title) await this.plugin.acpClient.renameSession(forkId, title).catch(() => undefined);
      await this.switchSession(forkId);
      await this.refreshSessionList();
      this.pushSystemMessage(
        beforeItemId ? t("This is a copy of the chat up to the message you chose. The original didn't change.") : t("This is a copy of the chat. The original didn't change."),
      );
      if (edit && message) {
        this.inputEl.value = message.text;
        this.attachments = (message.attachments ?? []).slice();
        this.renderAttachments();
        this.autoResizeInput();
        this.inputEl.focus();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.pushSystemMessage(t("Couldn't fork the chat: {0}", msg), true);
    }
  }

  /** Resume la charla para liberar la ventana de contexto. */
  private async summarizeChat(): Promise<void> {
    const sessionId = this.currentSessionId;
    if (!sessionId) return;
    if (this.isGenerating) {
      new Notice(t("Wait for the reply to finish, or stop it, before summarizing the chat."));
      return;
    }
    // Mientras se resume, lo que se escriba queda en la cola: un mensaje nuevo cortaría el resumen.
    this.setGenerating(true);
    this.pushSystemMessage(t("Summarizing the chat…"));
    try {
      await this.plugin.acpClient.compactSession(sessionId);
      this.usageInfo = null;
      this.updateUsageUI();
      this.pushSystemMessage(
        t("Chat summarized. The agent keeps the summary instead of the whole conversation, which is still saved and shown here."),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.pushSystemMessage(t("Couldn't summarize the chat: {0}", msg), true);
    } finally {
      this.setGenerating(false);
      this.runNextQueued(sessionId);
    }
  }

  private runNextQueued(sessionId: string): void {
    if (this.currentSessionId !== sessionId || this.messageQueue.length === 0) return;
    const next = this.messageQueue.shiftForSession(sessionId);
    this.renderQueue();
    if (next) void this.executePromptTurn(next.sessionId, next.text, next.attachments);
  }

  private pushSystemMessage(text: string, isError = false): void {
    this.items.push({
      type: "system",
      id: `sys-${Date.now()}`,
      text,
      isError,
    });
    this.syncMessagesDOM(true);
  }

  private scheduleRenderMessages(): void {
    if (this.renderTimer) return;
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      this.syncMessagesDOM(false);
    }, 65);
  }

  refreshView(): void {
    this.syncMessagesDOM(false);
  }

  private isNearBottom(): boolean {
    if (!this.messagesEl) return true;
    const distance =
      this.messagesEl.scrollHeight -
      this.messagesEl.scrollTop -
      this.messagesEl.clientHeight;
    return distance < 140;
  }

  private syncMessagesDOM(forceScroll: boolean): void {
    if (!this.messagesEl) return;
    const shouldScroll = forceScroll || this.isNearBottom();

    if (this.items.length === 0) {
      this.renderedNodes.clear();
      this.messagesEl.empty();
      this.renderEmptyState();
      return;
    }

    if (this.emptyEl) {
      this.emptyEl.remove();
      this.emptyEl = null;
    }

    const activeSourcePath = this.app.workspace.getActiveFile()?.path ?? "";
    const lastItem = this.items[this.items.length - 1];

    let turn: ToolCallEntry[] = [];
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (item.type === "message") {
        if (item.role === "user") {
          this.syncChangesItem(turn);
          turn = [];
        }
        turn.push(...item.toolCalls);
      }
      if (item.type === "system") {
        this.syncSystemItem(item);
      } else if (item.type === "permission") {
        this.syncPermissionItem(item);
      } else {
        const prev = i > 0 ? this.items[i - 1] : null;
        const next = i < this.items.length - 1 ? this.items[i + 1] : null;
        const isContinuation =
          item.role === "assistant" &&
          prev?.type === "message" &&
          prev.role === "assistant";
        const isTurnEnd =
          item.role === "assistant" &&
          !(next?.type === "message" && next.role === "assistant");
        const isActiveStreaming =
          this.isGenerating && lastItem.id === item.id && item.role === "assistant";
        this.syncMessageItem(
          item,
          activeSourcePath,
          isActiveStreaming,
          isContinuation,
          isTurnEnd,
        );
      }
    }
    if (!this.isGenerating) this.syncChangesItem(turn);

    if (shouldScroll) {
      this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
    }
  }

  /** Tarjeta con los archivos que cambió una respuesta, cuando ya terminó. */
  private syncChangesItem(toolCalls: ToolCallEntry[]): void {
    const changes = toolCalls.flatMap((tc) => tc.changes ?? []);
    if (changes.length === 0) return;
    const id = `changes-${toolCalls[0].toolCallId}`;
    if (this.renderedNodes.has(id)) return;
    const base = this.plugin.getVaultBasePath();
    const files = groupByFile(changes, (p) => toVaultRelativePath(p, base) ?? p);
    const rootEl = this.messagesEl.createDiv({ cls: "opencode-changes" });
    new ChangesCard(
      this.app,
      rootEl,
      files,
      (p) => toVaultRelativePath(p, base) !== null && !p.split("/").includes(".."),
      this.undoneChanges,
      id,
    );
    this.renderedNodes.set(id, { kind: "changes", rootEl, sig: "" });
  }

  private renderEmptyState(): void {
    if (this.plugin.acpClient.notFound) {
      renderSetupGuide(this.messagesEl, {
        customPath: this.plugin.acpClient.customPath,
        onRetry: async () => {
          await this.connectAndInitSession();
          return this.connected;
        },
        onOpenSettings: () => this.plugin.openSettings(),
      });
      return;
    }
    const empty = this.messagesEl.createDiv({ cls: "opencode-empty" });
    this.emptyEl = empty;

    const badge = empty.createDiv({ cls: "opencode-empty-badge" });
    setIcon(badge, "bot");

    empty.createEl("h4", {
      cls: "opencode-empty-title",
      text: t("OpenCode in your vault"),
    });
    empty.createEl("p", {
      cls: "opencode-empty-subtitle",
      text: t("Working on {0}. Pick an action or type your question.", this.app.vault.getName()),
    });

    const grid = empty.createDiv({ cls: "opencode-quick-grid" });
    for (const qp of QUICK_PROMPTS) {
      const card = grid.createEl("button", { cls: "opencode-quick-card" });
      const iconWrap = card.createSpan({ cls: "opencode-quick-icon" });
      setIcon(iconWrap, qp.icon);
      const copy = card.createDiv({ cls: "opencode-quick-copy" });
      copy.createDiv({ cls: "opencode-quick-title", text: qp.title });
      copy.createDiv({ cls: "opencode-quick-sub", text: qp.subtitle });
      card.addEventListener("click", () => {
        void this.runQuickPrompt(qp);
      });
    }
  }

  private syncSystemItem(item: Extract<ChatItem, { type: "system" }>): void {
    if (this.renderedNodes.has(item.id)) return;
    const rootEl = this.messagesEl.createDiv({
      cls: `opencode-msg-system ${item.isError ? "is-error" : ""}`,
    });
    const icon = rootEl.createSpan({ cls: "opencode-system-icon" });
    setIcon(icon, item.isError ? "alert-circle" : "info");
    rootEl.createSpan({ text: item.text });
    this.renderedNodes.set(item.id, { kind: "system", rootEl, sig: item.text });
  }

  private syncPermissionItem(
    item: Extract<ChatItem, { type: "permission" }>,
  ): void {
    const sig = item.resolvedLabel ?? "__pending__";
    const existing = this.renderedNodes.get(item.id);
    if (existing && existing.kind === "permission" && existing.sig === sig) {
      return;
    }

    const rootEl =
      existing?.rootEl ??
      this.messagesEl.createDiv({ cls: "opencode-permission-card" });
    rootEl.empty();

    const base = this.plugin.getVaultBasePath();
    const files = groupByFile(item.request.changes ?? [], (p) => toVaultRelativePath(p, base) ?? p);

    const header = rootEl.createDiv({ cls: "opencode-permission-header" });
    setIcon(header.createSpan({ cls: "opencode-permission-icon" }), "shield-alert");
    header.createSpan({
      cls: "opencode-permission-title",
      text: permissionTitle(files) || item.request.title || t("Permission requested"),
    });

    if (item.request.description) {
      rootEl.createDiv({
        cls: "opencode-permission-desc",
        text: item.request.description,
      });
    }

    if (item.resolvedLabel) {
      rootEl.createDiv({
        cls: "opencode-permission-resolved",
        text: t("Answered: {0}", item.resolvedLabel),
      });
    } else {
      renderProposedChanges(rootEl, files);
      const btnRow = rootEl.createDiv({ cls: "opencode-permission-actions" });
      item.request.options.forEach((opt, idx) => {
        const btn = btnRow.createEl("button", {
          cls: idx === 0 ? "opencode-perm-btn mod-cta" : "opencode-perm-btn",
          text: permissionOptionLabel(opt),
        });
        btn.addEventListener("click", () => {
          this.plugin.acpClient.respondPermission(
            item.request.requestId,
            opt.optionId,
          );
          item.resolvedLabel = permissionOptionLabel(opt);
          this.syncMessagesDOM(true);
        });
      });

      const cancelBtn = btnRow.createEl("button", {
        cls: "opencode-perm-btn opencode-perm-cancel",
        text: t("Cancel"),
      });
      cancelBtn.addEventListener("click", () => {
        this.plugin.acpClient.respondPermission(item.request.requestId, null);
        item.resolvedLabel = t("Canceled");
        this.syncMessagesDOM(true);
      });
    }

    this.renderedNodes.set(item.id, { kind: "permission", rootEl, sig });
  }

  private syncMessageItem(
    item: Extract<ChatItem, { type: "message" }>,
    activeSourcePath: string,
    isActiveStreaming: boolean,
    isContinuation: boolean,
    isTurnEnd: boolean,
  ): void {
    let entry = this.renderedNodes.get(item.id);
    if (!entry || entry.kind !== "message") {
      entry = this.createMessageNode(item);
      this.renderedNodes.set(item.id, entry);
    }

    if (item.role === "assistant") {
      entry.rootEl.toggleClass("is-continuation", isContinuation);
      entry.rootEl.toggleClass("is-turn-end", isTurnEnd);
      entry.headerEl.toggleClass(
        "is-hidden",
        isContinuation && item.text.trim().length === 0,
      );
    }

    const showThoughts = this.plugin.settings.showThoughts;
    const showTools = this.plugin.settings.showToolCalls;

    // 1. Thought accordion (preserve open/closed state)
    if (showThoughts && item.thought.trim().length > 0) {
      if (!entry.thoughtDetailsEl) {
        entry.thoughtDetailsEl = entry.rootEl.createEl("details", {
          cls: "opencode-thought",
        });
        const summary = entry.thoughtDetailsEl.createEl("summary");
        setIcon(summary.createSpan({ cls: "opencode-thought-icon" }), "sparkles");
        summary.createSpan({ text: t("Reasoning") });
        entry.thoughtBodyEl = entry.thoughtDetailsEl.createDiv({
          cls: "opencode-thought-body",
        });
        entry.rootEl.insertBefore(entry.thoughtDetailsEl, entry.toolsEl);
      }
      if (entry.lastThought !== item.thought && entry.thoughtBodyEl) {
        entry.thoughtBodyEl.setText(item.thought);
        entry.lastThought = item.thought;
      }
    } else if (entry.thoughtDetailsEl) {
      entry.thoughtDetailsEl.remove();
      entry.thoughtDetailsEl = null;
      entry.thoughtBodyEl = null;
      entry.lastThought = "";
    }

    // 2. Tool calls (preserve open tool details by toolCallId)
    const toolsSig = showTools ? this.computeToolsSig(item.toolCalls) : "hidden";
    if (entry.lastToolsSig !== toolsSig || entry.lastShowTools !== showTools) {
      this.updateToolCallsDOM(entry.toolsEl, showTools ? item.toolCalls : []);
      entry.lastToolsSig = toolsSig;
      entry.lastShowTools = showTools;
    }

    // 3. Markdown body
    if (entry.lastText !== item.text) {
      entry.bodyEl.empty();
      if (item.text.trim().length > 0) {
        if (item.role === "assistant") {
          void MarkdownRenderer.render(
            this.app,
            item.text,
            entry.bodyEl,
            activeSourcePath,
            this,
          );
        } else {
          entry.bodyEl.setText(item.text);
        }
      }
      entry.lastText = item.text;
    }

    // 4. Streaming typing indicator & assistant hover actions
    if (item.role === "assistant") {
      const showTyping = isActiveStreaming && item.text.trim().length === 0;
      if (showTyping && !entry.typingEl) {
        entry.typingEl = entry.rootEl.createDiv({ cls: "opencode-typing" });
        entry.typingEl.createSpan();
        entry.typingEl.createSpan();
        entry.typingEl.createSpan();
      } else if (!showTyping && entry.typingEl) {
        entry.typingEl.remove();
        entry.typingEl = null;
      }

      if (entry.actionsEl) {
        entry.actionsEl.toggleClass(
          "is-hidden",
          item.text.trim().length === 0 || isActiveStreaming,
        );
      }
    }

    entry.lastShowThoughts = showThoughts;
  }

  private createMessageNode(
    item: Extract<ChatItem, { type: "message" }>,
  ): RenderedMessageNode {
    const rootEl = this.messagesEl.createDiv({
      cls: `opencode-msg opencode-msg-${item.role}`,
    });

    const headerEl = rootEl.createDiv({ cls: "opencode-msg-header" });
    const roleWrap = headerEl.createDiv({ cls: "opencode-msg-role" });
    if (item.role === "assistant") {
      setIcon(roleWrap.createSpan({ cls: "opencode-role-icon" }), "bot");
    }
    roleWrap.createSpan({
      text: item.role === "user" ? t("You") : "OpenCode",
    });

    let actionsEl: HTMLElement | null = null;
    if (item.role === "user") {
      actionsEl = headerEl.createDiv({ cls: "opencode-msg-actions" });
      const forkBtn = actionsEl.createEl("button", {
        cls: "clickable-icon opencode-msg-action-btn",
        attr: { "aria-label": t("Fork from here: a copy of the chat up to this message") },
      });
      setIcon(forkBtn, "git-branch");
      forkBtn.addEventListener("click", () => void this.forkChat(item.id));
      const editBtn = actionsEl.createEl("button", {
        cls: "clickable-icon opencode-msg-action-btn",
        attr: { "aria-label": t("Edit and resend in a copy of the chat") },
      });
      setIcon(editBtn, "pencil");
      editBtn.addEventListener("click", () => void this.forkChat(item.id, true));
    }
    if (item.role === "assistant") {
      actionsEl = headerEl.createDiv({ cls: "opencode-msg-actions is-hidden" });

      const copyBtn = actionsEl.createEl("button", {
        cls: "clickable-icon opencode-msg-action-btn",
        attr: { "aria-label": t("Copy Markdown") },
      });
      setIcon(copyBtn, "copy");
      copyBtn.addEventListener("click", () => {
        void navigator.clipboard.writeText(item.text);
        new Notice(t("Reply copied to the clipboard."));
      });

      const insertBtn = actionsEl.createEl("button", {
        cls: "clickable-icon opencode-msg-action-btn",
        attr: { "aria-label": t("Insert into active note") },
      });
      setIcon(insertBtn, "corner-down-left");
      insertBtn.addEventListener("click", () => {
        insertMarkdownIntoActiveNote(this.app, item.text);
      });

      const noteBtn = actionsEl.createEl("button", {
        cls: "clickable-icon opencode-msg-action-btn",
        attr: { "aria-label": t("Create new note") },
      });
      setIcon(noteBtn, "file-plus");
      noteBtn.addEventListener("click", () => {
        void createNoteFromMarkdown(this.app, item.text);
      });
    }

    if (item.attachments && item.attachments.length > 0) {
      const attRow = rootEl.createDiv({ cls: "opencode-msg-attachments" });
      for (const att of item.attachments) {
        if (att.kind === "image") {
          const imgWrap = attRow.createDiv({ cls: "opencode-msg-img-wrap" });
          imgWrap.createEl("img", {
            cls: "opencode-msg-img-thumb",
            attr: { src: att.dataUrl, alt: att.filePath },
          });
          continue;
        }
        const badge = attRow.createSpan({ cls: "opencode-msg-att-badge" });
        setIcon(
          badge.createSpan({ cls: "opencode-att-badge-icon" }),
          att.kind === "selection" ? "scissors" : "file-text",
        );
        badge.createSpan({
          text: formatAttachmentLabel(att, false),
        });
      }
    }

    const toolsEl = rootEl.createDiv({ cls: "opencode-tools-wrap" });
    const bodyEl = rootEl.createDiv({
      cls: "opencode-msg-body markdown-rendered",
    });

    return {
      kind: "message",
      rootEl,
      headerEl,
      thoughtDetailsEl: null,
      thoughtBodyEl: null,
      toolsEl,
      bodyEl,
      typingEl: null,
      actionsEl,
      lastThought: "",
      lastToolsSig: "",
      lastText: "",
      lastShowThoughts: this.plugin.settings.showThoughts,
      lastShowTools: this.plugin.settings.showToolCalls,
    };
  }

  private computeToolsSig(toolCalls: ToolCallEntry[]): string {
    if (toolCalls.length === 0) return "";
    return toolCalls
      .map(
        (t) =>
          `${t.toolCallId}:${t.status}:${t.title}:${t.locations[0] ?? ""}:${t.outputPreview.length}`,
      )
      .join("|");
  }

  private updateToolCallsDOM(
    container: HTMLElement,
    toolCalls: ToolCallEntry[],
  ): void {
    const openIds = new Set<string>();
    container
      .querySelectorAll<HTMLDetailsElement>("details[data-tool-id][open]")
      .forEach((el) => {
        const id = el.dataset.toolId;
        if (id) openIds.add(id);
      });

    container.empty();
    if (toolCalls.length === 0) {
      container.addClass("is-hidden");
      return;
    }
    container.removeClass("is-hidden");

    const vaultBase = this.plugin.getVaultBasePath();

    for (const tc of toolCalls) {
      const details = container.createEl("details", {
        cls: `opencode-tool opencode-tool-${tc.status}`,
        attr: { "data-tool-id": tc.toolCallId },
      });
      if (openIds.has(tc.toolCallId)) {
        details.open = true;
      }

      const summary = details.createEl("summary", { cls: "opencode-tool-summary" });
      const kindIcon = summary.createSpan({ cls: "opencode-tool-icon" });
      setIcon(kindIcon, this.getToolIconName(tc.kind));

      summary.createSpan({ cls: "opencode-tool-title", text: tc.title });

      if (tc.locations.length > 0) {
        const rawLoc = tc.locations[0];
        const relPath = toVaultRelativePath(rawLoc, vaultBase);
        if (relPath) {
          const locLink = summary.createEl("a", {
            cls: "opencode-tool-loc internal-link",
            text: relPath.split("/").pop() ?? relPath,
            attr: { "data-href": relPath, title: relPath },
          });
          locLink.addEventListener("click", (evt) => {
            evt.stopPropagation();
          });
        } else {
          summary.createSpan({
            cls: "opencode-tool-loc",
            text: slashPath(rawLoc).split("/").pop() ?? rawLoc,
            attr: { title: rawLoc },
          });
        }
      }

      const statusIcon = summary.createSpan({
        cls: `opencode-tool-status is-${tc.status}`,
        attr: { title: tc.status },
      });
      setIcon(statusIcon, this.getStatusIconName(tc.status));

      if (tc.outputPreview) {
        details.createEl("pre", {
          cls: "opencode-tool-output",
          text: tc.outputPreview,
        });
      }
    }
  }

  private getToolIconName(kind: string): string {
    switch (kind) {
      case "read":
        return "file-text";
      case "edit":
      case "write":
        return "pencil";
      case "execute":
        return "terminal";
      case "search":
        return "search";
      case "delete":
        return "trash-2";
      default:
        return "wrench";
    }
  }

  private getStatusIconName(status: string): string {
    switch (status) {
      case "completed":
        return "check";
      case "error":
      case "failed":
        return "alert-circle";
      default:
        return "loader-2";
    }
  }
}
