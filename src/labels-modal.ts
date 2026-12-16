import { App, Modal, Notice, setIcon } from "obsidian";
import {
  LabelsFile,
  createLabel,
  deleteLabel,
  labelCounts,
  moveLabel,
  renameLabel,
} from "./labels-model";
import { labelsPath, readLabels, writeLabels } from "./labels-store";
import { t } from "./i18n";

/** Ventana para crear, renombrar, ordenar y borrar etiquetas. */
export class LabelsModal extends Modal {
  constructor(
    app: App,
    private onChange: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(t("Agent labels"));
    this.modalEl.addClass("opencode-labels-modal");
    this.render();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private async apply(change: (f: LabelsFile) => LabelsFile): Promise<void> {
    try {
      await writeLabels(change(readLabels()));
      this.onChange();
      this.render();
    } catch (err) {
      new Notice(t("Couldn't save in {0}: {1}", labelsPath(), err instanceof Error ? err.message : String(err)));
    }
  }

  private render(): void {
    const el = this.contentEl;
    el.empty();
    el.createDiv({
      cls: "opencode-agents-muted",
      text: t("They organize the chat selector and the agent list. Shared by every vault. Changes are saved right away."),
    });

    const list = el.createDiv({ cls: "opencode-labels-list" });
    const counts = labelCounts(readLabels());
    if (counts.length === 0) {
      list.createDiv({ cls: "opencode-tools-empty", text: t("No labels yet.") });
    }
    counts.forEach(({ label, count }, i) => {
      const row = list.createDiv({ cls: "opencode-labels-row" });
      const up = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Move up") } });
      setIcon(up, "chevron-up");
      up.disabled = i === 0;
      up.addEventListener("click", () => void this.apply((f) => moveLabel(f, label, -1)));
      const down = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Move down") } });
      setIcon(down, "chevron-down");
      down.disabled = i === counts.length - 1;
      down.addEventListener("click", () => void this.apply((f) => moveLabel(f, label, 1)));

      const input = row.createEl("input", { attr: { type: "text", "aria-label": t("Label name") } });
      input.value = label;
      const commit = () => {
        const v = input.value.trim();
        if (!v) {
          input.value = label;
          return;
        }
        if (v !== label) void this.apply((f) => renameLabel(f, label, v));
      };
      input.addEventListener("change", commit);
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") input.blur();
      });

      row.createSpan({
        cls: "opencode-agents-muted",
        text: `${count} ${count === 1 ? t("agent") : t("agents")}`,
      });
      const del = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Delete label") } });
      setIcon(del, "trash-2");
      del.addEventListener("click", () => void this.apply((f) => deleteLabel(f, label)));
    });

    const add = el.createDiv({ cls: "opencode-labels-add" });
    const input = add.createEl("input", { attr: { type: "text", placeholder: t("New label") } });
    const btn = add.createEl("button", { cls: "mod-cta", text: t("Add") });
    const create = () => {
      const v = input.value.trim();
      if (v) void this.apply((f) => createLabel(f, v));
    };
    btn.addEventListener("click", create);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") create();
    });
    el.createDiv({
      cls: "opencode-agents-muted",
      text: t("To put an agent under a label, use the “Label” field on its page. Deleting a label moves its agents to “Other”."),
    });
  }
}
