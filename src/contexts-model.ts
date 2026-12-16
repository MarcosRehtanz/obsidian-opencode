/**
 * Lógica pura de los contextos.
 *
 * Un contexto es una nota común del vault con la propiedad
 * `opencode: context` (o `contexto`). Su cuerpo tiene dos secciones que el
 * plugin lee y escribe; el resto de la nota se deja como está:
 *
 *   ## Instruction            (o «Instrucción»)
 *   Qué tiene que hacer el agente con estas notas.
 *
 *   ## Included notes         (o «Notas incluidas»)
 *   - [[ruta/de/la nota]]
 *
 * Se leen los dos idiomas. Al guardar se conservan los títulos que ya tiene la
 * nota; las notas nuevas usan el idioma de la interfaz.
 */

import { locale, t } from "./i18n";

export const CONTEXT_PROPERTY = "opencode";
const CONTEXT_VALUES = ["context", "contexto"];
/** Prefijo de las entradas de instrucciones que pone el plugin en la sesión. */
export const ENTRY_PREFIX = "obsidian-ctx-";

const INSTRUCTION_RE = /^##\s+(instruction|instrucci[oó]n)\s*$/i;
const NOTES_RE = /^##\s+(included notes|notas incluidas)\s*$/i;
const WIKILINK_RE = /\[\[([^\]|#^]+)(?:[#^][^\]|]*)?(?:\|[^\]]*)?\]\]/g;

export interface ContextBody {
  instruction: string;
  /** Destinos de los enlaces de «Notas incluidas», tal como están escritos. */
  links: string[];
}

export function isContextFrontmatter(fm: unknown): boolean {
  if (!fm || typeof fm !== "object") return false;
  const v = (fm as Record<string, unknown>)[CONTEXT_PROPERTY];
  return typeof v === "string" && CONTEXT_VALUES.includes(v.trim().toLowerCase());
}

/** Separa encabezado YAML y cuerpo (el encabezado incluye sus `---`). */
export function splitNote(text: string): { frontmatter: string; body: string } {
  const m = text.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!m) return { frontmatter: "", body: text };
  return { frontmatter: m[0], body: text.slice(m[0].length) };
}

interface Section {
  start: number; // línea del título
  end: number; // primera línea después de la sección
}

function findSection(lines: string[], re: RegExp): Section | null {
  const start = lines.findIndex((l) => re.test(l.trim()));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !/^#{1,2}\s/.test(lines[end])) end++;
  return { start, end };
}

export function parseContextBody(body: string): ContextBody {
  const lines = body.split(/\r?\n/);
  const instr = findSection(lines, INSTRUCTION_RE);
  const notes = findSection(lines, NOTES_RE);
  const instruction = instr
    ? lines.slice(instr.start + 1, instr.end).join("\n").trim()
    : "";
  const links: string[] = [];
  if (notes) {
    const text = lines.slice(notes.start + 1, notes.end).join("\n");
    for (const m of text.matchAll(WIKILINK_RE)) {
      const target = m[1].trim();
      if (target && !links.includes(target)) links.push(target);
    }
  }
  return { instruction, links };
}

/** Reescribe (o agrega) las dos secciones; el resto del cuerpo no cambia. */
export function updateContextBody(
  body: string,
  instruction: string,
  links: string[],
): string {
  let lines = body.replace(/\r\n/g, "\n").split("\n");

  const replace = (re: RegExp, heading: string, content: string[]): void => {
    const s = findSection(lines, re);
    const block = [s ? lines[s.start] : `## ${heading}`, ...content, ""];
    if (s) {
      lines = [...lines.slice(0, s.start), ...block, ...lines.slice(s.end)];
    } else {
      while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
      if (lines.length > 0) lines.push("");
      lines.push(...block);
    }
  };

  replace(INSTRUCTION_RE, t("Instruction"), [instruction.trim()]);
  replace(NOTES_RE, t("Included notes"), [
    ...(links.length > 0 ? links.map((l) => `- [[${l}]]`) : [t("None yet.")]),
  ]);

  while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  return lines.join("\n") + "\n";
}

/** Texto de una nota de contexto nueva. `extraFrontmatter` son líneas YAML. */
export function newContextNote(
  instruction: string,
  extraFrontmatter: string,
  date: string,
): string {
  const extra = extraFrontmatter
    .replace(/\{\{\s*(date|fecha)\s*\}\}/g, date)
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "" && !/^opencode\s*:/.test(l));
  const fm = ["---", `${CONTEXT_PROPERTY}: ${locale() === "es" ? "contexto" : "context"}`, ...extra, "---", ""].join("\n");
  return fm + updateContextBody("", instruction, []);
}

/** Hash corto y estable (FNV-1a de 32 bits) para claves de la API. */
function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Clave de la entrada de instrucciones para un contexto. La API exige
 * `^[a-z0-9][a-z0-9._-]*$`.
 */
export function contextEntryKey(path: string): string {
  const base = (path.split("/").pop() ?? path).replace(/\.md$/i, "");
  const slug = base
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${ENTRY_PREFIX}${slug || "contexto"}-${shortHash(path)}`;
}

export interface ContextEntryNote {
  path: string;
  content: string;
}

/**
 * Bytes con que OpenCode mide una entrada: el valor codificado en JSON (cada
 * salto de línea o comilla escapada cuenta doble), sin las comillas externas.
 */
export function entryBytes(text: string): number {
  return utf8Bytes(JSON.stringify(text)) - 2;
}

/** Límite de OpenCode 2.5 por entrada de instrucciones (bytes, ver `entryBytes`). */
export const MAX_ENTRY_BYTES = 262144;
/** Margen para el encabezado de continuación. */
const PART_BUDGET = MAX_ENTRY_BYTES - 1024;

/** Clave de la parte `index` (0 = la principal). */
export function partKey(key: string, index: number): string {
  return index === 0 ? key : `${key}.${index + 1}`;
}

/** Clave principal a partir de la clave de una parte. */
export function baseEntryKey(key: string): string {
  return key.replace(/\.\d+$/, "");
}

/** Corta un texto en trozos de hasta `budget` bytes, preferentemente en saltos de línea. */
function splitByBytes(text: string, budget: number): string[] {
  const out: string[] = [];
  let current = "";
  let currentBytes = 0;
  for (const line of text.split(/(?<=\n)/)) {
    const bytes = entryBytes(line);
    if (bytes > budget) {
      // Línea gigante: se corta por caracteres.
      if (current) out.push(current);
      current = "";
      currentBytes = 0;
      let chunk = "";
      let chunkBytes = 0;
      for (const ch of line) {
        const b = entryBytes(ch);
        if (chunkBytes + b > budget) {
          out.push(chunk);
          chunk = "";
          chunkBytes = 0;
        }
        chunk += ch;
        chunkBytes += b;
      }
      current = chunk;
      currentBytes = chunkBytes;
      continue;
    }
    if (currentBytes + bytes > budget) {
      out.push(current);
      current = "";
      currentBytes = 0;
    }
    current += line;
    currentBytes += bytes;
  }
  if (current) out.push(current);
  return out;
}

/**
 * Texto del contexto partido en entradas que respetan el límite de OpenCode.
 * Corta entre notas; dentro de una nota solo si ella sola no entra.
 */
export function buildContextEntryParts(
  name: string,
  instruction: string,
  notes: ContextEntryNote[],
  budget = PART_BUDGET,
): string[] {
  const head = [t("# Context “{0}” (from Obsidian)", name)];
  if (instruction.trim()) head.push("", instruction.trim());
  const blocks = [head.join("\n") + "\n"];
  for (const n of notes) {
    blocks.push(t("\n## Note: {0}\n\n{1}\n", n.path, n.content.trim()));
  }

  const parts: string[] = [];
  let current = "";
  for (const block of blocks) {
    if (entryBytes(current) + entryBytes(block) <= budget) {
      current += block;
      continue;
    }
    if (entryBytes(block) <= budget) {
      if (current) parts.push(current);
      current = block;
    } else {
      // Nota más grande que una parte: se corta seguida de lo acumulado.
      const pieces = splitByBytes(current + block, budget);
      parts.push(...pieces.slice(0, -1));
      current = pieces[pieces.length - 1] ?? "";
    }
  }
  if (current) parts.push(current);

  return parts.map((p, i) =>
    i === 0 ? p : t("# Context “{0}” (continued {1}/{2})\n\n{3}", name, i + 1, parts.length, p),
  );
}

/** Texto que recibe el modelo para un contexto. */
export function buildContextEntry(
  name: string,
  instruction: string,
  notes: ContextEntryNote[],
): string {
  const parts = [t("# Context “{0}” (from Obsidian)", name)];
  if (instruction.trim()) parts.push("", instruction.trim());
  for (const n of notes) {
    parts.push("", t("## Note: {0}", n.path), "", n.content.trim());
  }
  return parts.join("\n") + "\n";
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Tokens aproximados: bytes / 4. */
export function estimateTokens(bytes: number): number {
  return Math.ceil(bytes / 4);
}

export function formatKB(bytes: number): string {
  const kb = bytes / 1024;
  return `${kb.toLocaleString(locale(), { maximumFractionDigits: 1, minimumFractionDigits: kb < 10 ? 1 : 0 })} KB`;
}

export function formatTokens(tokens: number): string {
  return tokens.toLocaleString(locale());
}

/**
 * Qué entradas hay que poner y cuáles quitar para que la sesión tenga
 * exactamente `desired`. Solo toca claves con `ENTRY_PREFIX`.
 */
export function diffEntries(
  existingKeys: string[],
  desiredKeys: string[],
): { remove: string[]; put: string[] } {
  const desired = new Set(desiredKeys);
  return {
    remove: existingKeys.filter((k) => k.startsWith(ENTRY_PREFIX) && !desired.has(k)),
    put: desiredKeys,
  };
}

/** Actualiza asignaciones cuando una nota de contexto se renombra o se borra. */
export function renameInAssignments(
  assignments: Record<string, string[]>,
  oldPath: string,
  newPath: string | null,
): { assignments: Record<string, string[]>; changed: boolean } {
  let changed = false;
  const out: Record<string, string[]> = {};
  for (const [agent, paths] of Object.entries(assignments)) {
    const next: string[] = [];
    for (const p of paths) {
      if (p === oldPath) {
        changed = true;
        if (newPath && !next.includes(newPath)) next.push(newPath);
      } else if (!next.includes(p)) {
        next.push(p);
      }
    }
    out[agent] = next;
  }
  return { assignments: out, changed };
}
