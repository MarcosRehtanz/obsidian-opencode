import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import esbuild from "esbuild";

const require = createRequire(import.meta.url);

function loadTsModule(entryPoint) {
  const result = esbuild.buildSync({
    stdin: {
      contents: `import "./tests/lang-es"; export * from "./${entryPoint}";`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["obsidian"],
    write: false,
  });
  const mod = { exports: {} };
  new Function("exports", "require", "module", result.outputFiles[0].text)(
    mod.exports,
    (id) => (id === "obsidian" ? {} : require(id)),
    mod,
  );
  return mod.exports;
}

const { childEnv, customExecutable, findOpenCode, pathInside, samePath, searchDirs, windowsDownloadUrl } =
  loadTsModule("src/platform.ts");
const { toVaultRelativePath } = loadTsModule("src/markdown-actions.ts");
const { parseApiSessions } = loadTsModule("src/sessions-model.ts");
const { parseSkills, tildePath } = loadTsModule("src/tools-model.ts");

/** Un equipo de mentira: `files` son los archivos que existen y su texto. */
function system(platform, files = {}, env = {}) {
  return {
    platform,
    home: { win32: "C:\\Users\\Ana", darwin: "/Users/ana", linux: "/home/ana" }[platform],
    env,
    exists: (f) => f in files,
    read: (f) => {
      if (!(f in files)) throw new Error("ENOENT");
      return files[f];
    },
  };
}

const NPM_DIR = "C:\\Users\\Ana\\AppData\\Roaming\\npm";
const NPM_EXE = `${NPM_DIR}\\node_modules\\@opencode\\cli\\bin\\opencode.exe`;
const NPM_SHIM = `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@opencode\\cli\\bin\\opencode.exe"   %*\r\n`;

test("PATH en Linux y Mac: agrega las carpetas que faltan, sin repetir", () => {
  const env = childEnv(system("linux", {}, { PATH: "/home/ana/.opencode/bin:/usr/bin", LANG: "es" }));
  const dirs = env.PATH.split(":");
  assert.equal(dirs.filter((d) => d === "/home/ana/.opencode/bin").length, 1);
  assert.ok(dirs.includes("/home/ana/.local/bin"));
  assert.equal(env.LANG, "es");
  // Homebrew en Mac: las aplicaciones no heredan el PATH de la terminal.
  assert.ok(searchDirs(system("darwin", {}, { PATH: "/usr/bin:/bin" })).includes("/opt/homebrew/bin"));
});

test("PATH en Windows: separa con ; y deja una sola variable", () => {
  const env = childEnv(system("win32", {}, { Path: "C:\\Windows;C:\\Program Files\\Git\\cmd", APPDATA: "C:\\Users\\Ana\\AppData\\Roaming" }));
  assert.deepEqual(Object.keys(env).filter((k) => k.toUpperCase() === "PATH"), ["PATH"]);
  const dirs = env.PATH.split(";");
  assert.deepEqual(dirs.slice(0, 2), ["C:\\Windows", "C:\\Program Files\\Git\\cmd"]);
  assert.ok(dirs.includes("C:\\Users\\Ana\\.opencode\\bin"));
  assert.ok(dirs.includes(NPM_DIR));
  assert.ok(!dirs.some((d) => d.startsWith("/")));
});

test("busca OpenCode en su carpeta, en el PATH y en la instalación de npm", () => {
  assert.equal(findOpenCode("opencode", system("linux")), "opencode");
  assert.equal(
    findOpenCode("", system("darwin", { "/Users/ana/.opencode/bin/opencode": "" })),
    "/Users/ana/.opencode/bin/opencode",
  );
  const own = "C:\\Users\\Ana\\.opencode\\bin\\opencode.exe";
  assert.equal(findOpenCode("opencode", system("win32")), "opencode.exe");
  assert.equal(findOpenCode("opencode", system("win32", { [own]: "", "D:\\bin\\opencode.exe": "" }, { Path: "D:\\bin" })), own);
  assert.equal(findOpenCode("opencode", system("win32", { "D:\\bin\\opencode.exe": "" }, { Path: "D:\\bin" })), "D:\\bin\\opencode.exe");
  // npm deja un `.cmd`, que Windows no puede iniciar directamente.
  const npm = { [`${NPM_DIR}\\opencode.cmd`]: NPM_SHIM, [NPM_EXE]: "" };
  assert.equal(findOpenCode("opencode", system("win32", npm)), NPM_EXE);
  assert.equal(findOpenCode(`${NPM_DIR}\\opencode.cmd`, system("win32", npm)), NPM_EXE);
  assert.equal(findOpenCode(`${NPM_DIR}\\opencode.ps1`, system("win32", npm)), NPM_EXE);
});

test("ruta escrita a mano: comillas de Windows y ~", () => {
  const win = system("win32");
  assert.equal(customExecutable('"C:\\Mis programas\\opencode.exe"', win), "C:\\Mis programas\\opencode.exe");
  assert.equal(customExecutable("~\\bin\\opencode.exe", win), "C:\\Users\\Ana\\bin\\opencode.exe");
  assert.equal(customExecutable(" ~/bin/opencode ", system("linux")), "/home/ana/bin/opencode");
  assert.equal(customExecutable("opencode", win), "");
  assert.equal(customExecutable("", win), "");
});

test("compara rutas como lo hace cada sistema", () => {
  assert.ok(samePath("C:\\Users\\Ana\\Vault", "c:/users/ana/vault/", "win32"));
  assert.ok(samePath("/Users/ana/Ingenieri\u0301a", "/Users/ana/Ingenier\u00eda", "darwin"));
  assert.ok(!samePath("/home/ana/Vault", "/home/ana/vault", "linux"));
  assert.equal(pathInside("C:\\Users\\Ana\\Vault\\Notas\\A.md", "c:\\Users\\Ana\\Vault", "win32"), "Notas/A.md");
  assert.equal(pathInside("/home/ana/vault-2/A.md", "/home/ana/vault", "linux"), null);
  assert.equal(pathInside("/home/ana/vault", "/home/ana/vault", "linux"), null);
});

test("notas del vault en rutas de Windows", () => {
  const vault = "C:\\Users\\Ana\\Mi vault";
  assert.equal(toVaultRelativePath("C:\\Users\\Ana\\Mi vault\\Notas\\Ñandú.md", vault, "win32"), "Notas/Ñandú.md");
  assert.equal(toVaultRelativePath("Notas\\A.md", vault, "win32"), "Notas/A.md");
  assert.equal(toVaultRelativePath("D:\\otro\\A.md", vault, "win32"), null);
  assert.equal(toVaultRelativePath("\\\\servidor\\otro\\A.md", vault, "win32"), null);
});

test("chats, skills y carpeta personal en Windows", () => {
  const vault = "C:\\Users\\Ana\\Vault";
  const sessions = JSON.stringify({
    data: [
      { id: "a", location: { directory: "c:\\Users\\Ana\\Vault" } },
      { id: "b", location: { directory: "C:\\Users\\Ana\\Otro" } },
    ],
  });
  assert.deepEqual(parseApiSessions(sessions, vault, "win32").map((s) => s.id), ["a"]);
  const skills = JSON.stringify({
    data: [
      { id: "una", path: "C:\\Users\\Ana\\Vault\\.opencode\\skills\\una\\SKILL.md" },
      { id: "otra", path: "C:\\Users\\Ana\\.claude\\skills\\otra\\SKILL.md" },
    ],
  });
  const parsed = parseSkills(skills, vault, "C:\\Users\\Ana", "win32");
  assert.deepEqual(parsed.map((s) => [s.id, s.source, s.location]), [
    ["otra", "personal", "~/.claude/skills"],
    ["una", "vault", ".opencode/skills"],
  ]);
  assert.equal(tildePath("D:\\datos", "C:\\Users\\Ana", "win32"), "D:/datos");
});

test("la descarga de Windows depende del procesador", () => {
  assert.match(windowsDownloadUrl({ PROCESSOR_IDENTIFIER: "Intel64 Family 6" }), /windows-x64\.zip$/);
  assert.match(windowsDownloadUrl({ PROCESSOR_IDENTIFIER: "ARMv8 (64-bit)" }), /windows-arm64\.zip$/);
});
