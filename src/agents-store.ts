import { promises as fs } from "fs";
import * as path from "path";
import { App, normalizePath } from "obsidian";
import { configDir } from "./platform";

export type FileAgentSource = "vault" | "global";

export interface AgentFileEntry {
  name: string;
  source: FileAgentSource;
}

/** Carpeta de agentes del vault (convención de OpenCode, no del vault). */
export const VAULT_AGENTS_DIR = ".opencode/agents";

export function globalAgentsDir(): string {
  return path.join(configDir(), "opencode", "agents");
}

/**
 * Lee y escribe los archivos de agentes. Los del vault pasan por el adaptador
 * de Obsidian (llega a carpetas ocultas); los globales están fuera del vault y
 * se manejan con `fs`.
 */
export class AgentStore {
  constructor(private app: App) {}

  private vaultPath(name: string): string {
    return normalizePath(`${VAULT_AGENTS_DIR}/${name}.md`);
  }

  private globalPath(name: string): string {
    return path.join(globalAgentsDir(), `${name}.md`);
  }

  /** Ruta para mostrar al usuario. */
  displayPath(entry: AgentFileEntry): string {
    return entry.source === "vault"
      ? this.vaultPath(entry.name)
      : `~/.config/opencode/agents/${entry.name}.md`;
  }

  async list(): Promise<AgentFileEntry[]> {
    const out: AgentFileEntry[] = [];
    const adapter = this.app.vault.adapter;
    if (await adapter.exists(VAULT_AGENTS_DIR)) {
      const listing = await adapter.list(VAULT_AGENTS_DIR);
      for (const file of listing.files) {
        const base = file.split("/").pop() ?? "";
        if (base.endsWith(".md")) out.push({ name: base.slice(0, -3), source: "vault" });
      }
    }
    try {
      for (const base of await fs.readdir(globalAgentsDir())) {
        if (base.endsWith(".md")) out.push({ name: base.slice(0, -3), source: "global" });
      }
    } catch {
      // Sin carpeta global: no hay agentes globales.
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async read(entry: AgentFileEntry): Promise<string> {
    return entry.source === "vault"
      ? this.app.vault.adapter.read(this.vaultPath(entry.name))
      : fs.readFile(this.globalPath(entry.name), "utf8");
  }

  async exists(entry: AgentFileEntry): Promise<boolean> {
    if (entry.source === "vault") {
      return this.app.vault.adapter.exists(this.vaultPath(entry.name));
    }
    try {
      await fs.access(this.globalPath(entry.name));
      return true;
    } catch {
      return false;
    }
  }

  async write(entry: AgentFileEntry, text: string): Promise<void> {
    if (entry.source === "vault") {
      const adapter = this.app.vault.adapter;
      if (!(await adapter.exists(VAULT_AGENTS_DIR))) {
        await adapter.mkdir(VAULT_AGENTS_DIR);
      }
      await adapter.write(this.vaultPath(entry.name), text);
    } else {
      await fs.mkdir(globalAgentsDir(), { recursive: true });
      await fs.writeFile(this.globalPath(entry.name), text, "utf8");
    }
  }

  async rename(entry: AgentFileEntry, newName: string): Promise<void> {
    if (entry.source === "vault") {
      await this.app.vault.adapter.rename(
        this.vaultPath(entry.name),
        this.vaultPath(newName),
      );
    } else {
      await fs.rename(this.globalPath(entry.name), this.globalPath(newName));
    }
  }

  /** Manda el archivo a la papelera (del sistema o, si falla, la del vault). */
  async trash(entry: AgentFileEntry): Promise<void> {
    if (entry.source === "vault") {
      const adapter = this.app.vault.adapter;
      const p = this.vaultPath(entry.name);
      if (!(await adapter.trashSystem(p))) {
        await adapter.trashLocal(p);
      }
      return;
    }
    const p = this.globalPath(entry.name);
    try {
      const { shell } = require("electron") as { shell: { trashItem(p: string): Promise<void> } };
      await shell.trashItem(p);
    } catch {
      await fs.rename(p, `${p}.deleted`);
    }
  }
}
