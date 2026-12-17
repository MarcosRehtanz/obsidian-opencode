import { App, TFile, getLinkpath, normalizePath, parseFrontMatterAliases } from "obsidian";
import { LinkIndex } from "./links-model";
import { LinkSource } from "./links-tools";
import { pathInside, samePath } from "./platform";

/** Los enlaces del vault, tal como los tiene Obsidian en memoria. */
export class VaultLinks implements LinkSource {
  constructor(
    private app: App,
    private vaultPath: string,
  ) {}

  index(): LinkIndex {
    const { resolvedLinks, unresolvedLinks } = this.app.metadataCache;
    return {
      resolved: resolvedLinks,
      unresolved: unresolvedLinks,
      notes: this.app.vault.getMarkdownFiles().map((f) => f.path),
    };
  }

  resolve(name: string): string | null {
    const link = getLinkpath(name.replace(/^\[\[|\]\]$/g, "").split("|")[0]).trim();
    if (!link) return null;
    // Los agentes suelen usar rutas absolutas.
    const path = normalizePath(pathInside(link, this.vaultPath) ?? link);
    const file =
      this.app.vault.getFileByPath(path) ??
      this.app.vault.getFileByPath(`${path}.md`) ??
      this.app.metadataCache.getFirstLinkpathDest(path.replace(/\.md$/i, ""), "");
    return file?.path ?? null;
  }

  folder(name: string): string | null {
    if (samePath(name.replace(/[\\/]+$/, ""), this.vaultPath)) return "";
    const path = normalizePath((pathInside(name, this.vaultPath) ?? name).replace(/^\.(?=[\\/]|$)/, ""));
    if (path === "/" || path === "") return "";
    const exact = this.app.vault.getFolderByPath(path);
    if (exact) return exact.path;
    const lower = path.toLowerCase();
    return this.app.vault.getAllFolders().find((f) => f.path.toLowerCase() === lower)?.path ?? null;
  }

  names(path: string): string[] {
    const file = this.app.vault.getFileByPath(path);
    if (!file) return [];
    const aliases = parseFrontMatterAliases(this.app.metadataCache.getFileCache(file)?.frontmatter ?? null);
    return [...new Set([file.basename, ...(aliases ?? [])])];
  }

  async read(path: string): Promise<string> {
    const file = this.app.vault.getAbstractFileByPath(path);
    return file instanceof TFile ? this.app.vault.cachedRead(file) : "";
  }
}
