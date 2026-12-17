import { VaultTool } from "./tool-server";
import {
  LinkCount,
  LinkIndex,
  brokenLinks,
  linksFrom,
  linksTo,
  mentionPattern,
  orphanNotes,
  pathBetween,
  withoutLinks,
} from "./links-model";

/** Lo que las herramientas necesitan del vault. */
export interface LinkSource {
  index(): LinkIndex;
  /** Ruta del archivo al que lleva un nombre, una ruta o un `[[enlace]]`. */
  resolve(name: string): string | null;
  /** Ruta de una carpeta del vault (`""` es la raíz), o `null` si no existe. */
  folder(name: string): string | null;
  /** Título y alias de una nota. */
  names(path: string): string[];
  read(path: string): Promise<string>;
}

export const LINK_TOOLS_INSTRUCTIONS =
  "Links between the notes of this Obsidian vault, from Obsidian's own index. " +
  "Use these tools instead of searching or reading files to find out which notes link to a note, " +
  "how notes are connected, which notes are orphans and which links are broken. " +
  "They return paths, not content: read only the notes you need.";

const MAX_LINES = 100;

function list(lines: string[]): string {
  const shown = lines.slice(0, MAX_LINES).map((l) => `- ${l}`);
  if (lines.length > MAX_LINES) {
    shown.push(`… and ${lines.length - MAX_LINES} more. Use a folder to narrow the list.`);
  }
  return shown.join("\n");
}

const counted = (l: LinkCount) => (l.count > 1 ? `${l.path} (${l.count} links)` : l.path);

function section(title: string, lines: string[]): string {
  return lines.length > 0 ? `${title} (${lines.length}):\n${list(lines)}` : `${title}: none`;
}

function text(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`Missing "${key}".`);
  return value.trim();
}

const NOTE = { type: "string", description: "Note name, path or [[link]]" };
const FOLDER = { type: "string", description: "Only notes in this folder (optional)" };

const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
});

export function linkTools(source: LinkSource): VaultTool[] {
  /** Filtro por carpeta; sin carpeta pasa todo. Si no existe, avisa: «ninguna» sería falso. */
  const inFolder = (args: Record<string, unknown>): ((path: string) => boolean) => {
    const name = typeof args.folder === "string" ? args.folder.trim() : "";
    if (!name) return () => true;
    const folder = source.folder(name);
    if (folder === null) throw new Error(`There is no folder called "${name}" in this vault.`);
    return folder ? (path) => path.startsWith(`${folder}/`) : () => true;
  };

  const find = (name: string): string => {
    const path = source.resolve(name);
    if (path) return path;
    const index = source.index();
    const plain = name.replace(/^\[\[|\]\]$/g, "").split(/[|#]/)[0].replace(/\.md$/i, "").toLowerCase();
    const broken = brokenLinks(index).find((b) => `/${b.target.toLowerCase()}`.endsWith(`/${plain}`));
    if (broken) {
      throw new Error(`"${broken.target}" does not exist, but these notes link to it:\n${list(broken.sources)}`);
    }
    const base = plain.split("/").pop() ?? plain;
    const similar = index.notes.filter((p) => base && p.toLowerCase().includes(base)).slice(0, 5);
    throw new Error(
      `There is no note called "${name}".` + (similar.length > 0 ? ` Similar:\n${list(similar)}` : ""),
    );
  };

  return [
    {
      name: "note_links",
      description:
        "Notes that link to a note (backlinks), files it links to, and its links to notes that don't exist.",
      inputSchema: schema({ note: NOTE }, ["note"]),
      run: async (args) => {
        const path = find(text(args, "note"));
        const { resolved, unresolved } = source.index();
        return [
          path,
          section("Linked from", linksTo(resolved, path).map(counted)),
          section("Links to", linksFrom(resolved, path).map(counted)),
          section("Links to notes that don't exist", linksFrom(unresolved, path).map(counted)),
        ].join("\n\n");
      },
    },
    {
      name: "path_between",
      description: "How two notes are connected: the shortest chain of links between them, in either direction.",
      inputSchema: schema({ from: NOTE, to: NOTE }, ["from", "to"]),
      run: async (args) => {
        const from = find(text(args, "from"));
        const to = find(text(args, "to"));
        if (from === to) return "Both names lead to the same note.";
        const steps = pathBetween(source.index().resolved, from, to);
        if (!steps) return `No chain of links connects ${from} and ${to}.`;
        return steps
          .map((s, i) => (i === 0 ? s.path : s.forward ? `→ links to ${s.path}` : `← is linked from ${s.path}`))
          .join("\n");
      },
    },
    {
      name: "unlinked_mentions",
      description: "Notes that mention a note by its title or aliases but don't link to it.",
      inputSchema: schema({ note: NOTE, folder: FOLDER }, ["note"]),
      run: async (args) => {
        const path = find(text(args, "note"));
        const names = source.names(path);
        const pattern = mentionPattern(names);
        if (!pattern) return `The title of ${path} is too short to search for.`;
        const keep = inFolder(args);
        const { notes, resolved } = source.index();
        const linked = new Set([path, ...linksTo(resolved, path).map((l) => l.path)]);
        const found: LinkCount[] = [];
        for (const note of notes.filter((n) => !linked.has(n) && keep(n))) {
          const count = withoutLinks(await source.read(note)).match(pattern)?.length ?? 0;
          if (count > 0) found.push({ path: note, count });
        }
        found.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
        return section(
          `Notes that mention ${names.map((n) => `"${n}"`).join(" or ")} without linking to ${path}`,
          found.map((l) => `${l.path} (${l.count})`),
        );
      },
    },
    {
      name: "orphan_notes",
      description: "Notes that no other note links to.",
      inputSchema: schema({ folder: FOLDER }),
      run: async (args) => section("Notes with no incoming links", orphanNotes(source.index()).filter(inFolder(args))),
    },
    {
      name: "broken_links",
      description: "Links to notes that don't exist, with the notes that contain them.",
      inputSchema: schema({ folder: FOLDER }),
      run: async (args) => {
        const keep = inFolder(args);
        const broken = brokenLinks(source.index())
          .map((b) => ({ ...b, sources: b.sources.filter(keep) }))
          .filter((b) => b.sources.length > 0);
        return section(
          "Notes that don't exist",
          broken.map((b) => {
            const more = b.sources.length > 5 ? ` and ${b.sources.length - 5} more` : "";
            return `${b.target} ← ${b.sources.slice(0, 5).join(", ")}${more}`;
          }),
        );
      },
    },
  ];
}
