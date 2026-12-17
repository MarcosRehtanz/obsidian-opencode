import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import test from "node:test";
import esbuild from "esbuild";

const require = createRequire(import.meta.url);

const { outputFiles } = esbuild.buildSync({
  stdin: {
    contents: `
      import "./tests/lang-es";
      export * from "./src/links-model";
      export * from "./src/links-tools";
      export * from "./src/tool-server";
      export * from "./src/chat-state";`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  write: false,
});
const mod = { exports: {} };
new Function("exports", "require", "module", outputFiles[0].text)(mod.exports, require, mod);
const { ToolServer, applySessionUpdate, brokenLinks, linkTools, linksTo, mentionPattern, orphanNotes, pathBetween } =
  mod.exports;

const index = {
  notes: ["Huerta/Plan.md", "Huerta/Riego.md", "Inicio.md", "Suelta.md", "Isla/A.md", "Isla/B.md"],
  resolved: {
    "Inicio.md": { "Huerta/Plan.md": 2, "Inicio.md": 1 },
    "Huerta/Plan.md": { "Huerta/Riego.md": 1, "foto.png": 1 },
    "Suelta.md": { "Suelta.md": 3 },
    "Isla/A.md": { "Isla/B.md": 1 },
    "Isla/B.md": { "Isla/A.md": 1 },
  },
  unresolved: {
    "Inicio.md": { Compost: 1, Abono: 1 },
    "Huerta/Plan.md": { Compost: 2 },
  },
};
const texts = {
  "Inicio.md": "El [[Plan]] de la huerta.",
  "Suelta.md": "Revisar el plan. Planificar no cuenta, ni aplan.",
  "Huerta/Riego.md": "Según el Proyecto Huerta, y el PLAN de riego.",
  "Isla/A.md": "Ver [[Plan de riego]], ![[Plan.png]] y [esto](Plan%20B.md).",
};
const source = {
  index: () => index,
  resolve: (name) => index.notes.find((p) => p === name || p.endsWith(`/${name}.md`) || p === `${name}.md`) ?? null,
  folder: (name) => ({ Huerta: "Huerta", "Huerta/": "Huerta", "/vault/Huerta": "Huerta", "/": "" })[name] ?? null,
  names: (path) => (path === "Huerta/Plan.md" ? ["Plan", "Proyecto Huerta"] : [path.split("/").pop().slice(0, -3)]),
  read: async (path) => texts[path] ?? "",
};
const tools = Object.fromEntries(linkTools(source).map((tool) => [tool.name, tool]));

test("quién enlaza a una nota, sin contar los enlaces a sí misma", () => {
  assert.deepEqual(linksTo(index.resolved, "Huerta/Plan.md"), [{ path: "Inicio.md", count: 2 }]);
  assert.deepEqual(linksTo(index.resolved, "Suelta.md"), []);
});

test("notas sueltas y enlaces rotos", () => {
  assert.deepEqual(orphanNotes(index), ["Inicio.md", "Suelta.md"]);
  assert.deepEqual(brokenLinks(index), [
    { target: "Compost", sources: ["Huerta/Plan.md", "Inicio.md"] },
    { target: "Abono", sources: ["Inicio.md"] },
  ]);
});

test("camino entre dos notas, en los dos sentidos", () => {
  assert.deepEqual(pathBetween(index.resolved, "Inicio.md", "Huerta/Riego.md"), [
    { path: "Inicio.md", forward: true },
    { path: "Huerta/Plan.md", forward: true },
    { path: "Huerta/Riego.md", forward: true },
  ]);
  assert.deepEqual(
    pathBetween(index.resolved, "Huerta/Riego.md", "Inicio.md").map((s) => s.forward),
    [true, false, false],
  );
  // Si se enlazan las dos, se lee en el sentido pedido.
  assert.equal(pathBetween(index.resolved, "Isla/B.md", "Isla/A.md")[1].forward, true);
  assert.equal(pathBetween(index.resolved, "Inicio.md", "Isla/A.md"), null);
});

test("menciones: palabra entera, sin mayúsculas, con acentos y símbolos", () => {
  const count = (names, text) => text.match(mentionPattern(names))?.length ?? 0;
  assert.equal(count(["Plan"], "plan, PLAN; planes aplan Plan"), 3);
  assert.equal(count(["Año"], "año daño años"), 1);
  assert.equal(count(["C++ (notas)"], "Ver C++ (notas)."), 1);
  assert.equal(mentionPattern(["C", " "]), null);
});

test("las herramientas devuelven listas de notas, no su contenido", async () => {
  assert.equal(
    await tools.note_links.run({ note: "Plan" }),
    "Huerta/Plan.md\n\nLinked from (1):\n- Inicio.md (2 links)\n\n" +
      "Links to (2):\n- foto.png\n- Huerta/Riego.md\n\nLinks to notes that don't exist (1):\n- Compost (2 links)",
  );
  assert.equal(
    await tools.path_between.run({ from: "Riego", to: "Inicio" }),
    "Huerta/Riego.md\n← is linked from Huerta/Plan.md\n← is linked from Inicio.md",
  );
  const mentions = await tools.unlinked_mentions.run({ note: "Plan" });
  assert.match(mentions, /\(2\):\n- Huerta\/Riego\.md \(2\)\n- Suelta\.md \(1\)$/);
  assert.doesNotMatch(mentions, /Inicio|Isla|Según/);
  assert.match(await tools.unlinked_mentions.run({ note: "Plan", folder: "Huerta/" }), /\(1\):\n- Huerta\/Riego/);
  assert.equal(await tools.orphan_notes.run({ folder: "Huerta" }), "Notes with no incoming links: none");
  assert.match(await tools.orphan_notes.run({ folder: "/" }), /Suelta/);
  assert.match(await tools.broken_links.run({ folder: "/vault/Huerta" }), /^- Compost ← Huerta\/Plan\.md$/m);
  // «Ninguna» sería una respuesta falsa.
  for (const name of ["orphan_notes", "broken_links", "unlinked_mentions"]) {
    await assert.rejects(tools[name].run({ note: "Plan", folder: "Huerto" }), /no folder called "Huerto"/);
  }
  assert.match(await tools.broken_links.run({}), /- Compost ← Huerta\/Plan\.md, Inicio\.md\n- Abono ← Inicio\.md/);
});

test("un nombre que no existe dice quién lo enlaza o qué se le parece", async () => {
  await assert.rejects(tools.note_links.run({ note: "[[compost]]" }), /does not exist, but these notes link to it:\n- Huerta/);
  const deep = { ...index, unresolved: { "Inicio.md": { "Notas/Abono": 1 } } };
  const [links] = linkTools({ ...source, index: () => deep });
  await assert.rejects(links.run({ note: "abono" }), /^Error: "Notas\/Abono" does not exist/);
  await assert.rejects(tools.note_links.run({ note: "rieg" }), /Similar:\n- Huerta\/Riego\.md/);
  await assert.rejects(tools.note_links.run({}), /Missing "note"/);
});

test("una lista larga se corta y lo dice", async () => {
  const many = Array.from({ length: 130 }, (_, i) => `n${i}.md`);
  const [orphans] = linkTools({ ...source, index: () => ({ notes: many, resolved: {}, unresolved: {} }) }).filter(
    (tool) => tool.name === "orphan_notes",
  );
  const out = await orphans.run({});
  assert.match(out, /^Notes with no incoming links \(130\):/);
  assert.match(out, /… and 30 more/);
});

/** Pedido HTTP sin los encabezados que agrega `fetch`. */
function request(url, { method = "POST", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve({ status: res.statusCode, json: data ? JSON.parse(data) : null }));
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body));
  });
}

