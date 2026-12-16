/**
 * Lógica pura de la sección «Herramientas»: servidores MCP, skills, comandos
 * y permisos guardados, a partir de las respuestas de la API de OpenCode.
 */

import { t } from "./i18n";
import { pathInside, samePath, slashPath } from "./platform";

export type McpStatus = "connected" | "pending" | "disabled" | "failed" | "needs_auth" | "unknown";

export interface McpServer {
  name: string;
  title: string;
  status: McpStatus;
  error: string;
}

export type ToolSource = "vault" | "personal" | "opencode";

export interface SkillInfo {
  id: string;
  name: string;
  description: string;
  source: ToolSource;
  /** Carpeta de donde sale, para mostrar (con `~`). */
  location: string;
  content: string;
}

export interface CommandInfo {
  name: string;
  description: string;
  source: ToolSource;
}

export interface SavedPermission {
  id: string;
  action: string;
  resource: string;
  created: number;
}

function list(rawJson: string): unknown[] {
  try {
    const parsed = JSON.parse(rawJson) as { data?: unknown };
    return Array.isArray(parsed?.data) ? parsed.data : [];
  } catch {
    return [];
  }
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

const MCP_STATUSES: McpStatus[] = ["connected", "pending", "disabled", "failed", "needs_auth"];

export function parseMcpServers(rawJson: string): McpServer[] {
  return list(rawJson)
    .map((raw) => {
      const s = raw as { name?: unknown; title?: unknown; status?: { status?: unknown; error?: unknown } };
      const status = str(s.status?.status) as McpStatus;
      return {
        name: str(s.name),
        title: str(s.title),
        status: MCP_STATUSES.includes(status) ? status : ("unknown"),
        error: str(s.status?.error),
      };
    })
    .filter((s) => s.name)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function mcpStatusLabel(status: McpStatus): string {
  switch (status) {
    case "connected":
      return t("Connected");
    case "pending":
      return t("Connecting…");
    case "disabled":
      return t("Disconnected");
    case "failed":
      return t("Failed");
    case "needs_auth":
      return t("Needs authorization");
    default:
      return t("Unknown status");
  }
}

/** Reemplaza el home por `~` para mostrar rutas. */
export function tildePath(p: string, home: string, platform = process.platform): string {
  const path = slashPath(p);
  if (!home) return path;
  if (samePath(path, home, platform)) return "~";
  const inside = pathInside(path, home, platform);
  return inside === null ? path : `~/${inside}`;
}

/** Carpeta que contiene la skill (sin `/<id>/SKILL.md`). */
function skillDir(p: string): string {
  return p.replace(/\/[^/]+\/SKILL\.md$/i, "");
}

export function parseSkills(
  rawJson: string,
  vaultPath: string,
  home: string,
  platform = process.platform,
): SkillInfo[] {
  return list(rawJson)
    .map((raw) => {
      const s = raw as Record<string, unknown>;
      const p = slashPath(str(s.path));
      const inVault = vaultPath ? pathInside(p, vaultPath, platform) : null;
      const source: ToolSource = p.startsWith("skill://")
        ? "opencode"
        : inVault !== null
          ? "vault"
          : "personal";
      const location =
        source === "opencode"
          ? t("Comes with OpenCode")
          : inVault !== null
            ? skillDir(inVault)
            : tildePath(skillDir(p), home, platform);
      return {
        id: str(s.id),
        name: str(s.name) || str(s.id),
        description: str(s.description),
        source,
        location,
        content: str(s.content),
      };
    })
    .filter((s) => s.id)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function parseCommands(
  rawJson: string,
  vaultCommands: Set<string>,
  globalCommands: Set<string>,
): CommandInfo[] {
  return list(rawJson)
    .map((raw) => {
      const c = raw as Record<string, unknown>;
      const name = str(c.name);
      const source: ToolSource = vaultCommands.has(name)
        ? "vault"
        : globalCommands.has(name)
          ? "personal"
          : "opencode";
      return { name, description: str(c.description), source };
    })
    .filter((c) => c.name)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function parseSavedPermissions(rawJson: string): SavedPermission[] {
  return list(rawJson)
    .map((raw) => {
      const p = raw as { id?: unknown; action?: unknown; resource?: unknown; time?: { created?: unknown } };
      return {
        id: str(p.id),
        action: str(p.action),
        resource: str(p.resource),
        created: typeof p.time?.created === "number" ? p.time.created : 0,
      };
    })
    .filter((p) => p.id)
    .sort((a, b) => b.created - a.created);
}

export const SOURCE_LABELS: Record<ToolSource, string> = {
  vault: t("From the vault"),
  personal: t("Personal"),
  opencode: t("Included with OpenCode"),
};

/** Filtra skills por texto (id, nombre o descripción), sin acentos ni mayúsculas. */
export function filterSkills(skills: SkillInfo[], query: string): SkillInfo[] {
  const norm = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const q = norm(query.trim());
  if (!q) return skills;
  return skills.filter((s) => norm(`${s.id} ${s.name} ${s.description}`).includes(q));
}
