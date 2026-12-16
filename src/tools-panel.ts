import { promises as fs } from "fs";
import * as os from "os";
import * as path from "path";
import { App, Notice, setIcon } from "obsidian";
import type OpenCodePlugin from "./main";
import {
  CommandInfo,
  McpServer,
  SOURCE_LABELS,
  SavedPermission,
  SkillInfo,
  ToolSource,
  filterSkills,
  mcpStatusLabel,
  parseCommands,
  parseMcpServers,
  parseSavedPermissions,
  parseSkills,
} from "./tools-model";
import { locale, t } from "./i18n";
import { configDir } from "./platform";

type Confirm = (title: string, message: string, confirmText: string, danger?: boolean) => Promise<boolean>;

const VAULT_COMMANDS_DIR = ".opencode/commands";

/** Sección «Herramientas»: MCP, skills, comandos y permisos guardados. */
export class ToolsPanel {
  private mcp: McpServer[] = [];
  private skills: SkillInfo[] = [];
  private commands: CommandInfo[] = [];
  private permissions: SavedPermission[] = [];
  private failed = new Set<string>();
  private skillQuery = "";
  private busy = new Set<string>();

  constructor(
    private app: App,
    private plugin: OpenCodePlugin,
    private el: HTMLElement,
    private confirm: Confirm,
  ) {}

  private async commandNames(): Promise<{ vault: Set<string>; global: Set<string> }> {
    const vault = new Set<string>();
    const global = new Set<string>();
    const adapter = this.app.vault.adapter;
    if (await adapter.exists(VAULT_COMMANDS_DIR)) {
      for (const f of (await adapter.list(VAULT_COMMANDS_DIR)).files) {
        const base = f.split("/").pop() ?? "";
        if (base.endsWith(".md")) vault.add(base.slice(0, -3));
      }
    }
    try {
      for (const base of await fs.readdir(path.join(configDir(), "opencode", "commands"))) {
        if (base.endsWith(".md")) global.add(base.slice(0, -3));
      }
    } catch {
      // Sin comandos globales.
    }
    return { vault, global };
  }

  async load(): Promise<void> {
    this.el.empty();
    this.el.createDiv({ cls: "opencode-agents-empty", text: t("Loading tools…") });
    const client = this.plugin.acpClient;
    this.failed.clear();
    const get = async (p: string): Promise<string> => {
      const out = await client.getApiList(p);
      if (out === null) this.failed.add(p);
      return out ?? "{}";
    };
    const [mcpRaw, skillRaw, cmdRaw, permRaw, names] = await Promise.all([
      get("/api/mcp"),
      get("/api/skill"),
      get("/api/command"),
      get("/api/permission/saved"),
      this.commandNames(),
    ]);
    this.mcp = parseMcpServers(mcpRaw);
    this.skills = parseSkills(skillRaw, this.plugin.getVaultBasePath(), os.homedir());
    this.commands = parseCommands(cmdRaw, names.vault, names.global);
    this.permissions = parseSavedPermissions(permRaw);
    this.render();
  }

  private async refreshMcp(): Promise<void> {
    const out = await this.plugin.acpClient.getApiList("/api/mcp");
    if (out) this.mcp = parseMcpServers(out);
    this.render();
  }

  private async mcpAction(server: McpServer, action: "connect" | "disconnect"): Promise<void> {
    this.busy.add(server.name);
    this.render();
    try {
      if (action === "connect") await this.plugin.acpClient.mcpConnect(server.name);
      else await this.plugin.acpClient.mcpDisconnect(server.name);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(
        action === "connect"
          ? t("Couldn't connect {0}: {1}", server.name, msg)
          : t("Couldn't disconnect {0}: {1}", server.name, msg),
      );
    } finally {
      this.busy.delete(server.name);
      await this.refreshMcp();
    }
  }

  private async revoke(p: SavedPermission): Promise<void> {
    const ok = await this.confirm(
      t("Revoke permission"),
      t("OpenCode will ask again before “{0}” on “{1}”.", p.action, p.resource),
      t("Revoke"),
      true,
    );
    if (!ok) return;
    try {
      await this.plugin.acpClient.deleteSavedPermission(p.id);
      this.permissions = this.permissions.filter((x) => x.id !== p.id);
      this.render();
    } catch (err) {
      new Notice(t("Couldn't revoke: {0}", err instanceof Error ? err.message : String(err)));
    }
  }

  private async useCommand(c: CommandInfo): Promise<void> {
    const chat = await this.plugin.activateView();
    chat?.setComposerText(`/${c.name} `);
  }

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  private render(): void {
    const el = this.el;
    el.empty();
    const page = el.createDiv({ cls: "opencode-tools" });
    if (this.failed.size > 0) {
      const warn = page.createDiv({ cls: "opencode-agents-note is-warning" });
      setIcon(warn.createSpan(), "alert-triangle");
      warn.createSpan({
        text: t("Couldn't load {0}. That part is empty: this version of OpenCode may not support it.", [...this.failed].join(", ")),
      });
    }
    this.renderMcp(page);
    this.renderSkills(page);
    this.renderCommands(page);
    this.renderPermissions(page);
  }

  private section(parent: HTMLElement, title: string, desc: string, count?: number): HTMLElement {
    const s = parent.createDiv({ cls: "opencode-agents-section" });
    const h = s.createEl("h3", { text: title });
    if (count !== undefined) h.createSpan({ cls: "opencode-tools-count", text: ` ${count}` });
    s.createDiv({ cls: "opencode-agents-muted", text: desc });
    return s;
  }