test("el servidor responde el protocolo y pide la clave", async (ctx) => {
  const server = new ToolServer("obsidian_links", "1.2.3", "instrucciones", linkTools(source));
  ctx.after(() => server.stop());
  const { url, headers } = await server.start();
  assert.equal((await server.start()).url, url, "arranca una sola vez");
  assert.equal(new URL(url).hostname, "127.0.0.1");
  const auth = { [headers[0].name]: headers[0].value };
  const call = (method, params) =>
    request(url, { headers: auth, body: { jsonrpc: "2.0", id: 7, method, params } }).then((r) => r.json);

  const body = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  assert.equal((await request(url, { body })).status, 403);
  assert.equal((await request(url, { headers: { Authorization: "Bearer x" }, body })).status, 403);
  assert.equal((await request(url, { headers: { ...auth, Origin: "https://ejemplo.com" }, body })).status, 403);
  assert.equal((await request(url, { method: "GET", headers: auth })).status, 405);
  assert.equal((await request(url.replace("/mcp", "/otra"), { headers: auth, body })).status, 404);
  assert.equal((await request(url, { headers: auth, body: "{" })).status, 400);
  assert.equal((await request(url, { headers: auth, body: " ".repeat(300 * 1024) })).status, 400);
  assert.equal(
    (await request(url, { headers: auth, body: { jsonrpc: "2.0", method: "notifications/initialized" } })).status,
    202,
  );

  const init = await call("initialize", { protocolVersion: "2025-11-25" });
  assert.equal(init.id, 7);
  assert.deepEqual(init.result.serverInfo, { name: "obsidian_links", version: "1.2.3" });
  assert.equal(init.result.protocolVersion, "2025-11-25");
  const { result: listed } = await call("tools/list");
  assert.equal(listed.tools.length, 5);
  assert.ok(listed.tools.every((tool) => tool.annotations.readOnlyHint && !("run" in tool)));
  const ok = await call("tools/call", { name: "note_links", arguments: { note: "Plan" } });
  assert.match(ok.result.content[0].text, /^Huerta\/Plan\.md/);
  const missing = await call("tools/call", { name: "note_links", arguments: { note: "Nada" } });
  assert.equal(missing.result.isError, true);
  assert.equal((await call("tools/call", { name: "borrar" })).error.code, -32602);
  assert.equal((await call("server/discover")).error.code, -32601);

  server.stop();
  await assert.rejects(request(url, { headers: auth, body }));
  const again = await server.start();
  assert.notEqual(again.headers[0].value, headers[0].value, "la clave cambia");
});

