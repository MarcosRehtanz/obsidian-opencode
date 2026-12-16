import { App, Notice, setIcon } from "obsidian";
import { ChangedFile, countLines } from "./changes-model";
import { applyChanges } from "./changes-store";
import { renderDiff } from "./diff-view";
import { t } from "./i18n";

function counts(parent: HTMLElement, added: number, removed: number): void {
  const el = parent.createSpan({ cls: "opencode-changes-counts" });
  if (added > 0) el.createSpan({ cls: "is-added", text: `+${added}` });
  if (removed > 0) el.createSpan({ cls: "is-removed", text: `−${removed}` });
}

/**
 * Archivos que cambió el agente en una respuesta, con sus diferencias y la
 * opción de deshacer. `undone` guarda los que están deshechos.
 */
export class ChangesCard {
  constructor(
    private app: App,
    private root: HTMLElement,
    private files: ChangedFile[],
    private inVault: (path: string) => boolean,
    private undone: Set<string>,
    private key: string,
  ) {
    this.render();
  }

  private id(f: ChangedFile): string {
    return `${this.key}:${f.path}`;
  }

  private canUndo(f: ChangedFile): boolean {
    return f.reversible && this.inVault(f.path);
  }

  private render(): void {
    const open = new Set(
      Array.from(this.root.querySelectorAll<HTMLElement>("details[open]")).map((el) => el.dataset.path),
    );
    this.root.empty();
    const head = this.root.createDiv({ cls: "opencode-changes-head" });
    setIcon(head.createSpan({ cls: "opencode-changes-icon" }), "file-diff");
    head.createSpan({
      cls: "opencode-changes-title",
      text: this.files.length === 1 ? t("1 file changed") : t("{0} files changed", this.files.length),
    });
    const pending = this.files.filter((f) => this.canUndo(f) && !this.undone.has(this.id(f)));
    if (pending.length > 1) {
      const b = head.createEl("button", { cls: "opencode-changes-btn", text: t("Undo all") });
      b.addEventListener("click", () => void this.run(pending, false));
    }
    for (const f of this.files) this.renderFile(f, open.has(f.path));
  }

  private renderFile(f: ChangedFile, open: boolean): void {
    const undone = this.undone.has(this.id(f));
    const inVault = this.inVault(f.path);
    const details = this.root.createEl("details", {
      cls: `opencode-changes-file${undone ? " is-undone" : ""}`,
      attr: { "data-path": f.path },
    });
    details.open = open;
    const summary = details.createEl("summary");
    setIcon(summary.createSpan({ cls: "opencode-changes-chevron" }), "chevron-right");
    const name = f.path.split("/").pop() ?? f.path;
    summary.createEl(inVault && f.status !== "deleted" ? "a" : "span", {
      cls: `opencode-changes-name${inVault && f.status !== "deleted" ? " internal-link" : ""}`,
      text: name.replace(/\.md$/, ""),
      attr: { title: f.path, "data-href": f.path },
    });
    const label = undone
      ? t("undone")
      : f.status === "added"
        ? t("new")
        : f.status === "deleted"
          ? t("deleted")
          : "";
    if (label) summary.createSpan({ cls: "opencode-changes-label", text: label });
    counts(summary, f.added, f.removed);
    if (this.canUndo(f)) {
      const b = summary.createEl("button", { cls: "opencode-changes-btn", text: undone ? t("Redo") : t("Undo") });
      b.addEventListener("click", (evt) => {
        evt.preventDefault();
        void this.run([f], undone);
      });
    }

    const body = details.createDiv({ cls: "opencode-changes-body" });
    if (!inVault) {
      body.createDiv({ cls: "opencode-changes-hint", text: t("This file is outside the vault, so it can't be undone here.") });
    } else if (!f.reversible) {
      body.createDiv({
        cls: "opencode-changes-hint",
        text: t("The whole file was replaced and the previous text isn't known, so it can't be undone here."),
      });
    }
    // Las diferencias se dibujan al abrir: puede haber notas muy largas.
    const draw = (): void => {
      if (!details.open || body.querySelector(".opencode-diff")) return;
      renderDiff(body, f.changes.flatMap((c) => c.hunks));
    };
    details.addEventListener("toggle", draw);
    draw();
  }

  private async run(files: ChangedFile[], redo: boolean): Promise<void> {
    const failed: string[] = [];
    for (const f of files) {
      try {
        if (await applyChanges(this.app, f.path, f.changes, redo)) {
          if (redo) this.undone.delete(this.id(f));
          else this.undone.add(this.id(f));
        } else {
          failed.push(f.path);
        }
      } catch (err) {
        new Notice(t("Couldn't change {0}: {1}", f.path, err instanceof Error ? err.message : String(err)));
      }
    }
    if (failed.length > 0) {
      new Notice(
        t("{0}: the text changed after this edit, so nothing was modified. Open the differences to fix it by hand.", failed.join(", ")),
        8000,
      );
    }
    this.render();
  }
}

/** Diferencias dentro de un pedido de permiso, antes de aprobarlo. */
export function renderProposedChanges(parent: HTMLElement, files: ChangedFile[]): void {
  for (const f of files) {
    const box = parent.createDiv({ cls: "opencode-changes-proposed" });
    const head = box.createDiv({ cls: "opencode-changes-proposed-head" });
    head.createSpan({ cls: "opencode-changes-path", text: f.path });
    const { added, removed } = countLines(f.changes.flatMap((c) => c.hunks));
    counts(head, added, removed);
    renderDiff(box, f.changes.flatMap((c) => c.hunks));
  }
}
