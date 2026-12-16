/**
 * Lógica pura de los agentes de OpenCode (`.opencode/agents/<nombre>.md`).
 *
 * Los archivos se editan "a mano", línea por línea dentro del encabezado, en
 * lugar de regenerar el YAML: así se conservan los comentarios, el orden y los
 * campos que la ficha no conoce. El YAML solo se *lee* con un parser inyectado
 * (en el plugin, `parseYaml` de Obsidian).
 */

import { t } from "./i18n";

export type AgentSource = "vault" | "global" | "builtin";
export type AgentMode = "primary" | "subagent" | "all";
export type PermissionEffect = "" | "allow" | "ask" | "deny";

/** Acciones de permiso que edita la ficha (formato V2 de OpenCode). */
export const MANAGED_PERMISSIONS = ["edit", "shell", "webfetch"] as const;
export type ManagedPermission = (typeof MANAGED_PERMISSIONS)[number];

export interface AgentForm {
  name: string;
  description: string;
  instructions: string;
  /** `proveedor/modelo`, o "" para usar el que esté elegido en el chat. */
  model: string;
  mode: AgentMode;
  permissions: Record<ManagedPermission, PermissionEffect>;
}

export interface ParsedAgentFile {
  form: AgentForm;
  /**
   * `true` si los permisos del archivo son solo reglas simples que la ficha
   * sabe editar. Si es `false`, la ficha los muestra pero no los toca.
   */
  permissionsEditable: boolean;
  /** Cantidad de reglas de permisos que define el archivo. */
  permissionRuleCount: number;
}

export interface ApiAgent {
  id: string;
  name: string;
  description: string;
  mode: AgentMode;
  hidden: boolean;
  model: string;
  /** Instrucciones propias, si OpenCode las expone. */
  system: string;
}

export interface ApiModel {
  id: string;
  name: string;
  free: boolean;
  /** Ventana de contexto en tokens (`limit.context`), 0 si no se sabe. */
  contextWindow: number;
}

export type YamlParser = (text: string) => unknown;

export function emptyPermissions(): Record<ManagedPermission, PermissionEffect> {
  return { edit: "", shell: "", webfetch: "" };
}

// ---------------------------------------------------------------------------
// Encabezado
// ---------------------------------------------------------------------------

interface SplitFile {
  /** Líneas entre los dos `---` (sin incluirlos). */
  fmLines: string[];
  body: string;
  hasFrontmatter: boolean;
  eol: string;
}

export function splitFrontmatter(text: string): SplitFile {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
    if (end > 0) {
      return {
        fmLines: lines.slice(1, end),
        body: lines.slice(end + 1).join("\n"),
        hasFrontmatter: true,
        eol,
      };
    }
  }
  return { fmLines: [], body: text.replace(/\r\n/g, "\n"), hasFrontmatter: false, eol };
}