  private renderMcp(page: HTMLElement): void {
    const s = this.section(
      page,
      t("MCP servers"),
      t("Connecting and disconnecting lasts until OpenCode restarts: it doesn't change your configuration. To add or remove servers, edit opencode.json."),
      this.mcp.length,
    );
    if (this.mcp.length === 0) {
      s.createDiv({ cls: "opencode-tools-empty", text: t("No MCP servers configured.") });
      return;
    }
    for (const m of this.mcp) {
      const row = s.createDiv({ cls: "opencode-tools-row" });
      row.createSpan({ cls: `opencode-tools-dot is-${m.status}` });
      const text = row.createDiv({ cls: "opencode-tools-text" });
      text.createDiv({ cls: "opencode-tools-name", text: m.title ? `${m.title} (${m.name})` : m.name });
      const sub = text.createDiv({ cls: "opencode-agents-muted", text: mcpStatusLabel(m.status) });
      if (m.error) {
        sub.appendText(": ");
        sub.createSpan({ cls: "opencode-tools-error", text: m.error });
      }
      const actions = row.createDiv({ cls: "opencode-tools-actions" });
      const busy = this.busy.has(m.name);
      if (m.status === "connected" || m.status === "pending") {
        const b = actions.createEl("button", { text: busy ? "…" : t("Disconnect") });
        b.disabled = busy;
        b.addEventListener("click", () => void this.mcpAction(m, "disconnect"));
      } else {
        const b = actions.createEl("button", {
          cls: m.status === "disabled" ? "mod-cta" : "",
          text: busy ? "…" : m.status === "disabled" ? t("Connect") : t("Retry"),
        });
        b.disabled = busy;
        b.addEventListener("click", () => void this.mcpAction(m, "connect"));
      }
    }
  }

  private renderSkills(page: HTMLElement): void {
    const s = this.section(
      page,
      t("Skills"),
      t("Instructions the agent loads only when it needs them. Add them as folders with a SKILL.md file."),
      this.skills.length,
    );
    const search = s.createEl("input", {
      cls: "opencode-tools-search",
      attr: { type: "search", placeholder: t("Filter skills…") },
    });
    search.value = this.skillQuery;
    const listEl = s.createDiv();
    const draw = () => {
      listEl.empty();
      const shown = filterSkills(this.skills, this.skillQuery);
      for (const source of ["vault", "personal", "opencode"] as ToolSource[]) {
        const items = shown.filter((k) => k.source === source);
        if (items.length === 0) continue;
        listEl.createDiv({ cls: "opencode-agents-group-title", text: `${SOURCE_LABELS[source]} · ${items.length}` });
        for (const k of items) {
          const det = listEl.createEl("details", { cls: "opencode-tools-skill" });
          const sum = det.createEl("summary");
          sum.createSpan({ cls: "opencode-tools-name", text: k.id });
          sum.createSpan({ cls: "opencode-agents-muted", text: ` · ${k.location}` });
          det.createDiv({ cls: "opencode-tools-desc", text: k.description });
          if (k.content) {
            det.createEl("pre", { cls: "opencode-tools-content", text: k.content.trim() });
          }
        }
      }
      if (shown.length === 0) {
        listEl.createDiv({ cls: "opencode-tools-empty", text: t("No matching skills.") });
      }
    };
    search.addEventListener("input", () => {
      this.skillQuery = search.value;
      draw();
    });
    draw();
  }

  private renderCommands(page: HTMLElement): void {
    const s = this.section(
      page,
      t("Commands"),
      t("Type / in the chat to use them. Vault commands live in .opencode/commands/ and personal ones in ~/.config/opencode/commands/."),
      this.commands.length,
    );
    for (const c of this.commands) {
      const row = s.createDiv({ cls: "opencode-tools-row" });
      const text = row.createDiv({ cls: "opencode-tools-text" });
      const name = text.createDiv({ cls: "opencode-tools-name" });
      name.createEl("code", { text: `/${c.name}` });
      name.createSpan({ cls: `opencode-tools-badge is-${c.source}`, text: SOURCE_LABELS[c.source] });
      if (c.description) text.createDiv({ cls: "opencode-agents-muted", text: c.description });
      const actions = row.createDiv({ cls: "opencode-tools-actions" });
      const b = actions.createEl("button", { text: t("Use in chat") });
      b.addEventListener("click", () => void this.useCommand(c));
    }
  }

  private renderPermissions(page: HTMLElement): void {
    const s = this.section(
      page,
      t("Saved permissions"),
      t("What you answered with “Always allow” in this vault. Once revoked, OpenCode asks again."),
      this.permissions.length,
    );
    if (this.permissions.length === 0) {
      s.createDiv({ cls: "opencode-tools-empty", text: t("No saved permissions.") });
      return;
    }
    for (const p of this.permissions) {
      const row = s.createDiv({ cls: "opencode-tools-row" });
      const text = row.createDiv({ cls: "opencode-tools-text" });
      const name = text.createDiv({ cls: "opencode-tools-name" });
      name.createEl("code", { text: p.action });
      name.appendText(` ${t("on")} `);
      name.createEl("code", { text: p.resource });
      if (p.created) {
        text.createDiv({
          cls: "opencode-agents-muted",
          text: t("Since {0}", new Date(p.created).toLocaleString(locale())),
        });
      }
      const actions = row.createDiv({ cls: "opencode-tools-actions" });
      const b = actions.createEl("button", { cls: "mod-warning", text: t("Revoke") });
      b.addEventListener("click", () => void this.revoke(p));
    }
  }
}
