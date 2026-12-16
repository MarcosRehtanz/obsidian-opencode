import { App, MarkdownView, Notice, TFile, normalizePath } from "obsidian";
import { t } from "./i18n";
import { pathInside, slashPath } from "./platform";

/**
 * Converts an absolute or relative path returned by ACP tools into a vault-relative path
 * when the file lives inside the active vault.
 */
export function toVaultRelativePath(
  rawPath: string,
  vaultBasePath: string,
  platform = process.platform,
): string | null {
  const inside = pathInside(rawPath, vaultBasePath, platform);
  if (inside !== null) return inside;
  const p = slashPath(rawPath);
  return p.startsWith("/") || /^[a-zA-Z]:/.test(p) ? null : p;
}

/**
 * Inserts generated Markdown at the cursor of the active Markdown note.
 */
export function insertMarkdownIntoActiveNote(app: App, text: string): boolean {
  const mdView = app.workspace.getActiveViewOfType(MarkdownView);
  if (!mdView) {
    new Notice(t("Open a Markdown note to insert the reply."));
    return false;
  }
  const editor = mdView.editor;
  const cursor = editor.getCursor();
  editor.replaceRange(text, cursor);
  new Notice(t("Reply inserted into the active note."));
  return true;
}

/**
 * Creates a new Markdown note from an assistant response and opens it.
 */
export async function createNoteFromMarkdown(
  app: App,
  text: string,
): Promise<TFile | null> {
  const activeFile = app.workspace.getActiveFile();
  const folderPath = activeFile?.parent?.path ?? "";
  const firstHeading = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.startsWith("# "));
  const rawTitle = firstHeading
    ? firstHeading.replace(/^#+\s*/, "")
    : `OpenCode ${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}`;
  const safeTitle =
    rawTitle.replace(/[\\/:*?"<>|#^[\]]+/g, " ").trim().slice(0, 64) ||
    t("OpenCode note");

  let candidate = normalizePath(
    folderPath ? `${folderPath}/${safeTitle}.md` : `${safeTitle}.md`,
  );
  let suffix = 2;
  while (app.vault.getAbstractFileByPath(candidate)) {
    candidate = normalizePath(
      folderPath
        ? `${folderPath}/${safeTitle} ${suffix}.md`
        : `${safeTitle} ${suffix}.md`,
    );
    suffix++;
  }

  const created = await app.vault.create(candidate, text);
  await app.workspace.getLeaf(false).openFile(created);
  new Notice(t("Note created: {0}", created.path));
  return created;
}
