import { readFileSync, promises as fs } from "fs";
import * as path from "path";
import { LabelsFile, parseLabelsFile } from "./labels-model";
import { configDir } from "./platform";

/** Archivo global de etiquetas, compartido por todos los vaults. */
export function labelsPath(): string {
  return path.join(configDir(), "obsidian-opencode", "etiquetas.json");
}

/** Se lee en cada uso: es chico y lo puede cambiar instalar.py o otro vault. */
export function readLabels(): LabelsFile {
  try {
    return parseLabelsFile(readFileSync(labelsPath(), "utf8"));
  } catch {
    return {};
  }
}

export async function writeLabels(file: LabelsFile): Promise<void> {
  const p = labelsPath();
  await fs.mkdir(path.dirname(p), { recursive: true });
  // Se relee justo antes para no pisar lo que escribió otro proceso.
  let current: LabelsFile = {};
  try {
    current = parseLabelsFile(await fs.readFile(p, "utf8"));
  } catch {
    // Sin archivo todavía.
  }
  const merged: LabelsFile = { ...current, manual: file.manual };
  await fs.writeFile(p, JSON.stringify(merged, null, 1) + "\n", "utf8");
}