test("desactivadas en los ajustes, las herramientas no contestan", async (ctx) => {
  let enabled = true;
  const server = new ToolServer("obsidian_links", "1", "", linkTools(source), () => enabled);
  ctx.after(() => server.stop());
  const { url, headers } = await server.start();
  const call = async () =>
    (
      await request(url, {
        headers: { Authorization: headers[0].value },
        body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "orphan_notes" } },
      })
    ).json.result;
  assert.match((await call()).content[0].text, /Suelta/);
  enabled = false;
  const off = await call();
  assert.equal(off.isError, true);
  assert.doesNotMatch(off.content[0].text, /Suelta/);
});

test("el chat muestra las consultas de enlaces con un nombre claro", () => {
  const title = (code) => {
    const items = [];
    applySessionUpdate(items, { sessionUpdate: "tool_call", toolCallId: "1", title: "execute", kind: "other" });
    applySessionUpdate(items, { sessionUpdate: "tool_call_update", toolCallId: "1", title: "execute", rawInput: { code } });
    return items[0].toolCalls[0].title;
  };
  assert.equal(title('return await tools.obsidian_links.note_links({ note: "Plan" })'), "Enlaces entre notas");
  assert.equal(title("await tools.obsidian_links.orphan_notes({}); await tools.otro.borrar()"), "execute");
  assert.equal(title("return 1"), "execute");
});
