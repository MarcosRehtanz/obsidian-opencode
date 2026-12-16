// Prueba el cliente del plugin con el OpenCode instalado en este equipo, en un
// vault temporal con espacios y acentos. No usa modelos ni envía mensajes.
import assert from "assert/strict";
import esbuild from "esbuild";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { createRequire } from "module";
import os from "os";
import path from "path";
import process from "process";

const require = createRequire(import.meta.url);
globalThis.window = globalThis;

const bundle = esbuild.buildSync({
  stdin: {
    contents: `import "./tests/lang-en"; export * from "./src/acp-client"; export { findOpenCode } from "./src/platform";`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["obsidian"],
  write: false,
});
const mod = { exports: {} };
new Function("exports", "require", "module", bundle.outputFiles[0].text)(
  mod.exports,
  (id) => (id === "obsidian" ? {} : require(id)),
  mod,
);
const { OpenCodeAcpClient, findOpenCode } = mod.exports;

const root = mkdtempSync(path.join(os.tmpdir(), "opencode-agents-"));
const vault = path.join(root, "Mi vault ñandú");
mkdirSync(path.join(vault, ".opencode", "agents"), { recursive: true });
writeFileSync(path.join(vault, ".opencode", "agents", "prueba.md"), "---\ndescription: Prueba\n---\nHola\n");

const step = async (name, fn) => {
  const start = Date.now();
  const detail = await fn();
  console.log(`ok  ${name}${detail ? `: ${detail}` : ""} (${((Date.now() - start) / 1000).toFixed(1)} s)`);
};

console.log(`${process.platform} ${process.arch}, Node ${process.version}`);
const client = new OpenCodeAcpClient(vault, "opencode", {});
let failed = false;
try {
  await step("avisa cuando la ruta no existe", async () => {
    client.setExecutablePath(path.join(root, "no-existe", "opencode"));
    await assert.rejects(client.ensureStarted());
    assert.equal(client.notFound, true);
    client.setExecutablePath("opencode");
  });
  await step("encuentra OpenCode", () => findOpenCode("opencode"));
  await step("se conecta", async () => {
    await client.ensureStarted();
    assert.equal(client.getStatus(), "connected");
    assert.equal(client.notFound, false);
  });
  await step("ve el agente del vault", async () => {
    const agents = (await client.listAgents(["prueba"])) ?? [];
    assert.ok(agents.some((a) => a.id === "prueba"), `agentes: ${agents.map((a) => a.id)}`);
    return `${agents.length} agentes`;
  });
  await step("lista modelos sin cuenta", async () => {
    const models = await client.listModels();
    assert.ok(models.length > 0);
    return `${models.length} modelos`;
  });
  await step("crea, encuentra, renombra y elimina un chat", async () => {
    const { sessionId } = await client.newSession();
    const find = async () => (await client.listChatSessions()).find((s) => s.id === sessionId);
    assert.ok(await find(), "el chat nuevo no aparece en la lista del vault");
    await client.renameSession(sessionId, "Título con eñe");
    assert.equal((await find())?.title, "Título con eñe");
    await client.putInstructionEntry(sessionId, "contexto-prueba", "ñ".repeat(100_000));
    assert.deepEqual(await client.listInstructionEntries(sessionId), ["contexto-prueba"]);
    await client.deleteSession(sessionId);
    assert.equal(await find(), undefined);
  });
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  client.stop();
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch {
    // En Windows la carpeta puede seguir en uso por el servicio de OpenCode.
  }
}
process.exit(failed ? 1 : 0);
