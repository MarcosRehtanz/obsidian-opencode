import { App, TFile, TFolder, normalizePath } from "obsidian";
import type OpenCodePlugin from "./main";
import {
  baseEntryKey,
  buildContextEntryParts,
  partKey,
  contextEntryKey,
  isContextFrontmatter,
  newContextNote,
  parseContextBody,
  splitNote,
  updateContextBody,
  utf8Bytes,
} from "./contexts-model";
import { t } from "./i18n";

export interface ContextNoteRef {
  /** Destino del enlace tal como está escrito. */
  link: string;
  /** Nota resuelta, o `null` si el enlace está roto. */
  file: TFile | null;
  bytes: number;
}

export interface ContextInfo {
  file: TFile;
  name: string;
  instruction: string;
  notes: ContextNoteRef[];
  /** Bytes aproximados que recibe el modelo (instrucción + notas). */
  totalBytes: number;
}

export const VAULT_RULES_FILE = "AGENTS.md";

function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Notas de contexto: lectura, escritura y armado del texto para la sesión. */
export class ContextStore {
  constructor(
    private app: App,
    private plugin: OpenCodePlugin,
  ) {}

  /** Todas las notas de contexto (`opencode: context` o `contexto`), por nombre. */
  list(): TFile[] {
    return this.app.vault
      .getMarkdownFiles()
      .filter((f) =>
        isContextFrontmatter(this.app.metadataCache.getFileCache(f)?.frontmatter),
      )
      .sort((a, b) => a.basename.localeCompare(b.basename));
  }

  getFile(path: string): TFile | null {
    const f = this.app.vault.getAbstractFileByPath(path);
    return f instanceof TFile ? f : null;
  }

  async read(file: TFile): Promise<ContextInfo> {
    const text = await this.app.vault.cachedRead(file);
    const { instruction, links } = parseContextBody(splitNote(text).body);
    const notes: ContextNoteRef[] = links.map((link) => {
      const target = this.app.metadataCache.getFirstLinkpathDest(link, file.path);
      return { link, file: target, bytes: target ? target.stat.size : 0 };
    });
    const totalBytes =
      utf8Bytes(instruction) + notes.reduce((sum, n) => sum + n.bytes, 0);
    return { file, name: file.basename, instruction, notes, totalBytes };
  }

  /** Destino de enlace para una nota: ruta desde la raíz, sin `.md`. */
  linkFor(file: TFile): string {
    return file.path.replace(/\.md$/i, "");
  }

  async save(file: TFile, instruction: string, links: string[]): Promise<void> {
    await this.app.vault.process(file, (text) => {
      const { frontmatter, body } = splitNote(text);
      return frontmatter + updateContextBody(body, instruction, links);
    });
  }

  /** Carpeta para contextos nuevos: el ajuste o la de notas nuevas de Obsidian. */
  newContextFolder(): string {
    const setting = this.plugin.settings.contextFolder.trim();
    if (setting) return normalizePath(setting);
    return this.app.fileManager.getNewFileParent("").path;
  }

  async create(name: string): Promise<TFile> {
    const folder = this.newContextFolder();
    const path = normalizePath(folder && folder !== "/" ? `${folder}/${name}.md` : `${name}.md`);
    if (this.app.vault.getAbstractFileByPath(path)) {
      throw new Error(t("{0} already exists", path));
    }
    if (folder && folder !== "/" && !(this.app.vault.getAbstractFileByPath(folder) instanceof TFolder)) {
      await this.app.vault.createFolder(folder);
    }
    return this.app.vault.create(
      path,
      newContextNote("", this.plugin.settings.contextFrontmatter, today()),
    );
  }

  async rename(file: TFile, newName: string): Promise<void> {
    const dir = file.parent?.path;
    const path = normalizePath(dir && dir !== "/" ? `${dir}/${newName}.md` : `${newName}.md`);
    await this.app.fileManager.renameFile(file, path);
  }

  async trash(file: TFile): Promise<void> {
    await this.app.fileManager.trashFile(file);
  }

  vaultRules(): TFile | null {
    return this.getFile(VAULT_RULES_FILE);
  }

  isHeavy(bytes: number): boolean {
    return bytes >= this.plugin.settings.heavyContextKB * 1024;
  }

  /** Contextos asignados a un agente que todavía existen. */
  assignedTo(agentId: string): TFile[] {
    const paths = this.plugin.settings.contextAssignments[agentId] ?? [];
    return paths
      .map((p) => this.getFile(p))
      .filter((f): f is TFile => f !== null);
  }

  /** Agentes que usan un contexto. */
  agentsUsing(path: string): string[] {
    return Object.entries(this.plugin.settings.contextAssignments)
      .filter(([, paths]) => paths.includes(path))
      .map(([agent]) => agent)
      .sort();
  }

  async setAssigned(agentId: string, path: string, assigned: boolean): Promise<void> {
    const map = this.plugin.settings.contextAssignments;
    const current = map[agentId] ?? [];
    const next = assigned
      ? current.includes(path) ? current : [...current, path]
      : current.filter((p) => p !== path);
    if (next.length > 0) map[agentId] = next;
    else delete map[agentId];
    await this.plugin.saveSettings();
  }

  /**
   * Entradas de instrucciones de un contexto: una, o varias si supera el
   * límite de OpenCode por entrada.
   */
  async buildEntries(file: TFile): Promise<{ entries: Array<{ key: string; value: string }>; info: ContextInfo }> {
    const info = await this.read(file);
    const notes = [];
    for (const n of info.notes) {
      if (!n.file) continue;
      notes.push({ path: n.file.path, content: await this.app.vault.cachedRead(n.file) });
    }
    const key = contextEntryKey(file.path);
    const parts = buildContextEntryParts(info.name, info.instruction, notes);
    return {
      entries: parts.map((value, i) => ({ key: partKey(key, i), value })),
      info,
    };
  }

  /** Busca el contexto que corresponde a una clave de la sesión. */
  fileForKey(key: string): TFile | null {
    const base = baseEntryKey(key);
    return this.list().find((f) => contextEntryKey(f.path) === base) ?? null;
  }
}
