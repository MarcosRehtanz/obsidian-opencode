import { App, Modal } from "obsidian";
import { t } from "./i18n";

class ConfirmModal extends Modal {
  constructor(
    app: App,
    private title: string,
    private message: string,
    private confirmText: string,
    private onResult: (ok: boolean) => void,
    private danger = false,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(this.title);
    this.contentEl.createEl("p", { text: this.message });
    const row = this.contentEl.createDiv({ cls: "modal-button-container" });
    const ok = row.createEl("button", {
      text: this.confirmText,
      cls: this.danger ? "mod-warning" : "mod-cta",
    });
    ok.addEventListener("click", () => {
      this.onResult(true);
      this.onResult = () => {};
      this.close();
    });
    const cancel = row.createEl("button", { text: t("Cancel") });
    cancel.addEventListener("click", () => this.close());
  }

  onClose(): void {
    this.onResult(false);
    this.contentEl.empty();
  }
}

/** Pide confirmación. Devuelve `false` si se cancela o se cierra. */
export function confirm(
  app: App,
  title: string,
  message: string,
  confirmText: string,
  danger = false,
): Promise<boolean> {
  return new Promise((resolve) => {
    new ConfirmModal(app, title, message, confirmText, resolve, danger).open();
  });
}
