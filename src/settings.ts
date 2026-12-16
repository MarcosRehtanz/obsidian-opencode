import { App, PluginSettingTab, Setting } from "obsidian";
import type OpenCodePlugin from "./main";
import { OpenCodeSettings } from "./types";
import { t } from "./i18n";

export const DEFAULT_SETTINGS: OpenCodeSettings = {
  opencodePath: "opencode",
  autoStart: true,
  defaultMode: "build",
  includeNoteContent: true,
  showThoughts: false,
  showToolCalls: true,
  linkTools: true,
  contextFolder: "",
  heavyContextKB: 64,
  contextFrontmatter: "",
  contextAssignments: {},
  lastSessionId: "",
};

export class OpenCodeSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private plugin: OpenCodePlugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName(t("OpenCode executable path"))
      .setDesc(
        t("Command or absolute path to the executable. By default it looks for ~/.opencode/bin/opencode and then for opencode in PATH."),
      )
      .addText((text) =>
        text
          .setPlaceholder("opencode")
          .setValue(this.plugin.settings.opencodePath)
          .onChange(async (value) => {
            this.plugin.settings.opencodePath = value.trim() || "opencode";
            this.plugin.acpClient.setExecutablePath(
              this.plugin.settings.opencodePath,
            );
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName(t("Start automatically"))
      .setDesc(
        t("Start OpenCode at the root of the vault when the chat opens."),
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.autoStart)
          .onChange(async (value) => {
            this.plugin.settings.autoStart = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName(t("Default mode"))
      .setDesc(
        t("Build can run tools and edit notes. Plan is read-only."),
      )
      .addDropdown((drop) =>
        drop
          .addOption("build", "Build")
          .addOption("plan", t("Plan (read-only)"))
          .setValue(this.plugin.settings.defaultMode)
          .onChange(async (value) => {
            this.plugin.settings.defaultMode = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName(t("Include content when attaching a note"))
      .setDesc(
        t("When on, sends the Markdown of the attached note along with its path. When off, sends only the path."),
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.includeNoteContent)
          .onChange(async (value) => {
            this.plugin.settings.includeNoteContent = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName(t("Show tool calls"))
      .setDesc(t("Shows the read, edit and shell calls made by OpenCode."))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.showToolCalls)
          .onChange(async (value) => {
            this.plugin.settings.showToolCalls = value;
            await this.plugin.saveSettings();
            this.plugin.refreshView();
          }),
      );

    new Setting(containerEl)
      .setName(t("Let agents query links between notes"))
      .setDesc(
        t("Agents can ask Obsidian which notes link to each other, which are orphans and which links are broken. Turning it on applies to chats you open from now on."),
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.linkTools)
          .onChange(async (value) => {
            this.plugin.settings.linkTools = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl).setName(t("Contexts")).setHeading();

    new Setting(containerEl)
      .setName(t("Folder for new contexts"))
      .setDesc(
        t("Where new context notes are created. Leave empty to use Obsidian's location for new notes. Contexts are recognized by the property “opencode: context”, wherever they are."),
      )
      .addText((text) =>
        text
          .setPlaceholder(t("Location for new notes"))
          .setValue(this.plugin.settings.contextFolder)
          .onChange(async (value) => {
            this.plugin.settings.contextFolder = value.trim().replace(/^\/+|\/+$/g, "");
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName(t("Large context warning (KB)"))
      .setDesc(
        t("From this size on you get a warning, and a confirmation when assigning it to an agent. Every session receives the whole context."),
      )
      .addText((text) =>
        text
          .setPlaceholder("64")
          .setValue(String(this.plugin.settings.heavyContextKB))
          .onChange(async (value) => {
            const n = Number(value);
            if (Number.isFinite(n) && n > 0) {
              this.plugin.settings.heavyContextKB = n;
              await this.plugin.saveSettings();
            }
          }),
      );

    new Setting(containerEl)
      .setName(t("Extra properties for new contexts"))
      .setDesc(
        t("YAML lines added to the properties of each new context, for example the ones your vault requires. {{date}} is replaced with today's date."),
      )
      .addTextArea((text) => {
        text
          .setPlaceholder(t("tags: [project]\ndate: {{date}}"))
          .setValue(this.plugin.settings.contextFrontmatter)
          .onChange(async (value) => {
            this.plugin.settings.contextFrontmatter = value;
            await this.plugin.saveSettings();
          });
        text.inputEl.rows = 4;
      });

    new Setting(containerEl).setName(t("Chat")).setHeading();

    new Setting(containerEl)
      .setName(t("Show reasoning"))
      .setDesc(t("Shows the model's reasoning in a collapsible block when available."))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.showThoughts)
          .onChange(async (value) => {
            this.plugin.settings.showThoughts = value;
            await this.plugin.saveSettings();
            this.plugin.refreshView();
          }),
      );
  }
}
