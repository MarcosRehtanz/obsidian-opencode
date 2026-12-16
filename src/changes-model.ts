/**
 * Cambios de archivos hechos por el agente: leerlos, mostrarlos y deshacerlos.
 *
 * Se trabaja con parches y no con los textos «antes/después» que manda OpenCode:
 * esos textos se arman leyendo la nota actual, así que dejan de valer si la nota
 * cambió. Un parche se puede revertir aunque se haya editado otra parte.
 *
 * Los textos se tratan como `text.split("\n")`: si terminan en salto de línea,
 * el último elemento es "" y se marca con `eof`.
 */

export interface DiffLine {
  kind: " " | "-" | "+";
  text: string;
  /** Final del archivo después del último salto de línea: no es una línea visible. */
  eof?: boolean;
}

export interface Hunk {
  /** Primera línea en cada versión, desde 0. */
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

export interface FileChange {
  /** Ruta tal como la informa OpenCode: absoluta o relativa al vault. */
  path: string;
  status: "added" | "modified" | "deleted";
  hunks: Hunk[];
  /** Contenido completo del archivo creado o eliminado. */
  text?: string;
  /** Se reemplazó todo el archivo y no se sabe qué decía antes. */
  unknownBefore?: boolean;
}

/** Contenido de un archivo; `null` = no existe. */
export type FileState = string | null;

const CONTEXT_LINES = 3;
/** Más allá de esto no se busca la diferencia mínima: se muestra todo el bloque. */
const MAX_LCS_CELLS = 1_000_000;

/** Pares de índices iguales entre `a` y `b` (subsecuencia común más larga). */
function commonPairs(a: string[], b: string[]): Array<[number, number]> {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < start; i++) pairs.push([i, i]);

  const n = endA - start;
  const m = endB - start;
  if (n > 0 && m > 0 && n * m <= MAX_LCS_CELLS) {
    const width = m + 1;
    const table = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i * width + j] =
          a[start + i] === b[start + j]
            ? table[(i + 1) * width + j + 1] + 1
            : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) pairs.push([start + i++, start + j++]);
      else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i++;
      else j++;
    }
  }

  for (let i = 0; endA + i < a.length; i++) pairs.push([endA + i, endB + i]);
  return pairs;
}

/** Diferencias entre dos textos, con unas líneas de contexto alrededor. */
export function diffHunks(oldText: string, newText: string): Hunk[] {
  const a = oldText.split("\n");
  const b = newText.split("\n");
  const isEof = (lines: string[], i: number): boolean => i === lines.length - 1 && lines[i] === "";

  // Un final de archivo solo es igual a otro final de archivo.
  const key = (lines: string[]): string[] => lines.map((l, i) => (isEof(lines, i) ? "\n" : l));
  const all: Array<DiffLine & { a: number; b: number }> = [];
  let i = 0;
  let j = 0;
  const line = (kind: DiffLine["kind"]): void => {
    const eof = kind === "+" ? isEof(b, j) : isEof(a, i);
    all.push({ kind, text: kind === "+" ? b[j] : a[i], ...(eof ? { eof } : {}), a: i, b: j });
    if (kind !== "+") i++;
    if (kind !== "-") j++;
  };
  for (const [x, y] of [...commonPairs(key(a), key(b)), [a.length, b.length] as [number, number]]) {
    while (i < x) line("-");
    while (j < y) line("+");
    if (x < a.length) line(" ");
  }

  const hunks: Hunk[] = [];
  let from = -1;
  let to = -1;
  const flush = (): void => {
    if (from < 0) return;
    const part = all.slice(from, to);
    hunks.push({
      oldStart: part[0].a,
      newStart: part[0].b,
      lines: part.map(({ kind, text, eof }) => ({ kind, text, ...(eof ? { eof } : {}) })),
    });
  };
  all.forEach((l, k) => {
    if (l.kind === " ") return;
    const lo = Math.max(0, k - CONTEXT_LINES);
    if (lo > to) {
      flush();
      from = lo;
    }
    to = Math.min(all.length, k + CONTEXT_LINES + 1);
  });
  flush();
  return hunks;
}

