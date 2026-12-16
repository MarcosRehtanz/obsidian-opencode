import { App, MarkdownView, TFile, normalizePath } from "obsidian";
import { FileChange, FileState, revertChanges, toLf } from "./changes-model";

/**
 * Deshace (o rehace) los cambios de un archivo del vault. Devuelve `false`, sin
 * tocar nada, si el archivo cambió y no se puede hacer sin perder algo.
 */
export async function applyChanges(app: App, rawPath: string, changes: FileChange[], redo = false): Promise<boolean> {
  const { vault, fileManager } = app;
  const { adapter } = vault;
  const path = normalizePath(rawPath);
  if (path.split("/").includes("..")) return false;

  // Lo que está escrito en un editor y todavía no se guardó también cuenta. Si no
  // hay nada pendiente no se guarda: Obsidian cambiaría los saltos de línea de Windows.
  const saved: FileState = (await adapter.exists(path)) ? await adapter.read(path) : null;
  for (const { view } of app.workspace.getLeavesOfType("markdown")) {
    if (!(view instanceof MarkdownView) || view.file?.path !== path) continue;
    if (saved === null || toLf(view.getViewData()) !== toLf(saved)) await view.save();
  }

  // Las carpetas ocultas (`.opencode`) no están en el índice de Obsidian.
  const indexed = vault.getAbstractFileByPath(path);
  const file = indexed instanceof TFile ? indexed : null;
  const current: FileState = (await adapter.exists(path)) ? await adapter.read(path) : null;
  const target = revertChanges(current, changes, redo);
  // Si lo contrario sí se puede, es que ya estaba deshecho (o rehecho).
  if (target === undefined) return revertChanges(current, changes, !redo) !== undefined;
  if (target === current) return true;

  if (target === null) {
    if (file) await fileManager.trashFile(file);
    else if (!(await adapter.trashSystem(path))) await adapter.trashLocal(path);
    return true;
  }
  if (current === null) {
    const dir = path.split("/").slice(0, -1).join("/");
    if (dir && !(await adapter.exists(dir))) await adapter.mkdir(dir);
    await adapter.write(path, target);
    return true;
  }

  // Se vuelve a calcular al escribir, por si cambió desde la lectura.
  let ok = true;
  const rewrite = (data: string): string => {
    const next = revertChanges(data, changes, redo);
    ok = typeof next === "string";
    return typeof next === "string" ? next : data;
  };
  if (file) await vault.process(file, rewrite);
  else await adapter.process(path, rewrite);
  return ok;
}
