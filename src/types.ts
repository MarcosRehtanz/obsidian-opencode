import type { FileChange, FileState } from "./changes-model";

export type ConnectionStatus =
  | "stopped"
  | "starting"
  | "connected"
  | "error";

export interface OpenCodeSettings {
  opencodePath: string;
  autoStart: boolean;
  defaultMode: string;
  includeNoteContent: boolean;
  showThoughts: boolean;
  showToolCalls: boolean;
  /** Los agentes pueden consultar los enlaces entre notas. */
  linkTools: boolean;
  /** Carpeta de los contextos nuevos; vacío = ubicación de notas nuevas de Obsidian. */
  contextFolder: string;
  /** A partir de cuántos KB un contexto se considera pesado. */
  heavyContextKB: number;
  /** Líneas YAML extra para las notas de contexto nuevas (`{{date}}` o `{{fecha}}` = hoy). */
  contextFrontmatter: string;
  /** Contextos (rutas de notas) asignados a cada agente. */
  contextAssignments: Record<string, string[]>;
  /** Último chat usado en el vault: se retoma al abrir el panel. */
  lastSessionId: string;
}

/** Servidor de herramientas que se le pasa a OpenCode al abrir una sesión. */
export interface AcpMcpServer {
  type: "http";
  name: string;
  url: string;
  headers: Array<{ name: string; value: string }>;
}

export interface AcpConfigOptionValue {
  value: string;
  name: string;
  description?: string;
}

export interface AcpConfigOption {
  id: string;
  name: string;
  description?: string;
  category?: string;
  type: string;
  currentValue: string;
  options: AcpConfigOptionValue[];
}

export interface AcpSessionSummary {
  sessionId: string;
  cwd: string;
  title?: string;
  updatedAt?: string;
}

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind?: string;
}

export interface AcpPermissionRequest {
  requestId: number | string;
  sessionId: string;
  toolCallId?: string;
  title?: string;
  description?: string;
  options: AcpPermissionOption[];
  /** Cambios de archivos que se harían al aprobar. */
  changes?: FileChange[];
}

export interface AcpToolCallUpdate {
  sessionUpdate: "tool_call" | "tool_call_update";
  toolCallId: string;
  name?: string;
  title?: string;
  kind?: string;
  status?: string;
  locations?: Array<{ path?: string; line?: number }>;
  content?: Array<{
    type?: string;
    content?: { type?: string; text?: string };
    text?: string;
  }>;
  rawInput?: Record<string, unknown>;
  rawOutput?: Record<string, unknown>;
}

export interface AcpChunkUpdate {
  sessionUpdate:
    | "user_message_chunk"
    | "agent_message_chunk"
    | "agent_thought_chunk";
  messageId?: string;
  content?: { type?: string; text?: string };
}

export interface AcpConfigOptionsUpdate {
  sessionUpdate: "config_options_update";
  configOptions: AcpConfigOption[];
}

export interface AcpUsageUpdate {
  sessionUpdate: "usage_update";
  used?: number;
  size?: number;
  cost?: { amount?: number; currency?: string };
}

export interface AcpAvailableCommand {
  name: string;
  description?: string;
}

export interface AcpAvailableCommandsUpdate {
  sessionUpdate: "available_commands_update";
  availableCommands?: AcpAvailableCommand[];
}

export interface UsageInfo {
  used: number;
  size: number;
  costAmount?: number;
  costCurrency?: string;
}

export type AcpSessionUpdate =
  | AcpChunkUpdate
  | AcpToolCallUpdate
  | AcpConfigOptionsUpdate
  | AcpUsageUpdate
  | AcpAvailableCommandsUpdate
  | { sessionUpdate: string; [key: string]: unknown };

export type ContextAttachment =
  | {
      id: string;
      kind: "note" | "selection";
      filePath: string;
      content: string;
      startLine?: number;
      endLine?: number;
    }
  | {
      id: string;
      kind: "image";
      filePath: string;
      mimeType: string;
      base64Data: string;
      dataUrl: string;
    };

export type PromptContentPart =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface VisionModelCandidate {
  id: string;
  name: string;
  costScore: number;
}

export interface QueuedPrompt {
  id: string;
  sessionId: string;
  text: string;
  attachments: ContextAttachment[];
}

export interface ToolCallEntry {
  toolCallId: string;
  name: string;
  title: string;
  kind: string;
  status: string;
  locations: string[];
  outputPreview: string;
  /** Archivos que cambió, cuando ya terminó. */
  changes?: FileChange[];
  /** `write` en curso: qué va a escribir y qué había antes (`undefined` = no se sabe). */
  write?: { path: string; content: string; before: FileState | undefined };
}

export type ChatItem =
  | {
      type: "message";
      id: string;
      role: "user" | "assistant";
      text: string;
      thought: string;
      attachments?: ContextAttachment[];
      toolCalls: ToolCallEntry[];
    }
  | {
      type: "permission";
      id: string;
      request: AcpPermissionRequest;
      resolvedLabel?: string;
    }
  | {
      type: "system";
      id: string;
      text: string;
      isError?: boolean;
    };