/** Lee un parche en formato unificado. */
export function parsePatch(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  const raw = patch.split("\n");
  let i = 0;
  while (i < raw.length) {
    const head = raw[i++].match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (!head) continue;
    let oldLeft = head[2] === undefined ? 1 : Number(head[2]);
    let newLeft = head[4] === undefined ? 1 : Number(head[4]);
    const oldEmpty = oldLeft === 0 && Number(head[1]) === 0;
    const newEmpty = newLeft === 0 && Number(head[3]) === 0;
    const lines: DiffLine[] = [];
    let oldNoEol = false;
    let newNoEol = false;
    while (i < raw.length) {
      const l = raw[i];
      const kind = l[0];
      if (kind === "\\") {
        const prev = lines[lines.length - 1]?.kind;
        if (prev !== "+") oldNoEol = true;
        if (prev !== "-") newNoEol = true;
      } else if (oldLeft <= 0 && newLeft <= 0) {
        break;
      } else if (kind === " " || kind === "-" || kind === "+") {
        lines.push({ kind, text: l.slice(1) });
        if (kind !== "+") oldLeft--;
        if (kind !== "-") newLeft--;
      } else if (l === "") {
        // Algunos parches pierden el espacio de las líneas de contexto vacías.
        lines.push({ kind: " ", text: "" });
        oldLeft--;
        newLeft--;
      } else {
        break;
      }
      i++;
    }
    // Un archivo vacío es [""]: su única «línea» es el final del archivo.
    const oldEof = oldEmpty || (!oldNoEol && newNoEol);
    const newEof = newEmpty || (!newNoEol && oldNoEol);
    const bothEof = (oldEmpty && !newNoEol) || (newEmpty && !oldNoEol);
    if (bothEof) lines.push({ kind: " ", text: "", eof: true });
    else if (oldEof) lines.push({ kind: "-", text: "", eof: true });
    else if (newEof) lines.push({ kind: "+", text: "", eof: true });
    hunks.push({
      oldStart: Math.max(0, Number(head[1]) - 1),
      newStart: Math.max(0, Number(head[3]) - 1),
      lines,
    });
  }
  return hunks;
}

/**
 * Aplica (o revierte) los bloques. Devuelve `null` si alguno no coincide con el
 * texto, sin aplicar ninguno: ante la duda no se toca la nota.
 */
export function applyHunks(text: string, hunks: Hunk[], reverse = false): string | null {
  const lines = text.split("\n");
  const fromKind = reverse ? "+" : "-";
  const toKind = reverse ? "-" : "+";
  // Del último al primero, para que no se corran las posiciones.
  for (const hunk of [...hunks].reverse()) {
    const source = hunk.lines.filter((l) => l.kind !== toKind);
    const target = hunk.lines.filter((l) => l.kind !== fromKind).map((l) => l.text);
    if (source.length === 0) return null;
    const matches = (at: number): boolean =>
      at >= 0 &&
      at + source.length <= lines.length &&
      source.every((l, k) => lines[at + k] === l.text && (!l.eof || at + k === lines.length - 1));
    let at = reverse ? hunk.newStart : hunk.oldStart;
    if (!matches(at)) {
      const found: number[] = [];
      for (let k = 0; k + source.length <= lines.length && found.length < 2; k++) {
        if (matches(k)) found.push(k);
      }
      if (found.length !== 1) return null;
      at = found[0];
    }
    lines.splice(at, source.length, ...target);
  }
  return lines.join("\n");
}

