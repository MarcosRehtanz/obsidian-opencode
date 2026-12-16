import { App, Modal, Notice, setIcon } from "obsidian";
import { confirm } from "./confirm-modal";
import type OpenCodePlugin from "./main";
import type { OpenCodeChatView } from "./view";
import {
  ChatSession,
  filterSessions,
  isDefaultTitle,
  isEmptySession,
  relativeTime,
  sessionTitle,
} from "./sessions-model";
import { locale, t } from "./i18n";

/** Gestor de chats: buscar, abrir, abrir en otro panel, renombrar y borrar. */
export class ChatsModal extends Modal {
  private sessions: ChatSession[] = [];
  private query = "";
  private listEl!: HTMLElement;
  private footerEl!: HTMLElement;
  private editing: string | null = null;

  constructor(
    app: App,
    private plugin: OpenCodePlugin,
    private from: OpenCodeChatView,
  ) {
    super(app);
  }

  async onOpen(): Promise<void> {
    this.titleEl.setText(t("Chats in this vault"));
    this.modalEl.addClass("opencode-chats-modal");
    const search = this.contentEl.createEl("input", {
      cls: "opencode-chats-search",
      attr: { type: "search", placeholder: t("Search by title…") },
    });
    search.addEventListener("input", () => {
      this.query = search.value;
      this.renderList();
    });
    this.listEl = this.contentEl.createDiv({ cls: "opencode-chats-list" });
    this.footerEl = this.contentEl.createDiv({ cls: "opencode-chats-footer" });
    this.listEl.createDiv({ cls: "opencode-tools-empty", text: t("Loading chats…") });
    await this.load();
    search.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private async load(): Promise<void> {
    try {
      this.sessions = await this.plugin.acpClient.listChatSessions();
    } catch (err) {
      this.listEl.empty();
      this.listEl.createDiv({
        cls: "opencode-tools-empty",
        text: t("Couldn't load the chats: {0}", err instanceof Error ? err.message : String(err)),
      });
      return;
    }
    this.renderList();
  }

  private async refreshViews(deleted: string[] = []): Promise<void> {
    for (const v of this.plugin.chatViews()) {
      for (const id of deleted) {
        if (v.getSessionId() === id) await v.onSessionDeleted(id);
      }
      await v.reloadSessionList();
    }
  }

  private async openChat(s: ChatSession, newPanel: boolean): Promise<void> {
    this.close();
    const existing = this.plugin.findChatViewBySession(s.id);
    if (existing) {
      await this.app.workspace.revealLeaf(existing.leaf);
      return;
    }
    const target = newPanel ? await this.plugin.openNewChat(this.from.leaf) : this.from;
    await target?.openSession(s.id);
  }

  private async rename(s: ChatSession, title: string): Promise<void> {
    const clean = title.trim();
    this.editing = null;
    if (!clean || clean === s.title) {
      this.renderList();
      return;
    }
    try {
      await this.plugin.acpClient.renameSession(s.id, clean);
      s.title = clean;
      await this.refreshViews();
    } catch (err) {
      new Notice(t("Couldn't rename: {0}", err instanceof Error ? err.message : String(err)));
    }
    this.renderList();
  }

  private async remove(ids: string[], label: string): Promise<void> {
    const ok = await confirm(
      this.app,
      ids.length === 1 ? t("Delete chat") : t("Delete chats"),
      t("Delete {0}? This can't be undone.", label),
      t("Delete"),
      true,
    );
    if (!ok) return;
    let failed = 0;
    for (const id of ids) {
      try {
        await this.plugin.acpClient.deleteSession(id);
      } catch {
        failed++;
      }
    }
    if (failed) new Notice(failed === 1 ? t("Couldn't delete 1 chat.") : t("Couldn't delete {0} chats.", failed));
    this.sessions = this.sessions.filter((s) => !ids.includes(s.id));
    await this.refreshViews(ids);
    this.renderList();
  }

  private renderList(): void {
    const el = this.listEl;
    el.empty();
    const now = Date.now();
    const shown = filterSessions(this.sessions, this.query);
    if (shown.length === 0) {
      el.createDiv({ cls: "opencode-tools-empty", text: this.sessions.length ? t("No matching chats.") : t("No chats.") });
    }
    for (const s of shown) {
      const openIn = this.plugin.findChatViewBySession(s.id);
      const row = el.createDiv({ cls: `opencode-chats-row${openIn ? " is-open" : ""}` });
      const text = row.createDiv({ cls: "opencode-chats-text" });
      if (this.editing === s.id) {
        const input = text.createEl("input", { attr: { type: "text", "aria-label": t("Title") } });
        input.value = isDefaultTitle(s.title) ? "" : s.title;
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") void this.rename(s, input.value);
          if (e.key === "Escape") {
            e.stopPropagation();
            this.editing = null;
            this.renderList();
          }
        });
        input.addEventListener("blur", () => void this.rename(s, input.value));
        window.setTimeout(() => input.focus(), 0);
      } else {
        const title = text.createDiv({ cls: "opencode-chats-title", text: sessionTitle(s) });
        title.addEventListener("click", () => void this.openChat(s, false));
      }
      const meta = [relativeTime(s.updated, now)];
      if (isEmptySession(s)) meta.push(t("empty"));
      else if (s.tokens) meta.push(`${s.tokens.toLocaleString(locale())} tokens`);
      if (openIn) meta.push(openIn === this.from ? t("open here") : t("open in another panel"));
      text.createDiv({ cls: "opencode-agents-muted", text: meta.join(" · ") });

      const actions = row.createDiv({ cls: "opencode-tools-actions" });
      const btn = (icon: string, label: string, fn: () => void) => {
        const b = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
        setIcon(b, icon);
        b.addEventListener("click", fn);
      };
      btn("arrow-right", t("Open here"), () => void this.openChat(s, false));
      btn("copy-plus", t("Open in another panel"), () => void this.openChat(s, true));
      btn("pencil", t("Rename"), () => {
        this.editing = s.id;
        this.renderList();
      });
      btn("trash-2", t("Delete chat"), () => void this.remove([s.id], t("“{0}”", sessionTitle(s))));
    }

    this.footerEl.empty();
    const empty = this.sessions.filter((s) => isEmptySession(s) && !this.plugin.findChatViewBySession(s.id));
    this.footerEl.createSpan({
      cls: "opencode-agents-muted",
      text: this.sessions.length === 1 ? t("1 chat") : t("{0} chats", this.sessions.length),
    });
    if (empty.length > 0) {
      const b = this.footerEl.createEl("button", {
        cls: "mod-warning",
        text: empty.length === 1 ? t("Delete 1 empty chat") : t("Delete {0} empty chats", empty.length),
      });
      b.setAttr("title", t("No title and no tokens: they were never used. Open chats are left alone."));
      b.addEventListener("click", () =>
        void this.remove(
          empty.map((s) => s.id),
          empty.length === 1 ? t("1 empty chat") : t("{0} empty chats", empty.length),
        ),
      );
    }
  }
}
