import { VisionModelCandidate } from "./types";

/**
 * Lista de respaldo si `GET /api/model` falla. Revisada contra OpenCode 2.5.1
 * (2026-12-11); `pickVisionModel` solo elige los que el servidor ofrece.
 */
export const FALLBACK_VISION_MODELS: VisionModelCandidate[] = [
  { id: "opencode/mimo-v2.6-flash-free", name: "MiMo-V2.6-Flash Free", costScore: 0 },
  { id: "opencode/deepseek-v4.1-flash-free", name: "DeepSeek V4.1 Flash Free", costScore: 0 },
  { id: "opencode/hy4-flash-free", name: "Hy4 flash Free", costScore: 0 },
  { id: "opencode/nemotron-3.5-super-vl-free", name: "Nemotron 3.5 Super VL Free", costScore: 0 },
  { id: "opencode/muse-ember-1.1-free", name: "Muse Ember 1.1 Free", costScore: 0 },
  { id: "opencode-go/muse-spark-1.3-contributor", name: "Muse Spark 1.3 Contributor", costScore: 0.3 },
  { id: "opencode-go/mimo-v2.6-flash", name: "MiMo-V2.6-Flash", costScore: 0.42 },
  { id: "opencode-go/claude-haiku-5-5", name: "Claude Haiku 5.5", costScore: 0.6 },
  { id: "opencode-go/gpt-6-luna", name: "GPT-6 Luna", costScore: 0.6 },
  { id: "opencode-go/qwen3.8-flash", name: "Qwen3.8 Flash", costScore: 0.62 },
  { id: "opencode-go/glm-5.3-flash", name: "GLM-5.3-Flash", costScore: 0.65 },
  { id: "opencode-go/minimax-m3.1-flash", name: "MiniMax M3.1 Flash", costScore: 0.75 },
  { id: "opencode-go/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash 1017", costScore: 0.75 },
];

interface RawApiModel {
  id?: string;
  providerID?: string;
  name?: string;
  enabled?: boolean;
  capabilities?: {
    input?: string[];
  };
  cost?: Array<{ input?: number; output?: number }>;
}

/**
 * Parses `opencode api GET /api/model` JSON output and returns enabled
 * vision-capable models sorted from free/cheapest to most expensive.
 */
export function parseApiModelsForVision(rawJson: string): VisionModelCandidate[] {
  const parsed = JSON.parse(rawJson) as { data?: RawApiModel[] };
  const list = Array.isArray(parsed?.data) ? parsed.data : [];

  return list
    .filter(
      (m) =>
        m.enabled !== false &&
        typeof m.providerID === "string" &&
        typeof m.id === "string" &&
        Array.isArray(m.capabilities?.input) &&
        m.capabilities.input.includes("image"),
    )
    .map((m) => {
      const inputCost = m.cost?.[0]?.input ?? 999;
      const outputCost = m.cost?.[0]?.output ?? 999;
      return {
        id: `${m.providerID}/${m.id}`,
        name: m.name || `${m.providerID}/${m.id}`,
        costScore: inputCost + outputCost,
      };
    })
    .sort((a, b) => {
      if (a.costScore !== b.costScore) return a.costScore - b.costScore;
      // Prefer public `opencode/` provider over `opencode-go/` when cost is equal
      const aIsPublic = a.id.startsWith("opencode/") ? 0 : 1;
      const bIsPublic = b.id.startsWith("opencode/") ? 0 : 1;
      if (aIsPublic !== bIsPublic) return aIsPublic - bIsPublic;
      return a.name.localeCompare(b.name);
    });
}

/**
 * Selects a vision-capable model for image prompts. Keeps `currentModel` if it
 * already supports images; otherwise picks the cheapest/free available option.
 */
export function pickVisionModel(
  currentModel: string,
  availableOptionValues: string[],
  candidates: VisionModelCandidate[],
): { modelId: string; modelName: string; switched: boolean } | null {
  const effectiveCandidates =
    candidates.length > 0 ? candidates : FALLBACK_VISION_MODELS;
  const availableSet = new Set(availableOptionValues);

  const currentMatch = effectiveCandidates.find((c) => c.id === currentModel);
  if (currentMatch) {
    return {
      modelId: currentMatch.id,
      modelName: currentMatch.name,
      switched: false,
    };
  }

  const best = effectiveCandidates.find((c) => availableSet.has(c.id));
  if (best) {
    return {
      modelId: best.id,
      modelName: best.name,
      switched: true,
    };
  }

  return null;
}
