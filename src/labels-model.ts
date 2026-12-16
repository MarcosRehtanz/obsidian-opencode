/**
 * Etiquetas de agentes: agrupan los agentes en el selector del chat y en la
 * pestaña de agentes. Lógica pura.
 *
 * El archivo global (`~/.config/obsidian-opencode/etiquetas.json`) tiene dos
 * secciones con la misma forma `{orden, agentes}`:
 *  - `instalador`: la escribe `.agentes/instalar.py` del vault.
 *  - `manual`: la escribe el plugin cuando cambiás una etiqueta; tiene prioridad.
 * En `manual`, una etiqueta vacía ("") significa «sin etiqueta» a propósito.
 */

import { t } from "./i18n";

export interface LabelSection {
  orden?: string[];
  agentes?: Record<string, string>;
  /** Solo en `manual`: etiquetas borradas por el usuario (no se sugieren ni ordenan). */
  eliminadas?: string[];
}

export interface LabelsFile {
  instalador?: LabelSection;
  manual?: LabelSection;
}

export const NO_LABEL = t("Other");

export function parseLabelsFile(text: string | null): LabelsFile {
  if (!text) return {};
  try {
    const data = JSON.parse(text) as unknown;
    return data && typeof data === "object" ? (data) : {};
  } catch {
    return {};
  }
}

function entries(section: LabelSection | undefined): Record<string, string> {
  const a = section?.agentes;
  return a && typeof a === "object" ? a : {};
}

/** Etiqueta efectiva de un agente ("" = sin etiqueta). */
export function resolveLabel(file: LabelsFile, agent: string): string {
  if (hasManualLabel(file, agent)) return entries(file.manual)[agent] ?? "";
  return entries(file.instalador)[agent] ?? "";
}

/** La etiqueta viene de un cambio manual (se puede restablecer). */
export function hasManualLabel(file: LabelsFile, agent: string): boolean {
  return Object.keys(entries(file.manual)).includes(agent);
}

function deleted(file: LabelsFile): string[] {
  return file.manual?.eliminadas ?? [];
}

/**
 * Orden de los grupos. Si el usuario ordenó (`manual.orden` con contenido),
 * manda ese orden y las etiquetas nuevas del instalador van después; si no,
 * el del instalador. Las borradas no aparecen.
 */
export function labelOrder(file: LabelsFile): string[] {
  const manual = file.manual?.orden ?? [];
  const inst = file.instalador?.orden ?? [];
  const base = manual.length > 0 ? [...manual, ...inst] : inst;
  const gone = deleted(file);
  const out: string[] = [];
  for (const l of base) {
    if (typeof l === "string" && l && !out.includes(l) && !gone.includes(l)) out.push(l);
  }
  return out;
}

/** Agentes con etiqueta asignada (instalador o manual) y su etiqueta efectiva. */
export function labeledAgents(file: LabelsFile): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of new Set([...Object.keys(entries(file.instalador)), ...Object.keys(entries(file.manual))])) {
    const label = resolveLabel(file, name);
    if (label) out[name] = label;
  }
  return out;
}

/** Todas las etiquetas vigentes, en orden: las ordenadas y después las demás en uso. */
export function allLabels(file: LabelsFile): string[] {
  const out = labelOrder(file);
  const extra = [...new Set(Object.values(labeledAgents(file)))]
    .filter((l) => !out.includes(l))
    .sort((a, b) => a.localeCompare(b));
  return [...out, ...extra];
}

/**
 * Agrupa elementos por etiqueta, en el orden del archivo; las etiquetas nuevas
 * van después en orden alfabético y los sin etiqueta al final, en «Otros».
 */
export function groupByLabel<T>(
  items: T[],
  nameOf: (item: T) => string,
  file: LabelsFile,
): Array<{ label: string; items: T[] }> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const label = resolveLabel(file, nameOf(item)) || NO_LABEL;
    const list = groups.get(label) ?? [];
    list.push(item);
    groups.set(label, list);
  }
  const order = labelOrder(file);
  const labels = [...groups.keys()].sort((a, b) => {
    if (a === NO_LABEL) return 1;
    if (b === NO_LABEL) return -1;
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b);
  });
  return labels.map((label) => ({ label, items: groups.get(label) ?? [] }));
}

