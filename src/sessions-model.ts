/**
 * Chats (sesiones de OpenCode) del vault: lista, filtro y formato. Lógica pura.
 */

import { t } from "./i18n";
import { samePath } from "./platform";

export interface ChatSession {
  id: string;
  title: string;
  created: number;
  updated: number;
  tokens: number;
  cost: number;
}

interface RawSession {
  id?: unknown;
  title?: unknown;
  time?: { created?: unknown; updated?: unknown };
  tokens?: { input?: unknown; output?: unknown };
  cost?: unknown;
  location?: { directory?: unknown };
  parentID?: unknown;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/**
 * Respuesta de `GET /api/session`: trae sesiones de todos los proyectos, así
 * que se filtran por la carpeta del vault. Las subsesiones (de subagentes) se
 * omiten. Ordenadas de la más reciente a la más vieja.
 */
export function parseApiSessions(
  rawJson: string,
  vaultPath: string,
  platform = process.platform,
): ChatSession[] {
  let list: RawSession[] = [];
  try {
    const parsed = JSON.parse(rawJson) as { data?: RawSession[] };
    list = Array.isArray(parsed?.data) ? parsed.data : [];
  } catch {
    return [];
  }
  return list
    .filter(
      (s) =>
        typeof s.id === "string" &&
        !s.parentID &&
        (typeof s.location?.directory !== "string" ||
          samePath(s.location.directory, vaultPath, platform)),
    )
    .map((s) => ({
      id: s.id as string,
      title: typeof s.title === "string" ? s.title.trim() : "",
      created: num(s.time?.created),
      updated: num(s.time?.updated) || num(s.time?.created),
      tokens: num(s.tokens?.input) + num(s.tokens?.output),
      cost: num(s.cost),
    }))
    .sort((a, b) => b.updated - a.updated);
}

/** Títulos que pone OpenCode cuando todavía no hay uno de verdad. */
const DEFAULT_TITLE = /^(untitled session|new session - \d{4}-\d{2}-\d{2}t[\d:.]+z?)$/i;

export function isDefaultTitle(title: string | undefined): boolean {
  const t = (title ?? "").trim();
  return !t || DEFAULT_TITLE.test(t);
}

/** Sin título y sin tokens: nunca se usó. */
export function isEmptySession(s: ChatSession): boolean {
  return s.tokens === 0 && isDefaultTitle(s.title);
}

export function sessionTitle(s: { title?: string }): string {
  return isDefaultTitle(s.title) ? t("Untitled") : (s.title ?? "").trim();
}

/** Mensaje claro para errores conocidos de OpenCode, o `null`. */
export function friendlyError(message: string): string | null {
  if (/free usage limit/i.test(message)) {
    return t("You've reached OpenCode's free usage limit for this model. Pick another model in the selector below and send again (your message is still in the box), or connect a provider or subscription in OpenCode.");
  }
  if (/model not found|unknown model/i.test(message)) {
    return t("OpenCode doesn't recognize this model. Pick another one in the selector below and send again.");
  }
  return null;
}

/** «hace 5 min», «ayer», «12/11/2026». */
export function relativeTime(ms: number, now: number): string {
  if (!ms) return "";
  const diff = Math.max(0, now - ms);
  const min = Math.floor(diff / 60000);
  if (min < 1) return t("just now");
  if (min < 60) return t("{0} min ago", min);
  const h = Math.floor(min / 60);
  if (h < 24) return t("{0} h ago", h);
  const d = Math.floor(h / 24);
  if (d === 1) return t("yesterday");
  if (d < 7) return t("{0} days ago", d);
  const date = new Date(ms);
  return `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()}`;
}

export function filterSessions(list: ChatSession[], query: string): ChatSession[] {
  const norm = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const q = norm(query.trim());
  if (!q) return list;
  return list.filter((s) => norm(sessionTitle(s)).includes(q) || s.id.toLowerCase().includes(q));
}
