import {
  AcpAvailableCommand,
  AcpAvailableCommandsUpdate,
  AcpChunkUpdate,
  AcpSessionUpdate,
  AcpToolCallUpdate,
  AcpUsageUpdate,
  ChatItem,
  ToolCallEntry,
  UsageInfo,
} from "./types";
import { FileState, changeFromWrite, changesFromMetadata } from "./changes-model";
import { LINK_TOOLS_SERVER } from "./links-model";
import { t } from "./i18n";

function normalizeAssistantMessageId(rawId?: string): string {
  if (!rawId) return `assistant-${Date.now()}`;
  const reasoningIdx = rawId.indexOf(":reasoning");
  return reasoningIdx !== -1 ? rawId.slice(0, reasoningIdx) : rawId;
}

function findOrCreateAssistantMessage(
  items: ChatItem[],
  messageId: string,
): Extract<ChatItem, { type: "message" }> {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (
      item.type === "message" &&
      item.role === "assistant" &&
      item.id === messageId
    ) {
      return item;
    }
  }
  const last = items[items.length - 1];
  if (
    last &&
    last.type === "message" &&
    last.role === "assistant" &&
    last.id.startsWith("assistant-pending-") &&
    last.text === ""
  ) {
    last.id = messageId;
    return last;
  }
  const created: Extract<ChatItem, { type: "message" }> = {
    type: "message",
    id: messageId,
    role: "assistant",
    text: "",
    thought: "",
    toolCalls: [],
  };
  items.push(created);
  return created;
}

function getLastAssistantMessage(
  items: ChatItem[],
): Extract<ChatItem, { type: "message" }> {
  const last = items[items.length - 1];
  if (last && last.type === "message" && last.role === "assistant") {
    return last;
  }
  const created: Extract<ChatItem, { type: "message" }> = {
    type: "message",
    id: `assistant-pending-${Date.now()}`,
    role: "assistant",
    text: "",
    thought: "",
    toolCalls: [],
  };
  items.push(created);
  return created;
}

function extractLocations(
  locations?: Array<{ path?: string; line?: number }>,
): string[] {
  if (!Array.isArray(locations)) return [];
  return locations
    .map((loc) => loc.path)
    .filter((p): p is string => typeof p === "string" && p.length > 0);
}

function extractOutputPreview(update: AcpToolCallUpdate): string {
  if (!Array.isArray(update.content)) return "";
  const parts: string[] = [];
  for (const block of update.content) {
    if (typeof block.text === "string" && block.text) {
      parts.push(block.text);
    } else if (block.content?.text) {
      parts.push(block.content.text);
    }
  }
  const combined = parts.join("\n").trim();
  return combined.length > 600 ? combined.slice(0, 600) + "\n…" : combined;
}

/**
 * Título para las consultas de enlaces. OpenCode las muestra como `execute`,
 * con un código del estilo `tools.obsidian_links.note_links({ … })`.
 */
function linkToolTitle(tc: AcpToolCallUpdate): string | undefined {
  if (tc.title?.startsWith(LINK_TOOLS_SERVER)) return t("Links between notes");
  const code = tc.rawInput?.code;
  if (typeof code !== "string") return undefined;
  const used = [...code.matchAll(/\btools\.(\w+)/g)].map((m) => m[1]);
  return used.length > 0 && used.every((name) => name === LINK_TOOLS_SERVER) ? t("Links between notes") : undefined;
}

/** Lee un archivo por su ruta absoluta: `null` = no existe, `undefined` = no se pudo leer. */
export type FileReader = (path: string) => FileState | undefined;

/**
 * Guarda qué archivos cambió una herramienta. `edit` y `patch` informan un parche;
 * `write` no dice qué había antes, así que se lee el archivo cuando empieza.
 */
function trackChanges(entry: ToolCallEntry, tc: AcpToolCallUpdate, readFile?: FileReader): void {
  const content = tc.rawInput?.content;
  // `rawInput.path` puede ser relativa a otra carpeta; `locations` es absoluta.
  const path = entry.locations[0];
  if (!entry.write && entry.kind === "edit" && typeof content === "string" && path) {
    const before = readFile?.(path);
    // Vacío o igual al texto nuevo: puede que ya lo haya escrito.
    entry.write = { path, content, before: before === content || before === "" ? undefined : before };
  }
  if (tc.status !== "completed") return;

  const metadata = tc.rawOutput?.metadata as { files?: unknown } | undefined;
  const changes = changesFromMetadata(metadata?.files);
  if (changes.length > 0) {
    entry.changes = changes;
  } else if (entry.write) {
    const { path: file, content: text, before } = entry.write;
    const created = entry.outputPreview.startsWith("Created file");
    const change = changeFromWrite(file, text, created ? null : (before ?? undefined));
    entry.changes = change ? [change] : [];
  }
  delete entry.write;
}