/**
 * Cambia la etiqueta manual de un agente. `null` borra el cambio manual
 * (vuelve a la del instalador); "" deja al agente sin etiqueta.
 */
function cloneManual(file: LabelsFile): Required<LabelSection> {
  return {
    orden: [...(file.manual?.orden ?? [])],
    agentes: { ...entries(file.manual) },
    eliminadas: [...deleted(file)],
  };
}

export function setManualLabel(file: LabelsFile, agent: string, label: string | null): LabelsFile {
  const manual = cloneManual(file);
  if (label === null) {
    delete manual.agentes[agent];
  } else {
    const clean = label.trim();
    manual.agentes[agent] = clean;
    // Usar una etiqueta borrada la vuelve a la vida.
    manual.eliminadas = manual.eliminadas.filter((l) => l !== clean);
    if (clean && manual.orden.length > 0 && !manual.orden.includes(clean)) manual.orden.push(clean);
  }
  return { ...file, manual };
}

/** Crea una etiqueta vacía al final del orden. */
export function createLabel(file: LabelsFile, label: string): LabelsFile {
  const clean = label.trim();
  if (!clean) return file;
  const manual = cloneManual(file);
  manual.eliminadas = manual.eliminadas.filter((l) => l !== clean);
  const order = labelOrder({ ...file, manual });
  manual.orden = order.includes(clean) ? order : [...order, clean];
  return { ...file, manual };
}

/** Mueve una etiqueta `delta` posiciones (−1 sube, +1 baja). */
export function moveLabel(file: LabelsFile, label: string, delta: number): LabelsFile {
  const order = allLabels(file);
  const i = order.indexOf(label);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= order.length) return file;
  order.splice(i, 1);
  order.splice(j, 0, label);
  const manual = cloneManual(file);
  manual.orden = order;
  return { ...file, manual };
}

/**
 * Renombra una etiqueta: sus agentes pasan a la nueva (si ya existe, se
 * juntan) y la vieja queda borrada.
 */
export function renameLabel(file: LabelsFile, oldLabel: string, newLabel: string): LabelsFile {
  const clean = newLabel.trim();
  if (!clean || clean === oldLabel) return file;
  const order = allLabels(file);
  const manual = cloneManual(file);
  for (const [agent, label] of Object.entries(labeledAgents(file))) {
    if (label === oldLabel) manual.agentes[agent] = clean;
  }
  manual.orden = order.includes(clean)
    ? order.filter((l) => l !== oldLabel)
    : order.map((l) => (l === oldLabel ? clean : l));
  manual.eliminadas = [...manual.eliminadas.filter((l) => l !== clean), oldLabel];
  return { ...file, manual };
}

/** Borra una etiqueta: sus agentes quedan sin etiqueta («Otros»). */
export function deleteLabel(file: LabelsFile, label: string): LabelsFile {
  const order = allLabels(file);
  const manual = cloneManual(file);
  for (const [agent, l] of Object.entries(labeledAgents(file))) {
    if (l === label) manual.agentes[agent] = "";
  }
  manual.orden = order.filter((l) => l !== label);
  if (!manual.eliminadas.includes(label)) manual.eliminadas.push(label);
  return { ...file, manual };
}

/** Cuántos agentes con etiqueta tiene cada una (las vacías, con 0). */
export function labelCounts(file: LabelsFile): Array<{ label: string; count: number }> {
  const agents = Object.values(labeledAgents(file));
  return allLabels(file).map((label) => ({ label, count: agents.filter((l) => l === label).length }));
}

/** Renombrar un agente: su etiqueta manual lo sigue. */
export function renameInLabels(file: LabelsFile, oldName: string, newName: string): LabelsFile {
  if (!hasManualLabel(file, oldName)) return file;
  const label = resolveLabel(file, oldName);
  return setManualLabel(setManualLabel(file, oldName, null), newName, label);
}
