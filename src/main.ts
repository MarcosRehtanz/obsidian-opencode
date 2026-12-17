import "./init-language";
import { App, FileSystemAdapter, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { AcpConfigOption } from "./types";
import { ContextStore } from "./contexts-store";
import { renameInAssignments } from "./contexts-model";
import { OpenCodeAcpClient } from "./acp-client";
import { AgentStore } from "./agents-store";
import { DEFAULT_SETTINGS, OpenCodeSettingTab } from "./settings";
import { OpenCodeSettings } from "./types";
import { OpenCodeChatView, VIEW_TYPE_OPENCODE } from "./view";
import { OpenCodeAgentsView, VIEW_TYPE_OPENCODE_AGENTS } from "./agents-view";
import { LINK_TOOLS_SERVER } from "./links-model";
import { LINK_TOOLS_INSTRUCTIONS, linkTools } from "./links-tools";
import { ToolServer } from "./tool-server";
import { VaultLinks } from "./vault-links";
import { t } from "./i18n";

export default class OpenCodePlugin extends Plugin {
  settings!: OpenCodeSettings;
  acpClient!: OpenCodeAcpClient;
  contextStore!: ContextStore;
  private linkServer!: ToolServer;
  /** Último panel de chat usado (para comandos y para la pestaña de agentes). */
  private lastChat: OpenCodeChatView | null = null;
  /** Opciones de agente y modelo de la última sesión: sirven para un chat en borrador. */
  private lastConfigOptions: AcpConfigOption[] | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.contextStore = new ContextStore(this.app, this);

    // Las asignaciones guardan rutas: se actualizan si la nota se mueve o se borra.
    const updatePath = async (oldPath: string, newPath: string | null) => {
      const res = renameInAssignments(this.settings.contextAssignments, oldPath, newPath);
      if (res.changed) {
        this.settings.contextAssignments = res.assignments;
        await this.saveSettings();
      }
    };
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (file instanceof TFile) void updatePath(oldPath, file.path);
      }),
    );
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        if (file instanceof TFile) void updatePath(file.path, null);
      }),
    );

    const vaultPath = this.getVaultBasePath();
    this.acpClient = new OpenCodeAcpClient(
      vaultPath,
      this.settings.opencodePath,
      {
        onStatusChange: (status, detail) => {
          for (const v of this.chatViews()) v.updateStatusUI(status, detail);
          if (status !== "connected") return;
          for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_OPENCODE_AGENTS)) {
            if (leaf.view instanceof OpenCodeAgentsView) void leaf.view.onConnected();
          }
        },
        onUpdate: (sessionId, update) => {
          // Cada panel filtra los avisos de su propia sesión.
          for (const v of this.chatViews()) v.handleAcpUpdate(sessionId, update);
        },
        onPermissionRequest: (request) => {
          const owner =
            this.chatViews().find((v) => v.getSessionId() === request.sessionId) ??
            this.chatViews().find((v) => v.ownsSession(request.sessionId)) ??
            this.getChatView();
          owner?.handlePermissionRequest(request);
        },
      },
    );

    this.linkServer = new ToolServer(
      LINK_TOOLS_SERVER,
      this.manifest.version,
      LINK_TOOLS_INSTRUCTIONS,
      linkTools(new VaultLinks(this.app, vaultPath)),
      () => this.settings.linkTools,
    );
    this.acpClient.toolServers = async () =>
      this.settings.linkTools ? [await this.linkServer.start()] : [];

    this.registerView(
      VIEW_TYPE_OPENCODE,
      (leaf) => new OpenCodeChatView(leaf, this),
    );

    this.registerView(
      VIEW_TYPE_OPENCODE_AGENTS,
      (leaf) => new OpenCodeAgentsView(leaf, this),
    );

    this.addCommand({
      id: "open-agents",
      name: t("Open agents"),
      callback: () => {
        void this.activateAgentsView();
      },
    });

    this.addRibbonIcon("bot", t("Open OpenCode chat"), () => {
      void this.activateView();
    });

    this.addCommand({
      id: "open-chat",
      name: t("Open chat"),
      callback: () => {
        void this.activateView();
      },
    });

    this.addCommand({
      id: "send-active-note",
      name: t("Send active note to chat"),
      callback: async () => {
        const view = await this.activateView();
        await view?.attachActiveNote();
      },
    });

    this.addCommand({
      id: "send-active-note-with-links",
      name: t("Send active note and the notes it links to"),
      callback: async () => {
        const view = await this.activateView();
        await view?.attachActiveNoteWithLinks();
      },
    });

    this.addCommand({
      id: "send-selection",
      name: t("Send selection to chat"),
      callback: async () => {
        const view = await this.activateView();
        view?.attachCurrentSelection();
      },
    });

    this.addCommand({
      id: "new-chat",
      name: t("New chat"),
      callback: async () => {
        const view = await this.activateView();
        await view?.enterDraft();
      },
    });

    this.addCommand({
      id: "new-chat-panel",
      name: t("New chat in another panel"),
      callback: () => {
        void this.openNewChat(this.getChatView()?.leaf ?? null);
      },
    });

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (leaf?.view instanceof OpenCodeChatView) this.lastChat = leaf.view;
      }),
    );

    this.addCommand({
      id: "restart",
      name: t("Restart process"),
      callback: async () => {
        const view = await this.activateView();
        await view?.restartAndConnect();
        new Notice(t("OpenCode restarted."));
      },
    });

    this.addSettingTab(new OpenCodeSettingTab(this.app, this));
  }

  onunload(): void {
    this.acpClient?.stop();
    this.linkServer?.stop();
  }

  getVaultBasePath(): string {
    const adapter = this.app.vault.adapter;
    if (adapter instanceof FileSystemAdapter) {
      return adapter.getBasePath();
    }
    return process.cwd();
  }

  /** Todos los paneles de chat abiertos. */
  chatViews(): OpenCodeChatView[] {
    return this.app.workspace
      .getLeavesOfType(VIEW_TYPE_OPENCODE)
      .map((l) => l.view)
      .filter((v): v is OpenCodeChatView => v instanceof OpenCodeChatView);
  }

  /** El último chat usado, o el primero abierto. */
  getChatView(): OpenCodeChatView | null {
    const views = this.chatViews();
    if (this.lastChat && views.includes(this.lastChat)) return this.lastChat;
    return views[0] ?? null;
  }

  /** Panel que ya muestra esa sesión (sin contar `except`). */
  findChatViewBySession(sessionId: string, except?: OpenCodeChatView): OpenCodeChatView | null {
    return this.chatViews().find((v) => v !== except && v.getSessionId() === sessionId) ?? null;
  }

  rememberConfigOptions(options: AcpConfigOption[]): void {
    if (options.length > 0) this.lastConfigOptions = options;
  }

  /**
   * Opciones de agente y modelo para un chat en borrador (todavía sin sesión):
   * las de la última sesión, o armadas desde la API.
   */
  async getDraftConfigOptions(): Promise<AcpConfigOption[]> {
    if (this.lastConfigOptions) return this.lastConfigOptions;
    const files = await new AgentStore(this.app).list();
    const [agents, models] = await Promise.all([
      this.acpClient.listAgents(files.map((f) => f.name)),
      this.acpClient.listModels(),
    ]);
    const modes = (agents ?? []).filter((a) => !a.hidden && a.mode !== "subagent");
    const out: AcpConfigOption[] = [];
    if (modes.length > 0) {
      out.push({
        id: "mode",
        name: t("Mode"),
        type: "select",
        currentValue: modes.some((a) => a.id === this.settings.defaultMode)
          ? this.settings.defaultMode
          : modes[0].id,
        options: modes.map((a) => ({ value: a.id, name: a.name || a.id })),
      });
    }
    if (models.length > 0) {
      out.push({
        id: "model",
        name: t("Model"),
        type: "select",
        currentValue: models[0].id,
        options: models.map((m) => ({ value: m.id, name: m.id })),
      });
    }
    return out;
  }

  /** Abre otro chat (en borrador) en un panel nuevo, debajo de `from` si se da. */
  async openNewChat(from: WorkspaceLeaf | null): Promise<OpenCodeChatView | null> {
    const { workspace } = this.app;
    const leaf = from
      ? workspace.createLeafBySplit(from, "horizontal")
      : workspace.getRightLeaf(false);
    if (!leaf) return null;
    await leaf.setViewState({ type: VIEW_TYPE_OPENCODE, active: true, state: { sessionId: null } });
    await workspace.revealLeaf(leaf);
    const view = leaf.view instanceof OpenCodeChatView ? leaf.view : null;
    if (view) this.lastChat = view;
    return view;
  }

  async activateView(): Promise<OpenCodeChatView | null> {
    const { workspace } = this.app;
    let leaf = this.getChatView()?.leaf ?? workspace.getLeavesOfType(VIEW_TYPE_OPENCODE)[0];
    if (!leaf) {
      const rightLeaf = workspace.getRightLeaf(false);
      if (rightLeaf) {
        leaf = rightLeaf;
        await leaf.setViewState({
          type: VIEW_TYPE_OPENCODE,
          active: true,
        });
      }
    }
    if (leaf) {
      await workspace.revealLeaf(leaf);
      return leaf.view instanceof OpenCodeChatView ? leaf.view : null;
    }
    return null;
  }

  /** Abre (o enfoca) la pestaña «Agentes de OpenCode» en el área principal. */
  async activateAgentsView(): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_OPENCODE_AGENTS)[0];
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE_OPENCODE_AGENTS, active: true });
    }
    await workspace.revealLeaf(leaf);
  }

  /** Abre los ajustes del plugin. Obsidian no lo ofrece en su API pública. */
  openSettings(): void {
    const { setting } = this.app as App & { setting?: { open(): void; openTabById(id: string): void } };
    setting?.open();
    setting?.openTabById(this.manifest.id);
  }

  refreshView(): void {
    for (const v of this.chatViews()) v.refreshView();
  }

  async loadSettings(): Promise<void> {
    const data = ((await this.loadData()) ?? {}) as Partial<OpenCodeSettings>;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, data);
    // Copia propia: no compartir el objeto de DEFAULT_SETTINGS.
    this.settings.contextAssignments = { ...(data.contextAssignments ?? {}) };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}
