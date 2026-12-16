/**
 * Helpers puros para la API HTTP de OpenCode (`opencode api <MÉTODO> <ruta>`).
 *
 * Toda consulta tiene que llevar `location[directory]=<vault>`: sin ese
 * parámetro OpenCode responde sobre el directorio home y no sobre el vault
 * (por ejemplo, `GET /api/model` devuelve una lista vacía).
 */

/** Agrega `location[directory]=<vaultPath>` a una ruta de la API. */
export function buildApiPath(apiPath: string, vaultPath: string): string {
  const sep = apiPath.includes("?") ? "&" : "?";
  return `${apiPath}${sep}${encodeURIComponent("location[directory]")}=${encodeURIComponent(vaultPath)}`;
}

/** Cantidad de elementos de `data` en una respuesta (0 si no es una lista). */
export function countApiItems(rawJson: string): number {
  try {
    const parsed = JSON.parse(rawJson) as { data?: unknown };
    return Array.isArray(parsed?.data) ? parsed.data.length : 0;
  } catch {
    return 0;
  }
}

/**
 * Devuelve el modelo declarado por un agente (`proveedor/modelo`) a partir de
 * la respuesta de `GET /api/agent/{id}`, o `null` si el agente no fija modelo.
 */
export function parseAgentModel(rawJson: string): string | null {
  try {
    const parsed = JSON.parse(rawJson) as {
      data?: { model?: { id?: unknown; providerID?: unknown } | null };
    };
    const model = parsed?.data?.model;
    if (
      model &&
      typeof model.id === "string" &&
      typeof model.providerID === "string" &&
      model.id &&
      model.providerID
    ) {
      return `${model.providerID}/${model.id}`;
    }
  } catch {
    // Respuesta inválida: se trata como agente sin modelo propio.
  }
  return null;
}

export interface AgentModelDecision {
  /** Modelo a fijar en la sesión, o `null` si no hay que cambiar nada. */
  target: string | null;
  /** Modelo elegido por el usuario antes de entrar a un agente con modelo propio. */
  savedModel: string | null;
  /** El agente declara un modelo que el servidor no ofrece. */
  unavailable: boolean;
}

/**
 * Decide qué modelo mostrar/usar al cambiar de agente.
 *
 * ACP no actualiza la opción `model` al cambiar de modo, aunque el agente
 * declare uno propio: el selector seguía mostrando el modelo anterior. Si el
 * agente tiene modelo, se fija ese y se recuerda el del usuario; al volver a un
 * agente sin modelo, se restaura el del usuario.
 */
export function decideAgentModel(input: {
  agentModel: string | null;
  currentModel: string;
  savedModel: string | null;
  availableModels: string[];
}): AgentModelDecision {
  const { agentModel, currentModel, savedModel, availableModels } = input;

  if (agentModel) {
    if (!availableModels.includes(agentModel)) {
      return { target: null, savedModel, unavailable: true };
    }
    return {
      target: agentModel === currentModel ? null : agentModel,
      savedModel: savedModel ?? currentModel,
      unavailable: false,
    };
  }

  if (savedModel && savedModel !== currentModel && availableModels.includes(savedModel)) {
    return { target: savedModel, savedModel: null, unavailable: false };
  }
  return { target: null, savedModel: null, unavailable: false };
}
