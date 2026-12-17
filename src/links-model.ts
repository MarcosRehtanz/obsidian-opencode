/**
 * Consultas sobre los enlaces entre notas. El índice lo arma y lo mantiene
 * Obsidian (es el mismo que dibuja la vista gráfica); acá solo se lo lee.
 */

/** Nombre con el que OpenCode ve estas herramientas. */
export const LINK_TOOLS_SERVER = "obsidian_links";

/** Nota → destino → cantidad de enlaces. */
export type LinkCounts = Record<string, Record<string, number>>;

export interface LinkIndex {
  /** Enlaces a archivos que existen. */
  resolved: LinkCounts;
  /** Enlaces a notas que no existen. */
  unresolved: LinkCounts;
  /** Rutas de todas las notas. */
  notes: string[];
}

export interface LinkCount {
  path: string;
  count: number;
}

const byPath = (a: LinkCount, b: LinkCount) => a.path.localeCompare(b.path);

function toList(counts: Record<string, number> | undefined): LinkCount[] {
  return Object.entries(counts ?? {})
    .map(([path, count]) => ({ path, count }))
    .sort(byPath);
}

/** Quién enlaza a `target`, sin contar los enlaces de una nota a sí misma. */
export function linksTo(counts: LinkCounts, target: string): LinkCount[] {
  return Object.entries(counts)
    .filter(([source, links]) => source !== target && typeof links[target] === "number")
    .map(([path, links]) => ({ path, count: links[target] }))
    .sort(byPath);
}

/** A qué archivos enlaza `source`, sin contarse a sí misma. */
export function linksFrom(counts: LinkCounts, source: string): LinkCount[] {
  return toList(counts[source]).filter((l) => l.path !== source);
}

/** Notas a las que no enlaza ninguna otra. */
export function orphanNotes(index: LinkIndex): string[] {
  const linked = new Set<string>();
  for (const [source, links] of Object.entries(index.resolved)) {
    for (const target of Object.keys(links)) if (target !== source) linked.add(target);
  }
  return index.notes.filter((p) => !linked.has(p)).sort((a, b) => a.localeCompare(b));
}

/** Notas que no existen y quién las enlaza; primero las más enlazadas. */
export function brokenLinks(index: LinkIndex): Array<{ target: string; sources: string[] }> {
  const out = new Map<string, string[]>();
  for (const [source, links] of Object.entries(index.unresolved)) {
    for (const target of Object.keys(links)) {
      const sources = out.get(target);
      if (sources) sources.push(source);
      else out.set(target, [source]);
    }
  }
  return [...out]
    .map(([target, sources]) => ({ target, sources: sources.sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => b.sources.length - a.sources.length || a.target.localeCompare(b.target));
}

/** Un paso del camino entre dos notas. `forward`: la nota anterior enlaza a esta. */
export interface PathStep {
  path: string;
  forward: boolean;
}

/**
 * El camino más corto entre dos notas, siguiendo los enlaces en cualquier
 * sentido. `null` si no están conectadas.
 */
export function pathBetween(resolved: LinkCounts, from: string, to: string): PathStep[] | null {
  const neighbors = new Map<string, Map<string, boolean>>();
  const add = (a: string, b: string, forward: boolean) => {
    let links = neighbors.get(a);
    if (!links) {
      links = new Map<string, boolean>();
      neighbors.set(a, links);
    }
    // Si se enlazan las dos, vale el sentido de la lectura.
    links.set(b, forward || (links.get(b) ?? false));
  };
  for (const [source, links] of Object.entries(resolved)) {
    for (const target of Object.keys(links)) {
      if (target === source) continue;
      add(source, target, true);
      add(target, source, false);
    }
  }
  const previous = new Map<string, { path: string; forward: boolean } | null>([[from, null]]);
  const queue = [from];
  for (let i = 0; i < queue.length && !previous.has(to); i++) {
    for (const [next, forward] of neighbors.get(queue[i]) ?? []) {
      if (previous.has(next)) continue;
      previous.set(next, { path: queue[i], forward });
      queue.push(next);
    }
  }
  if (!previous.has(to)) return null;
  const steps: PathStep[] = [];
  for (let at = to; ; ) {
    const step = previous.get(at);
    steps.unshift({ path: at, forward: step?.forward ?? true });
    if (!step) return steps;
    at = step.path;
  }
}

/** Busca cualquiera de los nombres como palabra entera, sin distinguir mayúsculas. */
export function mentionPattern(names: string[]): RegExp | null {
  const escaped = names
    .map((n) => n.trim())
    .filter((n) => n.length > 1)
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (escaped.length === 0) return null;
  return new RegExp(`(?:^|[^\\p{L}\\p{N}_])(?:${escaped.join("|")})(?![\\p{L}\\p{N}_])`, "giu");
}

/** El texto sin sus enlaces: `[[Plan de riego]]` no es una mención de «Plan». */
export function withoutLinks(text: string): string {
  return text.replace(/!?\[\[[^\]\n]*\]\]/g, " ").replace(/\]\([^)\n]*\)/g, "] ");
}

/**
 * Notas a las que enlaza `source`, las más enlazadas primero. Solo notas
 * (`.md`) que existen; no se cuenta a sí misma.
 */
export function linkedNotes(resolved: LinkCounts, source: string, limit: number): { notes: string[]; total: number } {
  const all = linksFrom(resolved, source)
    .filter((l) => l.path.toLowerCase().endsWith(".md"))
    .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
    .map((l) => l.path);
  return { notes: all.slice(0, limit), total: all.length };
}
