/**
 * Bifurcar y resumir chats con la API de OpenCode. Lógica pura.
 */
import { t } from "./i18n";
import { ChatItem } from "./types";

/** Una página de `GET /api/session/{id}/message`. */
export function parseMessagePage(rawJson: string): { ids: string[]; next: string | null } {
  try {
    const parsed = JSON.parse(rawJson) as { data?: Array<{ id?: unknown }>; cursor?: { next?: unknown } };
    const ids = (Array.isArray(parsed?.data) ? parsed.data : [])
      .map((m) => m?.id)
      .filter((id): id is string => typeof id === "string");
    const next = typeof parsed?.cursor?.next === "string" ? parsed.cursor.next : null;
    return { ids, next };
  } catch {
    return { ids: [], next: null };
  }
}

/**
 * El ID que OpenCode le dio a un mensaje del usuario. Los mensajes de un chat
 * reabierto ya lo traen; los enviados en esta sesión del panel no, así que se
 * ubican por su orden. Si el panel y OpenCode no tienen la misma cantidad de
 * mensajes, no se adivina: `null`.
 */
export function openCodeMessageId(items: ChatItem[], itemId: string, apiUserIds: string[]): string | null {
  const users = items.filter((i) => i.type === "message" && i.role === "user");
  const index = users.findIndex((i) => i.id === itemId);
  if (index < 0) return null;
  if (itemId.startsWith("msg_") && apiUserIds.includes(itemId)) return itemId;
  if (users.length !== apiUserIds.length) return null;
  return apiUserIds[index];
}

export type CompactionState = { status: "pending" } | { status: "done" } | { status: "failed"; error: string };

/** Estado de un resumen, según `GET /api/session/{id}/message/{messageID}`. */
export function parseCompaction(status: number, rawJson: string): CompactionState {
  if (status === 404) return { status: "pending" };
  try {
    const parsed = JSON.parse(rawJson) as { data?: { status?: unknown; error?: { message?: unknown } } };
    const msg = parsed?.data ?? (parsed as { status?: unknown; error?: { message?: unknown } });
    if (msg?.status === "completed") return { status: "done" };
    if (msg?.status === "failed") {
      return { status: "failed", error: typeof msg.error?.message === "string" ? msg.error.message : "" };
    }
  } catch {
    // Todavía no hay respuesta legible.
  }
  return { status: "pending" };
}

/**
 * Nombre para una copia: «Título (copia 2)». OpenCode les pone «(fork #1)» a
 * todas, así que dos copias del mismo chat se llamarían igual. Sin título
 * propio no se renombra: `null`.
 */
export function forkTitle(original: string | undefined, existing: string[]): string | null {
  const base = (original ?? "")
    .trim()
    .replace(/\s*\((?:fork #\d+|copy \d+|copia \d+)\)$/i, "")
    .trim();
  if (!base) return null;
  const taken = new Set(existing.map((s) => s.trim()));
  for (let n = 1; ; n++) {
    const title = t("{0} (copy {1})", base, n);
    if (!taken.has(title)) return title;
  }
}

/**
 * La charla como Markdown, para guardarla como nota: tus mensajes y las
 * respuestas, con los adjuntos como enlaces. Sin pensamientos ni avisos.
 */
export function chatToMarkdown(title: string, items: ChatItem[], exportedAt: Date): string {
  const date = exportedAt.toISOString().slice(0, 10);
  const out = [`# ${title}`, "", `> ${t("OpenCode chat, exported on {0}.", date)}`];
  for (const item of items) {
    if (item.type !== "message" || !item.text.trim()) continue;
    out.push("", `## ${item.role === "user" ? t("You") : "OpenCode"}`, "", item.text.trim());
    const files = (item.attachments ?? []).filter((a) => a.kind !== "image").map((a) => a.filePath);
    const unique = [...new Set(files)];
    if (unique.length > 0) {
      const links = unique.map((p) => `[[${p.replace(/\.md$/i, "")}]]`).join(", ");
      out.push("", t("Attached: {0}", links));
    }
  }
  return out.join("\n") + "\n";
}