/** El mismo texto con saltos de línea `\n`. */
export function toLf(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

/**
 * Estado del archivo después de deshacer (o rehacer) los cambios, o `undefined`
 * si la nota cambió y no se puede hacer sin perder algo.
 */
export function revertChanges(current: FileState, changes: FileChange[], redo = false): FileState | undefined {
  const exact = walkChanges(current, changes, redo);
  if (exact !== undefined || current === null) return exact;
  // Obsidian pasa a `\n` los saltos de línea de Windows cuando guarda una nota: si
  // esa es la única diferencia, se puede hacer igual, con los que tiene ahora.
  const crlf = current.includes("\r\n");
  if (crlf && /(?:^|[^\r])\n/.test(current)) return undefined;
  const state = walkChanges(
    toLf(current),
    changes.map((c) => ({
      ...c,
      text: c.text === undefined ? undefined : toLf(c.text),
      hunks: c.hunks.map((h) => ({ ...h, lines: h.lines.map((l) => ({ ...l, text: l.text.replace(/\r$/, "") })) })),
    })),
    redo,
  );
  return crlf && typeof state === "string" ? state.replace(/\n/g, "\r\n") : state;
}

function walkChanges(current: FileState, changes: FileChange[], redo: boolean): FileState | undefined {
  let state = current;
  for (const c of redo ? changes : [...changes].reverse()) {
    if (c.unknownBefore) return undefined;
    if (c.status === "modified") {
      const next = state === null ? null : applyHunks(state, c.hunks, !redo);
      if (next === null) return undefined;
      state = next;
      continue;
    }
    const text = c.text ?? "";
    const before: FileState = c.status === "added" ? null : text;
    const after: FileState = c.status === "added" ? text : null;
    if (state !== (redo ? before : after)) return undefined;
    state = redo ? after : before;
  }
  return state;
}

export function countLines(hunks: Hunk[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of hunks.flatMap((h) => h.lines)) {
    if (l.eof) continue;
    if (l.kind === "+") added++;
    if (l.kind === "-") removed++;
  }
  return { added, removed };
}

/** Archivos que informa OpenCode al terminar una edición (`rawOutput.metadata.files`). */
export function changesFromMetadata(files: unknown): FileChange[] {
  if (!Array.isArray(files)) return [];
  const out: FileChange[] = [];
  for (const f of files as Array<Record<string, unknown> | null>) {
    if (!f || typeof f.file !== "string" || typeof f.patch !== "string") continue;
    const hunks = parsePatch(f.patch);
    const status = f.status === "added" || f.status === "deleted" ? f.status : "modified";
    if (status === "modified") {
      if (hunks.length > 0) out.push({ path: f.file, status, hunks });
      continue;
    }
    const keep = status === "added" ? "+" : "-";
    const lines = hunks.flatMap((h) => h.lines).filter((l) => l.kind === keep || l.eof);
    const noEol = /\n\\ No newline/.test(f.patch);
    const text = lines.filter((l) => !l.eof).map((l) => l.text).join("\n");
    out.push({ path: f.file, status, hunks, text: text === "" || noEol ? text : `${text}\n` });
  }
  return out;
}

/**
 * Cambio de la herramienta `write`, que reemplaza el archivo entero y no informa
 * qué había antes. `before` es lo leído justo antes: `undefined` = no se sabe.
 */
export function changeFromWrite(path: string, content: string, before: FileState | undefined): FileChange | null {
  if (before === content) return null;
  if (before === undefined) {
    return { path, status: "modified", hunks: diffHunks("", content), unknownBefore: true };
  }
  if (before === null) return { path, status: "added", hunks: diffHunks("", content), text: content };
  return { path, status: "modified", hunks: diffHunks(before, content) };
}

/** Partes de una línea; `true` = cambió. */
export type WordPart = [text: string, changed: boolean];

/** Resalta qué palabras cambiaron entre dos líneas, o `null` si casi no se parecen. */
export function diffWords(a: string, b: string): { before: WordPart[]; after: WordPart[] } | null {
  const split = (s: string): string[] => s.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];
  const x = split(a);
  const y = split(b);
  const pairs = commonPairs(x, y);
  const same = pairs.reduce((sum, [i]) => sum + x[i].trim().length, 0);
  if (same * 3 < Math.max(a.trim().length, b.trim().length)) return null;
  const mark = (tokens: string[], kept: Set<number>): WordPart[] => {
    const parts: WordPart[] = [];
    tokens.forEach((token, i) => {
      const changed = !kept.has(i);
      const last = parts[parts.length - 1];
      if (last && last[1] === changed) last[0] += token;
      else parts.push([token, changed]);
    });
    return parts;
  };
  return {
    before: mark(x, new Set(pairs.map((p) => p[0]))),
    after: mark(y, new Set(pairs.map((p) => p[1]))),
  };
}

/** Cambios que muestra un pedido de permiso: todavía no se hicieron. */
export function changesFromDiffs(content: unknown): FileChange[] {
  if (!Array.isArray(content)) return [];
  const out: FileChange[] = [];
  for (const c of content as Array<Record<string, unknown> | null>) {
    if (c?.type !== "diff" || typeof c.path !== "string" || typeof c.newText !== "string") continue;
    const old = typeof c.oldText === "string" ? c.oldText : null;
    out.push({
      path: c.path,
      status: old === null ? "added" : "modified",
      hunks: diffHunks(old ?? "", c.newText),
    });
  }
  return out;
}

export interface ChangedFile {
  path: string;
  changes: FileChange[];
  status: FileChange["status"];
  added: number;
  removed: number;
  /** Se conoce todo lo necesario para deshacerlo. */
  reversible: boolean;
}

/** Junta los cambios por archivo, en el orden en que se hicieron. */
export function groupByFile(changes: FileChange[], toPath: (raw: string) => string): ChangedFile[] {
  const files = new Map<string, ChangedFile>();
  for (const c of changes) {
    const path = toPath(c.path);
    const { added, removed } = countLines(c.hunks);
    const f = files.get(path);
    if (!f) {
      files.set(path, { path, changes: [c], status: c.status, added, removed, reversible: !c.unknownBefore });
      continue;
    }
    f.changes.push(c);
    f.added += added;
    f.removed += removed;
    f.reversible &&= !c.unknownBefore;
    // Crear y después editar sigue siendo un archivo nuevo.
    if (c.status === "deleted") f.status = "deleted";
    else if (f.status === "deleted") f.status = "modified";
  }
  return [...files.values()];
}
