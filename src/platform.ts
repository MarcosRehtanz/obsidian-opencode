import { existsSync, readFileSync } from "fs";
import * as os from "os";
import * as path from "path";

/** Lo que cambia entre Linux, Mac y Windows. Se puede armar a mano en las pruebas. */
export interface System {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  exists: (file: string) => boolean;
  read: (file: string) => string;
}

export function currentSystem(): System {
  return {
    platform: process.platform,
    home: os.homedir(),
    env: process.env,
    exists: existsSync,
    read: (file) => readFileSync(file, "utf8"),
  };
}

/** Carpeta de configuración: OpenCode usa `~/.config` también en Mac y Windows. */
export function configDir(): string {
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
}

function pathOf(sys: System): path.PlatformPath {
  return sys.platform === "win32" ? path.win32 : path.posix;
}

/**
 * Carpetas del PATH más las de los instaladores habituales: las aplicaciones de
 * escritorio no siempre heredan el PATH de la terminal (en Mac, nunca).
 */
export function searchDirs(sys: System): string[] {
  const p = pathOf(sys);
  const { home, env } = sys;
  // En Windows la variable suele llamarse `Path`.
  const current = env[Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH"] ?? "";
  const extra =
    sys.platform === "win32"
      ? [
          p.join(home, ".opencode", "bin"),
          p.join(env.APPDATA || p.join(home, "AppData", "Roaming"), "npm"),
          p.join(env.LOCALAPPDATA || p.join(home, "AppData", "Local"), "pnpm"),
          p.join(home, ".bun", "bin"),
        ]
      : [
          p.join(home, ".opencode", "bin"),
          p.join(home, ".local", "bin"),
          p.join(home, ".bun", "bin"),
          "/opt/homebrew/bin",
          "/usr/local/bin",
          "/usr/bin",
          "/bin",
        ];
  return [...new Set([...current.split(p.delimiter).filter(Boolean), ...extra])];
}

/** Variables de entorno para OpenCode, con el PATH completo. */
export function childEnv(sys: System = currentSystem()): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(sys.env).filter(([k]) => k.toUpperCase() !== "PATH"));
  return { ...env, PATH: searchDirs(sys).join(pathOf(sys).delimiter) };
}

/**
 * npm y pnpm dejan en Windows un `opencode.cmd` que llama al programa de verdad.
 * Un `.cmd` no se puede iniciar sin pasar por la consola, así que se busca el
 * `.exe` al que apunta.
 */
function exeFromShim(shim: string, sys: System): string | null {
  const p = pathOf(sys);
  try {
    const target = sys.read(shim).match(/"%(?:~dp0|dp0%)\\?([^"%]+\.exe)"/i)?.[1];
    const exe = target && p.join(p.dirname(shim), target);
    return exe && sys.exists(exe) ? exe : null;
  } catch {
    return null;
  }
}

/** Ruta escrita a mano: acepta comillas («Copiar como ruta» de Windows) y `~`. */
function cleanPath(raw: string, sys: System): string {
  const p = raw.trim().replace(/^(["'])(.*)\1$/, "$2");
  return /^~[\\/]/.test(p) ? pathOf(sys).join(sys.home, p.slice(2)) : p;
}

/** Ruta puesta a mano en los ajustes, o "" si se busca en los lugares de siempre. */
export function customExecutable(setting: string, sys: System = currentSystem()): string {
  const p = cleanPath(setting, sys);
  return p === "opencode" ? "" : p;
}

/** El programa a iniciar. Si no aparece, devuelve un nombre que no existe y el inicio falla con ENOENT. */
export function findOpenCode(setting: string, sys: System = currentSystem()): string {
  const p = pathOf(sys);
  const custom = customExecutable(setting, sys);
  if (sys.platform !== "win32") {
    if (custom) return custom;
    const own = p.join(sys.home, ".opencode", "bin", "opencode");
    return sys.exists(own) ? own : "opencode";
  }
  if (custom) return /\.(cmd|bat|ps1)$/i.test(custom) ? (exeFromShim(custom.replace(/\.ps1$/i, ".cmd"), sys) ?? custom) : custom;
  const own = p.join(sys.home, ".opencode", "bin");
  for (const dir of [own, ...searchDirs(sys)]) {
    const exe = p.join(dir, "opencode.exe");
    if (sys.exists(exe)) return exe;
    const shim = p.join(dir, "opencode.cmd");
    const target = sys.exists(shim) ? exeFromShim(shim, sys) : null;
    if (target) return target;
  }
  return "opencode.exe";
}

/** Carpeta donde el instalador oficial deja OpenCode. Es la primera en la que se busca. */
export function ownBinDir(home: string): string {
  return path.join(home, ".opencode", "bin");
}

/** Descarga oficial para Windows: un `.zip` que solo trae `opencode.exe`. */
export function windowsDownloadUrl(env: NodeJS.ProcessEnv = process.env): string {
  // Obsidian para x64 puede correr emulado en un equipo ARM: esta variable dice el procesador real.
  const arch = env.PROCESSOR_IDENTIFIER?.startsWith("ARM") ? "arm64" : "x64";
  return `https://opencode.ai/update/api/latest/cli/opencode/opencode-windows-${arch}.zip`;
}

/** Ruta con `/` y sin barra final, para comparar y mostrar. */
export function slashPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/(?<=.)\/+$/, "");
}

/** Windows y Mac no distinguen mayúsculas, y Mac puede escribir los acentos de otra forma. */
function pathKey(p: string, platform: NodeJS.Platform): string {
  const s = slashPath(p).normalize("NFC");
  return platform === "win32" || platform === "darwin" ? s.toLowerCase() : s;
}

export function samePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  return pathKey(a, platform) === pathKey(b, platform);
}

/** Parte de `file` que queda dentro de `dir`, con `/`, o `null` si está afuera. */
export function pathInside(file: string, dir: string, platform: NodeJS.Platform = process.platform): string | null {
  const parts = slashPath(file).split("/");
  const base = slashPath(dir).split("/");
  if (parts.length <= base.length) return null;
  return samePath(parts.slice(0, base.length).join("/"), base.join("/"), platform)
    ? parts.slice(base.length).join("/")
    : null;
}
