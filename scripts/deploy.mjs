import { copyFileSync, existsSync, mkdirSync, readFileSync } from "fs";
import os from "os";
import path from "path";
import process from "process";

const PLUGIN_ID = JSON.parse(readFileSync("manifest.json", "utf8")).id;

function readLocalEnv() {
  const envPath = path.resolve(".env.local");
  const values = {};
  if (!existsSync(envPath)) return values;
  const content = readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex === -1) continue;
    const key = line.slice(0, eqIndex).trim();
    const val = line.slice(eqIndex + 1).trim().replace(/^["']|["']$/g, "");
    if (key) values[key] = val;
  }
  return values;
}

function readRegisteredVaultPluginDirs() {
  const configDir = {
    win32: process.env.APPDATA ?? "",
    darwin: path.join(os.homedir(), "Library", "Application Support"),
  }[process.platform] ?? path.join(os.homedir(), ".config");
  const configPath = path.join(configDir, "obsidian", "obsidian.json");
  if (!existsSync(configPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8"));
    const vaults = parsed?.vaults ?? {};
    return Object.values(vaults)
      .map((v) => (typeof v?.path === "string" ? v.path : null))
      .filter((p) => p && existsSync(p))
      .map((vaultPath) => path.join(vaultPath, ".obsidian", "plugins", PLUGIN_ID));
  } catch {
    return [];
  }
}

function resolveTargetDirs() {
  const cliDir = process.argv.find((arg) => arg.startsWith("--dir="));
  if (cliDir) {
    return [cliDir.slice("--dir=".length)];
  }

  if (process.argv.includes("--all-registered")) {
    return readRegisteredVaultPluginDirs();
  }

  const localEnv = readLocalEnv();
  const dirsRaw =
    process.env.OBSIDIAN_PLUGIN_DIRS ||
    localEnv.OBSIDIAN_PLUGIN_DIRS ||
    process.env.OBSIDIAN_PLUGIN_DIR ||
    localEnv.OBSIDIAN_PLUGIN_DIR ||
    "";

  const explicit = dirsRaw
    .split(/[;,]/)
    .map((d) => d.trim())
    .filter(Boolean);

  if (explicit.length > 0) {
    return explicit;
  }

  return readRegisteredVaultPluginDirs();
}

const targetDirs = [...new Set(resolveTargetDirs())];

if (targetDirs.length === 0) {
  console.error(
    "No se encontraron rutas destino. Define OBSIDIAN_PLUGIN_DIRS en .env.local, usa --dir=/ruta o --all-registered.",
  );
  process.exit(1);
}

const files = ["manifest.json", "main.js", "styles.css"];
for (const file of files) {
  if (!existsSync(path.resolve(file))) {
    console.error(`No se encontró ${file}. Ejecuta primero 'npm run build'.`);
    process.exit(1);
  }
}

for (const targetDir of targetDirs) {
  mkdirSync(targetDir, { recursive: true });
  for (const file of files) {
    copyFileSync(path.resolve(file), path.join(targetDir, file));
  }
  console.log(`Desplegado en: ${targetDir}`);
}