/**
 * Applies an incoming ACP `session/update` payload to the chat timeline.
 * Returns true if the visible chat state changed.
 */
export function applySessionUpdate(
  items: ChatItem[],
  update: AcpSessionUpdate,
  readFile?: FileReader,
): boolean {
  switch (update.sessionUpdate) {
    case "user_message_chunk": {
      const chunk = update as AcpChunkUpdate;
      const text = chunk.content?.text ?? "";
      if (!text) return false;
      const id = chunk.messageId ?? `user-${Date.now()}`;
      const existing = items.find(
        (m): m is Extract<ChatItem, { type: "message" }> =>
          m.type === "message" && m.role === "user" && m.id === id,
      );
      if (existing) {
        existing.text += text;
      } else {
        items.push({
          type: "message",
          id,
          role: "user",
          text,
          thought: "",
          toolCalls: [],
        });
      }
      return true;
    }

    case "agent_thought_chunk": {
      const chunk = update as AcpChunkUpdate;
      const text = chunk.content?.text ?? "";
      if (!text) return false;
      const msgId = normalizeAssistantMessageId(chunk.messageId);
      const msg = findOrCreateAssistantMessage(items, msgId);
      msg.thought += text;
      return true;
    }

    case "agent_message_chunk": {
      const chunk = update as AcpChunkUpdate;
      const text = chunk.content?.text ?? "";
      if (!text) return false;
      const msgId = normalizeAssistantMessageId(chunk.messageId);
      const msg = findOrCreateAssistantMessage(items, msgId);
      msg.text += text;
      return true;
    }

    case "tool_call": {
      const tc = update as AcpToolCallUpdate;
      const msg = getLastAssistantMessage(items);
      const entry: ToolCallEntry = {
        toolCallId: tc.toolCallId,
        name: tc.name ?? tc.kind ?? "tool",
        title: linkToolTitle(tc) ?? tc.title ?? tc.name ?? t("Tool"),
        kind: tc.kind ?? "other",
        status: tc.status ?? "pending",
        locations: extractLocations(tc.locations),
        outputPreview: extractOutputPreview(tc),
      };
      trackChanges(entry, tc, readFile);
      msg.toolCalls.push(entry);
      return true;
    }

    case "tool_call_update": {
      const tc = update as AcpToolCallUpdate;
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        if (item.type !== "message") continue;
        const found = item.toolCalls.find(
          (t) => t.toolCallId === tc.toolCallId,
        );
        if (found) {
          if (tc.status) found.status = tc.status;
          if (tc.title) found.title = linkToolTitle(tc) ?? tc.title;
          if (tc.kind) found.kind = tc.kind;
          const locs = extractLocations(tc.locations);
          if (locs.length > 0) found.locations = locs;
          const preview = extractOutputPreview(tc);
          if (preview) found.outputPreview = preview;
          trackChanges(found, tc, readFile);
          return true;
        }
      }
      return false;
    }

    default:
      return false;
  }
}

export function extractUsageInfo(update: AcpSessionUpdate): UsageInfo | null {
  if (update.sessionUpdate !== "usage_update") return null;
  const u = update as AcpUsageUpdate;
  if (typeof u.used !== "number" || typeof u.size !== "number") return null;
  return {
    used: u.used,
    size: u.size,
    costAmount: u.cost?.amount,
    costCurrency: u.cost?.currency,
  };
}

export function extractAvailableCommands(
  update: AcpSessionUpdate,
): AcpAvailableCommand[] | null {
  if (update.sessionUpdate !== "available_commands_update") return null;
  const cmdUpdate = update as AcpAvailableCommandsUpdate;
  return Array.isArray(cmdUpdate.availableCommands)
    ? cmdUpdate.availableCommands
    : [];
}

function formatCompactCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${Math.round(count / 1_000)}k`;
  return String(count);
}

/**
 * Formats context token usage into a compact pill label (e.g. "27k / 1.0M").
 */
export function formatTokenUsage(usage: UsageInfo): string {
  return `${formatCompactCount(usage.used)} / ${formatCompactCount(usage.size)}`;
}
