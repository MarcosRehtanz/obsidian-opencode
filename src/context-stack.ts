/**
 * Pila de contexto: lo que recibe el modelo al empezar una sesión con un
 * agente, en orden, y cuánto ocupa de su ventana. Lógica pura.
 *
 * Es una estimación (bytes / 4): no incluye el prompt interno de OpenCode ni
 * las definiciones de herramientas.
 */
import { estimateTokens, formatKB, formatTokens } from "./contexts-model";
import { t } from "./i18n";

export type StackLayerKind = "rules" | "agent" | "context" | "skills" | "message";

export interface StackLayer {
  kind: StackLayerKind;
  label: string;
  detail: string;
  /** Bytes que suma la capa; `null` si no se sabe o no se cuenta. */
  bytes: number | null;
  heavy: boolean;
  /** Ruta de la nota (reglas o contexto), para abrirla. */
  path?: string;
}

export interface StackInput {
  agentName: string;
  /** Tamaño de AGENTS.md, o `null` si el vault no lo tiene. */
  rulesBytes: number | null;
  rulesPath?: string;
  /** Bytes de las instrucciones; `null` si vienen dentro de OpenCode y no se ven. */
  agentBytes: number | null;
  /** Las instrucciones salen del archivo del agente. */
  agentFromFile: boolean;
  contexts: Array<{ name: string; path: string; bytes: number; notes: number; heavy: boolean }>;
  isSubagent: boolean;
  /** Modelo con el que se calcula la ventana, y si es el elegido en el chat. */
  model: string | null;
  modelFromChat: boolean;
  /** Ventana del modelo en tokens; 0 si no se sabe. */
  contextWindow: number;
}

export interface StackSummary {
  layers: StackLayer[];
  totalBytes: number;
  totalTokens: number;
  /** Texto del total, por ejemplo «Aprox. 10.347 tokens». */
  title: string;
  /** Explicación de la ventana y el modelo. */
  detail: string;
}

/** «Menos del 1 %», «3 %», «más de la ventana». */
export function windowShare(tokens: number, window: number): string {
  if (window <= 0) return "";
  const pct = (tokens / window) * 100;
  if (pct > 100) return t("More than the window");
  if (pct < 1) return t("Less than 1%");
  return t("{0}%", Math.round(pct));
}

export function buildContextStack(input: StackInput): StackSummary {
  const layers: StackLayer[] = [];

  layers.push(
    input.rulesBytes !== null
      ? {
          kind: "rules",
          label: t("Vault rules"),
          detail: `${formatKB(input.rulesBytes)}, AGENTS.md`,
          bytes: input.rulesBytes,
          heavy: false,
          path: input.rulesPath,
        }
      : {
          kind: "rules",
          label: t("Vault rules"),
          detail: t("No AGENTS.md"),
          bytes: null,
          heavy: false,
        },
  );

  layers.push({
    kind: "agent",
    label: t("Agent instructions"),
    detail:
      input.agentBytes === null
        ? t("Built into OpenCode")
        : `${formatKB(input.agentBytes)}, ${input.agentFromFile ? t("from the agent's file") : t("from OpenCode")}`,
    bytes: input.agentBytes,
    heavy: false,
  });

  if (input.isSubagent) {
    if (input.contexts.length > 0) {
      layers.push({
        kind: "context",
        label: t("Contexts"),
        detail: t("A subagent doesn't get them: it runs in a session opened by another agent"),
        bytes: null,
        heavy: false,
      });
    }
  } else {
    for (const c of input.contexts) {
      layers.push({
        kind: "context",
        label: c.name,
        detail: `${formatKB(c.bytes)}, ${c.notes} ${c.notes === 1 ? t("note") : t("notes")}`,
        bytes: c.bytes,
        heavy: c.heavy,
        path: c.path,
      });
    }
  }

  layers.push({ kind: "skills", label: t("Skills"), detail: t("Only when used"), bytes: null, heavy: false });
  layers.push({ kind: "message", label: t("Your message"), detail: t("Whatever you type"), bytes: null, heavy: false });

  const totalBytes = layers.reduce((sum, l) => sum + (l.bytes ?? 0), 0);
  const totalTokens = estimateTokens(totalBytes);

  const parts: string[] = [];
  const share = windowShare(totalTokens, input.contextWindow);
  if (share && input.model) {
    parts.push(
      t("{0} of the {1} tokens {2} accepts.", share, formatTokens(input.contextWindow), input.model),
    );
  } else if (input.model) {
    parts.push(t("The context window of {0} is unknown.", input.model));
  } else {
    parts.push(t("No model selected in the chat, so the window can't be calculated."));
  }
  if (input.modelFromChat && input.model) parts.push(t("Uses the model selected in the chat."));
  parts.push(t("Doesn't include OpenCode's internal prompt or tools."));

  return {
    layers,
    totalBytes,
    totalTokens,
    title: t("About {0} tokens", formatTokens(totalTokens)),
    detail: parts.join(" "),
  };
}