/** Índices [inicio, fin) del bloque de una clave de primer nivel. */
function findKeyBlock(lines: string[], key: string): [number, number] | null {
  const re = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:`);
  const start = lines.findIndex((l) => re.test(l));
  if (start < 0) return null;
  let end = start + 1;
  // Continúan el bloque las líneas indentadas y los ítems de lista en columna 0.
  while (end < lines.length && /^(\s+\S|-\s|-$)/.test(lines[end])) end++;
  return [start, end];
}

/** Reemplaza (o agrega, o quita con `null`) una clave de primer nivel. */
export function setFrontmatterKey(
  lines: string[],
  key: string,
  newBlock: string[] | null,
): string[] {
  const out = lines.slice();
  const block = findKeyBlock(out, key);
  if (block) {
    out.splice(block[0], block[1] - block[0], ...(newBlock ?? []));
  } else if (newBlock) {
    out.push(...newBlock);
  }
  return out;
}

/** Escalar YAML seguro: comillas dobles al estilo JSON (válido en YAML). */
function yamlString(value: string): string {
  return JSON.stringify(value);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asMode(value: unknown): AgentMode {
  return value === "primary" || value === "subagent" ? value : "all";
}

interface PermissionRule {
  action?: unknown;
  resource?: unknown;
  effect?: unknown;
}

function isEffect(v: unknown): v is Exclude<PermissionEffect, ""> {
  return v === "allow" || v === "ask" || v === "deny";
}

/**
 * Lee los permisos. Solo son editables si todas las reglas son
 * `{action: edit|shell|webfetch, resource: "*", effect}` sin repetir acción y
 * no hay un bloque `permission:` (formato anterior).
 */
function readPermissions(fm: Record<string, unknown>): {
  permissions: Record<ManagedPermission, PermissionEffect>;
  editable: boolean;
  count: number;
} {
  const permissions = emptyPermissions();
  const legacy = fm.permission;
  const rules = fm.permissions;
  const legacyCount =
    legacy && typeof legacy === "object" ? Object.keys(legacy).length : 0;

  if (rules === undefined || rules === null) {
    return { permissions, editable: legacyCount === 0, count: legacyCount };
  }
  if (!Array.isArray(rules)) {
    return { permissions, editable: false, count: legacyCount + 1 };
  }

  let editable = legacyCount === 0;
  const seen = new Set<string>();
  for (const raw of rules as PermissionRule[]) {
    const action = raw?.action;
    const simple =
      typeof action === "string" &&
      (MANAGED_PERMISSIONS as readonly string[]).includes(action) &&
      raw.resource === "*" &&
      isEffect(raw.effect) &&
      !seen.has(action);
    if (!simple) {
      editable = false;
      continue;
    }
    seen.add(action);
    permissions[action as ManagedPermission] = raw.effect as PermissionEffect;
  }
  return { permissions, editable, count: rules.length + legacyCount };
}

export function parseAgentFile(
  name: string,
  text: string,
  parseYaml: YamlParser,
): ParsedAgentFile {
  const split = splitFrontmatter(text);
  let fm: Record<string, unknown> = {};
  if (split.hasFrontmatter) {
    try {
      const parsed = parseYaml(split.fmLines.join("\n"));
      if (parsed && typeof parsed === "object") fm = parsed as Record<string, unknown>;
    } catch {
      // Encabezado inválido: se muestra vacío y los permisos no se tocan.
      return {
        form: {
          name,
          description: "",
          instructions: split.body.replace(/^\n+/, ""),
          model: "",
          mode: "all",
          permissions: emptyPermissions(),
        },
        permissionsEditable: false,
        permissionRuleCount: 0,
      };
    }
  }
  const perms = readPermissions(fm);
  return {
    form: {
      name,
      description: asString(fm.description),
      instructions: split.body.replace(/^\n+/, ""),
      model: asString(fm.model),
      mode: asMode(fm.mode),
      permissions: perms.permissions,
    },
    permissionsEditable: perms.editable,
    permissionRuleCount: perms.count,
  };
}

/**
 * Escribe la ficha sobre el texto original (o sobre un archivo nuevo si
 * `original` es `null`). Solo toca `description`, `mode`, `model`, el cuerpo
 * y, si `permissionsEditable`, el bloque `permissions`.
 */
export function serializeAgentFile(
  original: string | null,
  form: AgentForm,
  permissionsEditable: boolean,
): string {
  const split = splitFrontmatter(original ?? "");
  let lines = split.fmLines;

  lines = setFrontmatterKey(lines, "description", [
    `description: ${yamlString(form.description.trim())}`,
  ]);
  lines = setFrontmatterKey(
    lines,
    "mode",
    form.mode === "all" ? null : [`mode: ${form.mode}`],
  );
  lines = setFrontmatterKey(
    lines,
    "model",
    form.model.trim() ? [`model: ${form.model.trim()}`] : null,
  );

  if (permissionsEditable) {
    const rules: string[] = [];
    for (const action of MANAGED_PERMISSIONS) {
      const effect = form.permissions[action];
      if (!effect) continue;
      rules.push(`  - action: ${action}`, `    resource: "*"`, `    effect: ${effect}`);
    }
    lines = setFrontmatterKey(
      lines,
      "permissions",
      rules.length > 0 ? ["permissions:", ...rules] : null,
    );
  }

  // Se respeta la separación original entre el encabezado y las instrucciones.
  const gap = original !== null ? (split.body.match(/^\n*/)?.[0] ?? "") : "";
  const body = gap + form.instructions.replace(/^\n+/, "").replace(/\s+$/, "");
  const text = ["---", ...lines, "---", body, ""].join("\n");
  return split.eol === "\r\n" ? text.replace(/\n/g, "\r\n") : text;
}

// ---------------------------------------------------------------------------
// Nombres
// ---------------------------------------------------------------------------

export const AGENT_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/** Devuelve un mensaje de error o `null` si el nombre sirve. */
export function validateAgentName(
  name: string,
  takenNames: Iterable<string>,
  currentName: string | null,
): string | null {
  const n = name.trim();
  if (!n) return t("Enter a name.");
  if (!AGENT_NAME_PATTERN.test(n)) {
    return t("Use only lowercase letters, numbers and hyphens, with no spaces or accents.");
  }
  if (n === currentName) return null;
  for (const taken of takenNames) {
    if (taken === n) return t("There is already an agent named “{0}”.", n);
  }
  return null;
}

/** `root`, `root-2`, `root-3`, … sin chocar con los existentes. */
export function uniqueName(root: string, takenNames: Iterable<string>): string {
  const taken = new Set(takenNames);
  if (!taken.has(root)) return root;
  for (let i = 2; ; i++) {
    const candidate = `${root}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** `build` → `build-copia`, `build-copia-2`, … sin chocar con los existentes. */
export function copyName(base: string, takenNames: Iterable<string>): string {
  return uniqueName(`${base}-copia`, takenNames);
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

interface RawApiAgent {
  id?: unknown;
  name?: unknown;
  description?: unknown;
  mode?: unknown;
  hidden?: unknown;
  model?: { id?: unknown; providerID?: unknown } | null;
  system?: unknown;
}

/** Respuesta de `GET /api/agent`. */
export function parseApiAgents(rawJson: string): ApiAgent[] {
  try {
    const parsed = JSON.parse(rawJson) as { data?: RawApiAgent[] };
    if (!Array.isArray(parsed?.data)) return [];
    return parsed.data
      .filter((a) => typeof a?.id === "string" && a.id)
      .map((a) => ({
        id: a.id as string,
        name: asString(a.name) || (a.id as string),
        description: asString(a.description),
        mode: asMode(a.mode),
        hidden: a.hidden === true,
        model:
          a.model && typeof a.model.id === "string" && typeof a.model.providerID === "string"
            ? `${a.model.providerID}/${a.model.id}`
            : "",
        system: asString(a.system),
      }));
  } catch {
    return [];
  }
}

interface RawApiModel {
  id?: unknown;
  providerID?: unknown;
  name?: unknown;
  enabled?: unknown;
  cost?: Array<{ input?: number; output?: number }>;
  limit?: { context?: unknown };
}

/** Respuesta de `GET /api/model`: modelos habilitados, gratis primero. */
export function parseApiModels(rawJson: string): ApiModel[] {
  try {
    const parsed = JSON.parse(rawJson) as { data?: RawApiModel[] };
    if (!Array.isArray(parsed?.data)) return [];
    return parsed.data
      .filter(
        (m) =>
          m?.enabled !== false &&
          typeof m.id === "string" &&
          typeof m.providerID === "string",
      )
      .map((m) => {
        const id = `${m.providerID as string}/${m.id as string}`;
        const cost = m.cost?.[0];
        return {
          id,
          name: asString(m.name) || id,
          free: !!cost && (cost.input ?? 1) === 0 && (cost.output ?? 1) === 0,
          contextWindow:
            typeof m.limit?.context === "number" && m.limit.context > 0 ? m.limit.context : 0,
        };
      })
      .sort((a, b) =>
        a.free !== b.free ? (a.free ? -1 : 1) : a.id.localeCompare(b.id),
      );
  } catch {
    return [];
  }
}

/** Texto de "dónde aparece" para la lista. */
export function modeLabel(mode: AgentMode): string {
  if (mode === "primary") return t("In the chat selector");
  if (mode === "subagent") return t("Used by other agents");
  return t("In the chat and for other agents");
}
