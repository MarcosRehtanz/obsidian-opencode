import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import esbuild from "esbuild";

const require = createRequire(import.meta.url);

// Los textos esperados de este archivo están en español; `lang` elige otro idioma.
function loadTsModule(entryPoint, lang = "es") {
  const result = esbuild.buildSync({
    stdin: {
      contents: `import "./tests/lang-${lang}"; export * from "./${entryPoint}";`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
  });
  const mod = { exports: {} };
  const fn = new Function("exports", "require", "module", result.outputFiles[0].text);
  fn(mod.exports, require, mod);
  return mod.exports;
}

const { parseJsonRpcBuffer } = loadTsModule("src/acp-framing.ts");
const {
  buildPromptParts,
  formatAttachmentLabel,
} = loadTsModule("src/context.ts");
const {
  applySessionUpdate,
  extractAvailableCommands,
  extractUsageInfo,
  formatTokenUsage,
} = loadTsModule("src/chat-state.ts");
const { detectAutocompleteTrigger } = loadTsModule("src/autocomplete.ts");
const { parseApiModelsForVision, pickVisionModel } = loadTsModule(
  "src/vision-models.ts",
);
const { PromptQueue } = loadTsModule("src/queue.ts");
const {
  buildApiPath,
  countApiItems,
  parseAgentModel,
  decideAgentModel,
} = loadTsModule("src/opencode-api.ts");
const { FALLBACK_VISION_MODELS } = loadTsModule("src/vision-models.ts");

test("parseJsonRpcBuffer handles split lines and invalid JSON gracefully", () => {
  const errors = [];
  const first = parseJsonRpcBuffer(
    "",
    '{"jsonrpc":"2.0","id":1}\nnot-json\n{"jsonrpc":"2.0",',
    (line) => errors.push(line),
  );
  assert.equal(first.messages.length, 1);
  assert.equal(first.messages[0].id, 1);
  assert.deepEqual(errors, ["not-json"]);
  assert.equal(first.remainder, '{"jsonrpc":"2.0",');

  const second = parseJsonRpcBuffer(first.remainder, '"id":2}\n');
  assert.equal(second.messages.length, 1);
  assert.equal(second.messages[0].id, 2);
  assert.equal(second.remainder, "");
});

test("buildPromptParts formats attachments and user text", () => {
  const parts = buildPromptParts(
    "Resume esta nota",
    [
      {
        id: "1",
        kind: "note",
        filePath: "01 Lenguajes/Python.md",
        content: "# Python\nNotas",
      },
      {
        id: "2",
        kind: "selection",
        filePath: "01 Lenguajes/Python.md",
        content: "print('hola')",
        startLine: 10,
        endLine: 12,
      },
    ],
    true,
  );
  assert.equal(parts.length, 1);
  assert.match(parts[0].text, /\[Nota activa: `01 Lenguajes\/Python\.md`\]/);
  assert.match(parts[0].text, /# Python/);
  assert.match(parts[0].text, /\[Selección de `01 Lenguajes\/Python\.md` \(líneas 10-12\)\]/);
  assert.match(parts[0].text, /Resume esta nota$/);

  const pathOnly = buildPromptParts(
    "Analiza",
    [{ id: "1", kind: "note", filePath: "A.md", content: "Secreto" }],
    false,
  );
  assert.doesNotMatch(pathOnly[0].text, /Secreto/);
  assert.match(pathOnly[0].text, /\[Nota activa en Obsidian: `A\.md`\]/);
});

test("la lista de agentes espera a los del vault, pero solo la primera vez", async () => {
  globalThis.window = { setTimeout: (fn) => setTimeout(fn, 0) };
  const { OpenCodeAcpClient } = loadTsModule("src/acp-client.ts");
  const client = new OpenCodeAcpClient("/vault", "opencode", {});
  const json = (...ids) => JSON.stringify({ data: ids.map((id) => ({ id })) });
  let calls = 0;
  const answer = (...answers) => {
    calls = 0;
    client.runApiOnce = async () => answers[Math.min(calls++, answers.length - 1)];
  };
  // Mientras carga el vault, OpenCode responde varias veces solo los propios.
  answer(json(), json("build"), json("build"), json("build"), json("build", "mio"));
  assert.deepEqual((await client.listAgents(["mio"])).map((a) => a.id), ["build", "mio"]);
  // Un archivo desactivado no aparece nunca: no se vuelve a esperar.
  answer(json("build", "mio"));
  assert.equal((await client.listAgents(["mio", "desactivado"])).length, 2);
  assert.equal(calls, 2);
  client.stop();
  assert.equal((await client.listAgents(["desactivado"])).length, 2);
  assert.equal(calls, 2 + 8);
});

test("applySessionUpdate merges thoughts, tool calls, and assistant chunks", () => {
  const items = [];
  applySessionUpdate(items, {
    sessionUpdate: "user_message_chunk",
    messageId: "u1",
    content: { type: "text", text: "Hola" },
  });
  applySessionUpdate(items, {
    sessionUpdate: "tool_call",
    toolCallId: "tc1",
    name: "read",
    title: "read",
    kind: "read",
    status: "pending",
  });
  applySessionUpdate(items, {
    sessionUpdate: "tool_call_update",
    toolCallId: "tc1",
    status: "completed",
    locations: [{ path: "AGENTS.md" }],
    content: [{ type: "text", text: "ok" }],
  });
  applySessionUpdate(items, {
    sessionUpdate: "agent_thought_chunk",
    messageId: "m1:reasoning:0",
    content: { type: "text", text: "Pensando..." },
  });
  applySessionUpdate(items, {
    sessionUpdate: "agent_message_chunk",
    messageId: "m1",
    content: { type: "text", text: "Respuesta " },
  });
  applySessionUpdate(items, {
    sessionUpdate: "agent_message_chunk",
    messageId: "m1",
    content: { type: "text", text: "final." },
  });

  assert.equal(items.length, 2);
  assert.equal(items[0].role, "user");
  assert.equal(items[0].text, "Hola");
  assert.equal(items[1].role, "assistant");
  assert.equal(items[1].id, "m1");
  assert.equal(items[1].thought, "Pensando...");
  assert.equal(items[1].text, "Respuesta final.");
  assert.equal(items[1].toolCalls.length, 1);
  assert.equal(items[1].toolCalls[0].status, "completed");
  assert.deepEqual(items[1].toolCalls[0].locations, ["AGENTS.md"]);
  assert.equal(items[1].toolCalls[0].outputPreview, "ok");
});

test("extractUsageInfo and formatTokenUsage format token counts compactly", () => {
  const usage = extractUsageInfo({
    sessionUpdate: "usage_update",
    used: 27213,
    size: 1048576,
  });
  assert.deepEqual(usage, {
    used: 27213,
    size: 1048576,
    costAmount: undefined,
    costCurrency: undefined,
  });
  assert.equal(formatTokenUsage(usage), "27k / 1.0M");
  assert.equal(extractUsageInfo({ sessionUpdate: "agent_message_chunk" }), null);
});

test("extractAvailableCommands parses command list", () => {
  const cmds = extractAvailableCommands({
    sessionUpdate: "available_commands_update",
    availableCommands: [{ name: "review", description: "review changes" }],
  });
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].name, "review");
});

test("detectAutocompleteTrigger detects slash commands and @note mentions", () => {
  assert.deepEqual(detectAutocompleteTrigger("/rev", 4), {
    mode: "command",
    query: "rev",
    startOffset: 0,
    endOffset: 4,
  });
  assert.equal(detectAutocompleteTrigger("/review cambios", 15), null);
  assert.deepEqual(detectAutocompleteTrigger("Revisa @Pyth", 12), {
    mode: "note",
    query: "pyth",
    startOffset: 7,
    endOffset: 12,
  });
  assert.equal(detectAutocompleteTrigger("correo@dominio.com", 18), null);
});

test("formatAttachmentLabel handles selections with or without line numbers", () => {
  assert.equal(
    formatAttachmentLabel(
      {
        id: "1",
        kind: "selection",
        filePath: "01 Lenguajes/Python.md",
        content: "x",
        startLine: 5,
        endLine: 8,
      },
      true,
    ),
    "Python.md (L5-8)",
  );
  assert.equal(
    formatAttachmentLabel(
      {
        id: "2",
        kind: "selection",
        filePath: "01 Lenguajes/Python.md",
        content: "x",
      },
      false,
    ),
    "01 Lenguajes/Python.md (selección)",
  );
});

test("buildPromptParts emits image blocks before text", () => {
  const parts = buildPromptParts(
    "¿Qué ves?",
    [
      {
        id: "img-1",
        kind: "image",
        filePath: "captura.png",
        mimeType: "image/png",
        base64Data: "AAAA",
        dataUrl: "data:image/png;base64,AAAA",
      },
    ],
    true,
  );
  assert.deepEqual(parts, [
    { type: "image", data: "AAAA", mimeType: "image/png" },
    { type: "text", text: "¿Qué ves?" },
  ]);

  const onlyImg = buildPromptParts(
    "",
    [
      {
        id: "img-2",
        kind: "image",
        filePath: "captura.png",
        mimeType: "image/png",
        base64Data: "BBBB",
        dataUrl: "data:image/png;base64,BBBB",
      },
    ],
    true,
  );
  assert.equal(onlyImg[0].type, "image");
  assert.equal(onlyImg[1].type, "text");
});

test("parseApiModelsForVision and pickVisionModel choose free/cheapest vision model", () => {
  const sample = JSON.stringify({
    data: [
      {
        id: "text-free",
        providerID: "opencode",
        name: "Text Free",
        enabled: true,
        capabilities: { input: ["text"] },
        cost: [{ input: 0, output: 0 }],
      },
      {
        id: "paid-vision",
        providerID: "opencode-go",
        name: "Paid Vision",
        enabled: true,
        capabilities: { input: ["text", "image"] },
        cost: [{ input: 1, output: 2 }],
      },
      {
        id: "free-vision",
        providerID: "opencode",
        name: "Free Vision",
        enabled: true,
        capabilities: { input: ["text", "image"] },
        cost: [{ input: 0, output: 0 }],
      },
    ],
  });

  const candidates = parseApiModelsForVision(sample);
  assert.deepEqual(
    candidates.map((c) => c.id),
    ["opencode/free-vision", "opencode-go/paid-vision"],
  );

  // Switches away from text-only model
  const switched = pickVisionModel(
    "opencode/text-free",
    ["opencode/text-free", "opencode/free-vision", "opencode-go/paid-vision"],
    candidates,
  );
  assert.deepEqual(switched, {
    modelId: "opencode/free-vision",
    modelName: "Free Vision",
    switched: true,
  });

  // Keeps current model if it already supports vision
  const kept = pickVisionModel(
    "opencode-go/paid-vision",
    ["opencode/text-free", "opencode/free-vision", "opencode-go/paid-vision"],
    candidates,
  );
  assert.deepEqual(kept, {
    modelId: "opencode-go/paid-vision",
    modelName: "Paid Vision",
    switched: false,
  });
});

test("PromptQueue maintains FIFO order per session and supports removal/clear", () => {
  const q = new PromptQueue();
  const a = q.enqueue("s1", "primero", []);
  const b = q.enqueue("s1", "segundo", []);
  q.enqueue("s2", "otra sesion", []);
  assert.equal(q.length, 3);

  q.remove(a.id);
  assert.equal(q.length, 2);
  assert.equal(q.shiftForSession("s1")?.id, b.id);
  assert.equal(q.shiftForSession("s1"), null);

  q.clear();
  assert.equal(q.length, 0);
});

test("buildApiPath agrega location[directory] codificado", () => {
  assert.equal(
    buildApiPath("/api/model", "/home/u/Obsidian/Ingeniería"),
    "/api/model?location%5Bdirectory%5D=%2Fhome%2Fu%2FObsidian%2FIngenier%C3%ADa",
  );
  assert.match(buildApiPath("/api/x?a=1", "/v"), /^\/api\/x\?a=1&location%5Bdirectory%5D=%2Fv$/);
});

test("countApiItems cuenta data y tolera respuestas raras", () => {
  assert.equal(countApiItems('{"data":[1,2,3]}'), 3);
  assert.equal(countApiItems('{"location":{"directory":"/home/u"},"data":[]}'), 0);
  assert.equal(countApiItems('{"data":{}}'), 0);
  assert.equal(countApiItems("no-json"), 0);
});

test("parseAgentModel lee proveedor/modelo o null", () => {
  assert.equal(
    parseAgentModel('{"data":{"id":"colmena","model":{"id":"seaglass-alpha-free","providerID":"opencode"}}}'),
    "opencode/seaglass-alpha-free",
  );
  assert.equal(parseAgentModel('{"data":{"id":"build"}}'), null);
  assert.equal(parseAgentModel('{"data":{"id":"build","model":null}}'), null);
  assert.equal(parseAgentModel("basura"), null);
});

test("decideAgentModel fija el modelo del agente y restaura el del usuario", () => {
  const available = ["opencode/big-pickle", "opencode/seaglass-alpha-free", "opencode/otro"];

  // build -> colmena: aplica el del agente y recuerda el del usuario
  const toColmena = decideAgentModel({
    agentModel: "opencode/seaglass-alpha-free",
    currentModel: "opencode/big-pickle",
    savedModel: null,
    availableModels: available,
  });
  assert.deepEqual(toColmena, {
    target: "opencode/seaglass-alpha-free",
    savedModel: "opencode/big-pickle",
    unavailable: false,
  });

  // colmena -> otro agente con modelo: conserva el modelo del usuario original
  const toOther = decideAgentModel({
    agentModel: "opencode/otro",
    currentModel: "opencode/seaglass-alpha-free",
    savedModel: "opencode/big-pickle",
    availableModels: available,
  });
  assert.equal(toOther.target, "opencode/otro");
  assert.equal(toOther.savedModel, "opencode/big-pickle");

  // colmena -> build: restaura
  assert.deepEqual(
    decideAgentModel({
      agentModel: null,
      currentModel: "opencode/seaglass-alpha-free",
      savedModel: "opencode/big-pickle",
      availableModels: available,
    }),
    { target: "opencode/big-pickle", savedModel: null, unavailable: false },
  );

  // agente sin modelo y nada guardado: no toca nada
  assert.deepEqual(
    decideAgentModel({
      agentModel: null,
      currentModel: "opencode/otro",
      savedModel: null,
      availableModels: available,
    }),
    { target: null, savedModel: null, unavailable: false },
  );

  // modelo del agente que el servidor no ofrece: avisa y no cambia
  const missing = decideAgentModel({
    agentModel: "opencode/no-existe",
    currentModel: "opencode/big-pickle",
    savedModel: null,
    availableModels: available,
  });
  assert.equal(missing.target, null);
  assert.equal(missing.unavailable, true);
});

test("la lista de respaldo de visión no tiene modelos retirados", () => {
  const ids = FALLBACK_VISION_MODELS.map((m) => m.id);
  assert.ok(!ids.includes("opencode-go/hungerg-free"));
  assert.ok(!ids.includes("opencode-go/hy4-flash-free"));
  assert.equal(new Set(ids).size, ids.length);
});

// ---------------------------------------------------------------------------
// Agentes (agents-model.ts)
// ---------------------------------------------------------------------------
import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";

const agents = loadTsModule("src/agents-model.ts");
const fixture = (name) => readFileSync(`tests/fixtures/${name}.md`, "utf8");

test("parseAgentFile lee un agente sin permisos (colmena)", () => {
  const p = agents.parseAgentFile("colmena", fixture("colmena"), parseYaml);
  assert.equal(p.form.mode, "primary");
  assert.equal(p.form.model, "opencode/seaglass-alpha-free");
  assert.match(p.form.description, /^Orquestador de colmena/);
  assert.match(p.form.instructions, /^Sos el \*\*orquestador\*\*/);
  assert.equal(p.permissionsEditable, true);
  assert.equal(p.permissionRuleCount, 0);
});

test("las reglas propias no son editables y se conservan intactas", () => {
  for (const name of ["colmena-revisor", "colmena-worker"]) {
    const original = fixture(name);
    const p = agents.parseAgentFile(name, original, parseYaml);
    assert.equal(p.permissionsEditable, false, name);
    assert.ok(p.permissionRuleCount > 0, name);

    // Guardar sin cambios devuelve el mismo archivo
    assert.equal(agents.serializeAgentFile(original, p.form, false), original, name);

    // Cambiar la descripción solo toca esa línea: comentarios y reglas quedan
    const edited = agents.serializeAgentFile(
      original,
      { ...p.form, description: "Nueva: con \"comillas\" y dos puntos" },
      false,
    );
    const before = original.split("\n");
    const after = edited.split("\n");
    assert.equal(after.length, before.length, name);
    const diff = after.filter((l, i) => l !== before[i]);
    assert.deepEqual(diff, ['description: "Nueva: con \\"comillas\\" y dos puntos"'], name);
    assert.equal(
      agents.parseAgentFile(name, edited, parseYaml).form.description,
      'Nueva: con "comillas" y dos puntos',
    );
  }
});

test("serializeAgentFile escribe permisos V2 simples y los vuelve a leer", () => {
  const original = fixture("colmena");
  const p = agents.parseAgentFile("colmena", original, parseYaml);
  const form = {
    ...p.form,
    permissions: { edit: "deny", shell: "ask", webfetch: "" },
  };
  const text = agents.serializeAgentFile(original, form, true);
  const fm = parseYaml(agents.splitFrontmatter(text).fmLines.join("\n"));
  assert.deepEqual(fm.permissions, [
    { action: "edit", resource: "*", effect: "deny" },
    { action: "shell", resource: "*", effect: "ask" },
  ]);
  const again = agents.parseAgentFile("colmena", text, parseYaml);
  assert.equal(again.permissionsEditable, true);
  assert.deepEqual(again.form.permissions, form.permissions);
  assert.equal(again.form.instructions, p.form.instructions);

  // Todo "por defecto" quita el bloque y vuelve al archivo original
  const cleared = agents.serializeAgentFile(
    text,
    { ...form, permissions: agents.emptyPermissions() },
    true,
  );
  assert.equal(cleared, original);
});

test("serializeAgentFile quita model y mode cuando no aplican y crea archivos nuevos", () => {
  const text = agents.serializeAgentFile(
    null,
    {
      name: "nuevo",
      description: "Hace cosas",
      instructions: "Hola\n\n",
      model: "",
      mode: "all",
      permissions: agents.emptyPermissions(),
    },
    true,
  );
  assert.equal(text, '---\ndescription: "Hace cosas"\n---\nHola\n');

  const withModel = agents.serializeAgentFile(
    text,
    { ...agents.parseAgentFile("nuevo", text, parseYaml).form, model: "opencode/x", mode: "subagent" },
    true,
  );
  assert.equal(withModel, '---\ndescription: "Hace cosas"\nmode: subagent\nmodel: opencode/x\n---\nHola\n');
});

test("el formato anterior permission: no se toca", () => {
  const text = '---\ndescription: "x"\npermission:\n  edit: deny\n---\nHola\n';
  const p = agents.parseAgentFile("x", text, parseYaml);
  assert.equal(p.permissionsEditable, false);
  assert.equal(p.permissionRuleCount, 1);
  assert.equal(agents.serializeAgentFile(text, p.form, false), text);
});

test("validateAgentName, copyName y uniqueName", () => {
  const taken = ["build", "colmena", "build-copia"];
  assert.equal(agents.validateAgentName("mi-agente", taken, null), null);
  assert.match(agents.validateAgentName("Mi Agente", taken, null), /minúsculas/);
  assert.match(agents.validateAgentName("colmena", taken, null), /Ya hay/);
  assert.equal(agents.validateAgentName("colmena", taken, "colmena"), null);
  assert.match(agents.validateAgentName("", taken, null), /nombre/);
  assert.equal(agents.copyName("build", taken), "build-copia-2");
  assert.equal(agents.copyName("plan", taken), "plan-copia");
  assert.equal(agents.uniqueName("agente-nuevo", taken), "agente-nuevo");
});

test("parseApiAgents y parseApiModels", () => {
  const ag = agents.parseApiAgents(
    JSON.stringify({
      data: [
        { id: "build", name: "Build", description: "Por defecto", mode: "primary", hidden: false },
        { id: "title", mode: "primary", hidden: true },
        { id: "colmena", mode: "primary", model: { id: "seaglass-alpha-free", providerID: "opencode" }, system: "Sos…" },
        { name: "sin id" },
      ],
    }),
  );
  assert.deepEqual(ag.map((a) => [a.id, a.hidden, a.model]), [
    ["build", false, ""],
    ["title", true, ""],
    ["colmena", false, "opencode/seaglass-alpha-free"],
  ]);
  assert.equal(agents.parseApiAgents("basura").length, 0);

  const models = agents.parseApiModels(
    JSON.stringify({
      data: [
        { id: "pago", providerID: "opencode-go", cost: [{ input: 1, output: 2 }] },
        { id: "gratis", providerID: "opencode", cost: [{ input: 0, output: 0 }] },
        { id: "apagado", providerID: "opencode", enabled: false },
      ],
    }),
  );
  assert.deepEqual(models.map((m) => [m.id, m.free]), [
    ["opencode/gratis", true],
    ["opencode-go/pago", false],
  ]);
});

// ---------------------------------------------------------------------------
// Contextos (contexts-model.ts)
// ---------------------------------------------------------------------------
const ctx = loadTsModule("src/contexts-model.ts");

test("isContextFrontmatter reconoce opencode: contexto", () => {
  assert.equal(ctx.isContextFrontmatter({ opencode: "contexto" }), true);
  assert.equal(ctx.isContextFrontmatter({ opencode: " Contexto " }), true);
  assert.equal(ctx.isContextFrontmatter({ opencode: "otro" }), false);
  assert.equal(ctx.isContextFrontmatter({ tags: ["contexto"] }), false);
  assert.equal(ctx.isContextFrontmatter(null), false);
});

test("parseContextBody lee instrucción y enlaces de sus secciones", () => {
  const body = [
    "# Título",
    "Texto libre del usuario con [[Otra nota]] que no cuenta.",
    "",
    "## Instruccion",
    "Seguí estas notas.",
    "Dos líneas.",
    "",
    "## Notas incluidas",
    "- [[Proyectos/Adhan Companion — App de Escritorio|Adhan]]",
    "- [[11 Hardware/Placas/ESP32#Pines]]",
    "- [[Proyectos/Adhan Companion — App de Escritorio]]",
    "",
    "## Otra sección",
    "- [[No incluida]]",
  ].join("\n");
  assert.deepEqual(ctx.parseContextBody(body), {
    instruction: "Seguí estas notas.\nDos líneas.",
    links: ["Proyectos/Adhan Companion — App de Escritorio", "11 Hardware/Placas/ESP32"],
  });
  assert.deepEqual(ctx.parseContextBody("Sin secciones"), { instruction: "", links: [] });
});

test("updateContextBody cambia solo sus secciones", () => {
  const body = "Intro propia.\n\n## Instrucción\nVieja\n\n## Notas incluidas\n- [[A]]\n\n## Mis apuntes\nNo tocar.\n";
  const out = ctx.updateContextBody(body, "Nueva", ["A", "B/C"]);
  assert.equal(
    out,
    "Intro propia.\n\n## Instrucción\nNueva\n\n## Notas incluidas\n- [[A]]\n- [[B/C]]\n\n## Mis apuntes\nNo tocar.\n",
  );
  assert.deepEqual(ctx.parseContextBody(out), { instruction: "Nueva", links: ["A", "B/C"] });
  // Cuerpo sin secciones: se agregan al final
  assert.equal(
    ctx.updateContextBody("Hola\n", "X", []),
    "Hola\n\n## Instrucción\nX\n\n## Notas incluidas\nNinguna todavía.\n",
  );
});

test("newContextNote arma el encabezado con propiedades extra", () => {
  const text = ctx.newContextNote("", "tags: [tools, opencode]\nfecha: {{fecha}}\nopencode: otro\n", "2026-12-11");
  assert.equal(
    text,
    "---\nopencode: contexto\ntags: [tools, opencode]\nfecha: 2026-12-11\n---\n## Instrucción\n\n## Notas incluidas\nNinguna todavía.\n",
  );
  const { frontmatter, body } = ctx.splitNote(text);
  assert.match(frontmatter, /^---\nopencode: contexto\n/);
  assert.match(body, /^## Instrucción/);
});

test("contextEntryKey cumple el formato de la API y es estable", () => {
  const re = /^[a-z0-9][a-z0-9._-]*$/;
  const a = ctx.contextEntryKey("10 Herramientas/Agentes IA/Contextos/Colmena y agentes.md");
  const b = ctx.contextEntryKey("Proyectos/Adhan Companion/Contexto para OpenCode.md");
  const c = ctx.contextEntryKey("Otra carpeta/Colmena y agentes.md");
  for (const k of [a, b, c, ctx.contextEntryKey("Ñandú ¿Qué?.md"), ctx.contextEntryKey("!!!.md")]) {
    assert.match(k, re, k);
    assert.ok(k.startsWith(ctx.ENTRY_PREFIX));
  }
  assert.match(a, /^obsidian-ctx-colmena-y-agentes-/);
  assert.match(ctx.contextEntryKey("Ñandú ¿Qué?.md"), /^obsidian-ctx-nandu-que-/);
  assert.notEqual(a, c); // mismo nombre, otra carpeta
  assert.equal(a, ctx.contextEntryKey("10 Herramientas/Agentes IA/Contextos/Colmena y agentes.md"));
});

test("buildContextEntry, diffEntries y tamaños", () => {
  const text = ctx.buildContextEntry("Hardware", "Usá estas notas.", [
    { path: "11 Hardware/Placas/ESP32.md", content: "# ESP32\nPines…\n" },
  ]);
  assert.equal(
    text,
    "# Contexto «Hardware» (desde Obsidian)\n\nUsá estas notas.\n\n## Nota: 11 Hardware/Placas/ESP32.md\n\n# ESP32\nPines…\n",
  );
  assert.deepEqual(
    ctx.diffEntries(["obsidian-ctx-a-1", "obsidian-ctx-b-2", "ajena"], ["obsidian-ctx-b-2", "obsidian-ctx-c-3"]),
    { remove: ["obsidian-ctx-a-1"], put: ["obsidian-ctx-b-2", "obsidian-ctx-c-3"] },
  );
  assert.equal(ctx.utf8Bytes("ñ"), 2);
  assert.equal(ctx.estimateTokens(119_500), 29_875);
});

test("renameInAssignments sigue a la nota al moverla o borrarla", () => {
  const start = { build: ["C/a.md", "C/b.md"], colmena: ["C/a.md"] };
  const moved = ctx.renameInAssignments(start, "C/a.md", "D/a.md");
  assert.equal(moved.changed, true);
  assert.deepEqual(moved.assignments, { build: ["D/a.md", "C/b.md"], colmena: ["D/a.md"] });
  const removed = ctx.renameInAssignments(moved.assignments, "D/a.md", null);
  assert.deepEqual(removed.assignments, { build: ["C/b.md"], colmena: [] });
  assert.equal(ctx.renameInAssignments(start, "otra.md", "x.md").changed, false);
});

test("buildContextEntryParts respeta el límite por entrada", () => {
  const small = ctx.buildContextEntryParts("Hardware", "Usá estas notas.", [
    { path: "11 Hardware/Placas/ESP32.md", content: "# ESP32\nPines…\n" },
  ]);
  assert.deepEqual(small, [
    ctx.buildContextEntry("Hardware", "Usá estas notas.", [
      { path: "11 Hardware/Placas/ESP32.md", content: "# ESP32\nPines…\n" },
    ]),
  ]);

  // Tres notas de ~40 bytes con presupuesto 100: corta entre notas
  const notes = ["a", "b", "c"].map((n) => ({ path: `${n}.md`, content: n.repeat(30) }));
  const parts = ctx.buildContextEntryParts("X", "", notes, 100);
  assert.ok(parts.length >= 2);
  assert.match(parts[1], /^# Contexto «X» \(continuación 2\/\d\)/);
  for (const n of notes) {
    const holder = parts.filter((p) => p.includes(n.content));
    assert.equal(holder.length, 1, `la nota ${n.path} queda entera en una parte`);
  }

  // Una nota sola más grande que el presupuesto se corta, sin perder texto
  const big = "línea ñ\n".repeat(400);
  const cut = ctx.buildContextEntryParts("Y", "", [{ path: "big.md", content: big }], 500);
  assert.ok(cut.length > 1);
  for (const p of cut) assert.ok(ctx.entryBytes(p) <= 500 + 100, "cada parte cerca del presupuesto");
  assert.equal(ctx.entryBytes("a\nb\"c"), 7);
  const joined = cut.map((p, i) => (i === 0 ? p : p.replace(/^# Contexto «Y» \(continuación \d+\/\d+\)\n\n/, ""))).join("");
  assert.equal((joined.match(/línea ñ/g) ?? []).length, 400);

  assert.equal(ctx.partKey("obsidian-ctx-a-1", 0), "obsidian-ctx-a-1");
  assert.equal(ctx.partKey("obsidian-ctx-a-1", 2), "obsidian-ctx-a-1.3");
  assert.equal(ctx.baseEntryKey("obsidian-ctx-a-1.3"), "obsidian-ctx-a-1");
  assert.match(ctx.partKey("obsidian-ctx-a-1", 2), /^[a-z0-9][a-z0-9._-]*$/);
});

// ---------------------------------------------------------------------------
// Pila de contexto (context-stack.ts)
// ---------------------------------------------------------------------------
const stackMod = loadTsModule("src/context-stack.ts");

test("buildContextStack ordena las capas y calcula la ventana", () => {
  const base = {
    agentName: "colmena",
    rulesBytes: 3072,
    rulesPath: "AGENTS.md",
    agentBytes: 2560,
    agentFromFile: true,
    contexts: [{ name: "Colmena y agentes", path: "C/Colmena y agentes.md", bytes: 35_700, notes: 3, heavy: false }],
    isSubagent: false,
    model: "opencode/seaglass-alpha-free",
    modelFromChat: false,
    contextWindow: 1_048_576,
  };
  const s = stackMod.buildContextStack(base);
  assert.deepEqual(s.layers.map((l) => l.kind), ["rules", "agent", "context", "skills", "message"]);
  assert.equal(s.totalBytes, 3072 + 2560 + 35_700);
  assert.equal(s.totalTokens, Math.ceil(41_332 / 4));
  assert.equal(s.title, "Aprox. 10.333 tokens");
  assert.match(s.detail, /^Menos del 1 % de los 1\.048\.576 que admite opencode\/seaglass-alpha-free\./);
  assert.equal(s.layers[2].path, "C/Colmena y agentes.md");

  // Agente de OpenCode sin instrucciones visibles, con el modelo del chat
  const b = stackMod.buildContextStack({ ...base, agentBytes: null, agentFromFile: false, contexts: [], modelFromChat: true, contextWindow: 0 });
  assert.equal(b.layers[1].detail, "Dentro de OpenCode");
  assert.match(b.detail, /No se sabe la ventana/);
  assert.match(b.detail, /Usa el modelo elegido en el chat/);

  // Subagente: los contextos no se suman
  const sub = stackMod.buildContextStack({ ...base, isSubagent: true });
  assert.equal(sub.totalBytes, 3072 + 2560);
  assert.match(sub.layers[2].detail, /no los recibe/);

  // Sin AGENTS.md
  const noRules = stackMod.buildContextStack({ ...base, rulesBytes: null });
  assert.equal(noRules.layers[0].detail, "No hay AGENTS.md");
});

test("windowShare redondea y marca los extremos", () => {
  assert.equal(stackMod.windowShare(100, 1_000_000), "Menos del 1 %");
  assert.equal(stackMod.windowShare(30_000, 200_000), "El 15 %");
  assert.equal(stackMod.windowShare(300_000, 200_000), "Más de la ventana");
  assert.equal(stackMod.windowShare(10, 0), "");
});

test("parseApiModels lee la ventana de contexto", () => {
  const [m] = agents.parseApiModels(JSON.stringify({ data: [{ id: "x", providerID: "p", limit: { context: 1048576 } }] }));
  assert.equal(m.contextWindow, 1048576);
  const [n] = agents.parseApiModels(JSON.stringify({ data: [{ id: "y", providerID: "p" }] }));
  assert.equal(n.contextWindow, 0);
});

// ---------------------------------------------------------------------------
// Herramientas (tools-model.ts)
// ---------------------------------------------------------------------------
const tools = loadTsModule("src/tools-model.ts");

test("parseMcpServers lee estado y error", () => {
  const servers = tools.parseMcpServers(JSON.stringify({ data: [
    { name: "aws-mcp", status: { status: "failed", error: "No AWS credentials" } },
    { name: "artcraft", title: "ArtCraft", status: { status: "connected" } },
    { name: "raro", status: { status: "nuevo" } },
  ] }));
  assert.deepEqual(servers.map((s) => [s.name, s.status, s.error]), [
    ["artcraft", "connected", ""],
    ["aws-mcp", "failed", "No AWS credentials"],
    ["raro", "unknown", ""],
  ]);
  assert.equal(tools.mcpStatusLabel("disabled"), "Desconectado");
  assert.equal(tools.parseMcpServers("basura").length, 0);
});

test("parseSkills clasifica por origen", () => {
  const home = "/home/u";
  const vault = "/home/u/Obsidian/Ingeniería";
  const skills = tools.parseSkills(JSON.stringify({ data: [
    { id: "opencode", name: "OpenCode", description: "d", path: "skill://opencode/SKILL.md", content: "x" },
    { id: "orquestador-colmena", name: "orquestador-colmena", description: "Colmena", path: `${vault}/.agents/skills/orquestador-colmena/SKILL.md`, content: "" },
    { id: "graphify", name: "graphify", description: "Grafo", path: `${home}/.claude/skills/graphify/SKILL.md`, content: "" },
    { id: "tutoriales", name: "tutoriales", description: "", path: `${home}/herramientas/agente/.opencode/skills/tutoriales/SKILL.md`, content: "" },
  ] }), vault, home);
  assert.deepEqual(skills.map((s) => [s.id, s.source, s.location]), [
    ["graphify", "personal", "~/.claude/skills"],
    ["opencode", "opencode", "Viene con OpenCode"],
    ["orquestador-colmena", "vault", ".agents/skills"],
    ["tutoriales", "personal", "~/herramientas/agente/.opencode/skills"],
  ]);
  assert.deepEqual(tools.filterSkills(skills, "COLMENA").map((s) => s.id), ["orquestador-colmena"]);
  assert.deepEqual(tools.filterSkills(skills, "grafo").map((s) => s.id), ["graphify"]);
  assert.equal(tools.filterSkills(skills, "  ").length, 4);
});

test("parseCommands y parseSavedPermissions", () => {
  const cmds = tools.parseCommands(
    JSON.stringify({ data: [{ name: "init", description: "guided" }, { name: "colmena" }, { name: "tutoriales" }] }),
    new Set(["colmena"]),
    new Set(["tutoriales"]),
  );
  assert.deepEqual(cmds.map((c) => [c.name, c.source]), [
    ["colmena", "vault"],
    ["init", "opencode"],
    ["tutoriales", "personal"],
  ]);
  const perms = tools.parseSavedPermissions(JSON.stringify({ data: [
    { id: "a", projectID: "p", action: "shell", resource: "git status", time: { created: 1, updated: 1 } },
    { id: "b", projectID: "p", action: "edit", resource: "*.md", time: { created: 5, updated: 5 } },
  ] }));
  assert.deepEqual(perms.map((p) => p.id), ["b", "a"]);
  assert.equal(tools.tildePath("/home/u/x", "/home/u"), "~/x");
  assert.equal(tools.tildePath("/home/uu/x", "/home/u"), "/home/uu/x");
});

// ---------------------------------------------------------------------------
// Etiquetas (labels-model.ts)
// ---------------------------------------------------------------------------
const labels = loadTsModule("src/labels-model.ts");

test("resolveLabel y groupByLabel respetan manual, instalador y orden", () => {
  const file = {
    instalador: {
      orden: ["Coordinación", "Tecnología", "OpenCode"],
      agentes: { "jefe-de-gabinete": "Coordinación", ingenieria: "Tecnología", build: "OpenCode", datos: "Tecnología" },
    },
    manual: { orden: [], agentes: { datos: "Mis agentes", build: "" } },
  };
  assert.equal(labels.resolveLabel(file, "ingenieria"), "Tecnología");
  assert.equal(labels.resolveLabel(file, "datos"), "Mis agentes");
  assert.equal(labels.resolveLabel(file, "build"), "");
  assert.equal(labels.resolveLabel(file, "nuevo"), "");

  const groups = labels.groupByLabel(["build", "zeta", "datos", "ingenieria", "jefe-de-gabinete", "nuevo"], (x) => x, file);
  assert.deepEqual(groups.map((g) => [g.label, g.items]), [
    ["Coordinación", ["jefe-de-gabinete"]],
    ["Tecnología", ["ingenieria"]],
    ["Mis agentes", ["datos"]],
    ["Otros", ["build", "zeta", "nuevo"]],
  ]);
  assert.deepEqual(labels.parseLabelsFile("basura"), {});
  assert.deepEqual(labels.groupByLabel(["a"], (x) => x, {}).map((g) => g.label), ["Otros"]);
});

test("setManualLabel y renameInLabels", () => {
  const base = { instalador: { orden: ["A"], agentes: { x: "A" } } };
  const f1 = labels.setManualLabel(base, "x", "Nueva");
  assert.equal(labels.resolveLabel(f1, "x"), "Nueva");
  assert.deepEqual(f1.manual.orden, [], "sin orden manual, no lo fija");
  assert.equal(labels.hasManualLabel(f1, "x"), true);
  const f2 = labels.setManualLabel(f1, "x", null);
  assert.equal(labels.resolveLabel(f2, "x"), "A");
  assert.equal(labels.setManualLabel(base, "x", "A").manual.orden.length, 0);
  const f3 = labels.renameInLabels(f1, "x", "y");
  assert.equal(labels.resolveLabel(f3, "y"), "Nueva");
  assert.equal(labels.resolveLabel(f3, "x"), "A");
  assert.deepEqual(labels.allLabels(f1).sort(), ["A", "Nueva"]);
  assert.equal(base.manual, undefined, "no muta el original");
});

test("gestión de etiquetas: crear, ordenar, renombrar y borrar", () => {
  const base = {
    instalador: { orden: ["A", "B", "C"], agentes: { a1: "A", a2: "A", b1: "B", c1: "C" } },
    manual: { orden: [], agentes: {} },
  };
  // Crear: queda al final, vacía
  const f1 = labels.createLabel(base, "Nueva");
  assert.deepEqual(labels.labelCounts(f1), [
    { label: "A", count: 2 }, { label: "B", count: 1 }, { label: "C", count: 1 }, { label: "Nueva", count: 0 },
  ]);
  // Mover
  const f2 = labels.moveLabel(f1, "C", -2);
  assert.deepEqual(labels.allLabels(f2), ["C", "A", "B", "Nueva"]);
  assert.equal(labels.moveLabel(f2, "C", -1), f2, "no se mueve más allá del borde");
  // Renombrar: los agentes la siguen y conserva la posición
  const f3 = labels.renameLabel(f2, "A", "Equipo");
  assert.deepEqual(labels.allLabels(f3), ["C", "Equipo", "B", "Nueva"]);
  assert.equal(labels.resolveLabel(f3, "a1"), "Equipo");
  assert.equal(labels.resolveLabel(f3, "a2"), "Equipo");
  // Renombrar sobre una existente: se juntan
  const f4 = labels.renameLabel(f3, "B", "Equipo");
  assert.deepEqual(labels.labelCounts(f4).find((x) => x.label === "Equipo"), { label: "Equipo", count: 3 });
  assert.ok(!labels.allLabels(f4).includes("B"));
  // Borrar: sus agentes van a «Otros» y la etiqueta no se sugiere
  const f5 = labels.deleteLabel(f4, "C");
  assert.equal(labels.resolveLabel(f5, "c1"), "");
  assert.ok(!labels.allLabels(f5).includes("C"));
  const g = labels.groupByLabel(["a1", "c1"], (x) => x, f5);
  assert.deepEqual(g.map((x) => x.label), ["Equipo", "Otros"]);
  // Usar una etiqueta borrada la revive
  const f6 = labels.setManualLabel(f5, "c1", "C");
  assert.ok(labels.allLabels(f6).includes("C"));
  // El instalador agrega un grupo nuevo: va después del orden manual
  const f7 = { ...f5, instalador: { ...f5.instalador, orden: [...f5.instalador.orden, "D"], agentes: { ...f5.instalador.agentes, d1: "D" } } };
  assert.equal(labels.allLabels(f7).at(-1), "D");
});

// ---------------------------------------------------------------------------
// Chats (sessions-model.ts)
// ---------------------------------------------------------------------------
const sessions = loadTsModule("src/sessions-model.ts");

test("parseApiSessions filtra por vault, omite subsesiones y ordena", () => {
  const raw = JSON.stringify({ data: [
    { id: "a", title: "Viejo", time: { created: 1, updated: 10 }, tokens: { input: 5, output: 5 }, location: { directory: "/v/Ingeniería" } },
    { id: "b", time: { created: 20, updated: 20 }, tokens: { input: 0, output: 0 }, location: { directory: "/v/Ingeniería/" } },
    { id: "c", title: "Otro vault", time: { created: 30, updated: 30 }, location: { directory: "/v/Recetas" } },
    { id: "d", title: "Subagente", parentID: "a", time: { updated: 40 }, location: { directory: "/v/Ingeniería" } },
    { id: "e", title: "Untitled session", time: { updated: 5 }, tokens: { input: 0, output: 0 }, location: { directory: "/v/Ingeniería" } },
  ] });
  const list = sessions.parseApiSessions(raw, "/v/Ingeniería");
  assert.deepEqual(list.map((s) => s.id), ["b", "a", "e"]);
  assert.deepEqual(list.map((s) => sessions.isEmptySession(s)), [true, false, true]);
  assert.equal(sessions.sessionTitle(list[0]), "Sin título");
  assert.equal(sessions.sessionTitle(list[2]), "Sin título");
  assert.equal(sessions.sessionTitle(list[1]), "Viejo");
  assert.deepEqual(sessions.filterSessions(list, "VIÉJO").map((s) => s.id), ["a"]);
  assert.deepEqual(sessions.parseApiSessions("basura", "/v"), []);
});

test("relativeTime", () => {
  const now = Date.UTC(2026, 11, 12, 12, 0);
  assert.equal(sessions.relativeTime(now - 20_000, now), "recién");
  assert.equal(sessions.relativeTime(now - 5 * 60_000, now), "hace 5 min");
  assert.equal(sessions.relativeTime(now - 3 * 3600_000, now), "hace 3 h");
  assert.equal(sessions.relativeTime(now - 26 * 3600_000, now), "ayer");
  assert.equal(sessions.relativeTime(now - 3 * 86400_000, now), "hace 3 días");
  assert.match(sessions.relativeTime(now - 30 * 86400_000, now), /^\d+\/\d+\/2026$/);
  assert.equal(sessions.relativeTime(0, now), "");
});

test("títulos por defecto de OpenCode y errores conocidos", () => {
  for (const t of ["", "Untitled session", "New session - 2026-12-12T17:08:22.249Z"]) {
    assert.equal(sessions.sessionTitle({ title: t }), "Sin título", t);
    assert.equal(sessions.isEmptySession({ id: "x", title: t, created: 0, updated: 0, tokens: 0, cost: 0 }), true, t);
  }
  assert.equal(sessions.sessionTitle({ title: "New session sobre el ESP32" }), "New session sobre el ESP32");
  assert.match(sessions.friendlyError("Internal error: Free usage limit reached. Connect a provider…"), /Elegí otro modelo/);
  assert.equal(sessions.friendlyError("timeout"), null);
});

const { chatToMarkdown, forkTitle, openCodeMessageId, parseCompaction, parseMessagePage } = loadTsModule("src/chat-actions-model.ts");
const { linkedNotes } = loadTsModule("src/links-model.ts");

test("bifurcar: encuentra el ID de OpenCode de un mensaje del usuario", () => {
  const msg = (id, role = "user") => ({ type: "message", id, role, text: id, thought: "", toolCalls: [] });
  const reopened = [msg("msg_a"), msg("r1", "assistant"), msg("msg_b")];
  assert.equal(openCodeMessageId(reopened, "msg_b", ["msg_a", "msg_b"]), "msg_b");
  // Los enviados en esta sesión del panel no traen ID: se ubican por orden.
  const live = [msg("msg_a"), { type: "system", id: "s", text: "" }, msg("local-user-1"), msg("local-user-2")];
  assert.equal(openCodeMessageId(live, "local-user-2", ["msg_a", "msg_x", "msg_y"]), "msg_y");
  // Si no coinciden las cantidades, no se adivina.
  assert.equal(openCodeMessageId(live, "local-user-2", ["msg_a", "msg_x"]), null);
  assert.equal(openCodeMessageId(live, "no-existe", ["msg_a", "msg_x", "msg_y"]), null);
});

test("bifurcar y resumir: lee las respuestas de la API", () => {
  assert.deepEqual(parseMessagePage('{"data":[{"id":"msg_1"},{"id":"msg_2"}],"cursor":{"next":"c2"}}'), {
    ids: ["msg_1", "msg_2"],
    next: "c2",
  });
  assert.deepEqual(parseMessagePage("roto"), { ids: [], next: null });
  assert.deepEqual(parseCompaction(404, ""), { status: "pending" });
  assert.deepEqual(parseCompaction(200, '{"data":{"status":"completed"}}'), { status: "done" });
  assert.deepEqual(parseCompaction(200, '{"status":"failed","error":{"message":"Compaction was interrupted"}}'), {
    status: "failed",
    error: "Compaction was interrupted",
  });
});

test("bifurcar: cada copia tiene su nombre", () => {
  assert.equal(forkTitle("Plan de riego", []), "Plan de riego (copia 1)");
  assert.equal(forkTitle("Plan de riego (copia 1)", ["Plan de riego", "Plan de riego (copia 1)"]), "Plan de riego (copia 2)");
  assert.equal(forkTitle("Plan de riego (fork #1)", ["Plan de riego (copia 1)"]), "Plan de riego (copia 2)");
  assert.equal(forkTitle("", []), null);
});

test("exportar: la charla como Markdown, sin pensamientos ni avisos", () => {
  const items = [
    { type: "message", id: "1", role: "user", text: "¿Qué dice la nota?", thought: "", toolCalls: [],
      attachments: [{ id: "a", kind: "note", filePath: "Huerta/Riego.md", content: "" }, { id: "b", kind: "selection", filePath: "Huerta/Riego.md", content: "x" }] },
    { type: "system", id: "s", text: "Resumiendo el chat…" },
    { type: "message", id: "2", role: "assistant", text: "Habla del [[Riego]].", thought: "pensando", toolCalls: [] },
    { type: "message", id: "3", role: "assistant", text: "  ", thought: "", toolCalls: [] },
  ];
  assert.equal(
    chatToMarkdown("Plan", items, new Date("2026-12-17T10:00:00Z")),
    "# Plan\n\n> Chat de OpenCode, exportado el 2026-12-17.\n\n## Tú\n\n¿Qué dice la nota?\n\nAdjuntos: [[Huerta/Riego]]\n\n## OpenCode\n\nHabla del [[Riego]].\n",
  );
});

test("adjuntar enlazadas: solo notas que existen, las más enlazadas primero", () => {
  const resolved = { "A.md": { "B.md": 1, "C.md": 3, "foto.png": 2, "A.md": 1 }, "B.md": { "A.md": 1 } };
  assert.deepEqual(linkedNotes(resolved, "A.md", 20), { notes: ["C.md", "B.md"], total: 2 });
  assert.deepEqual(linkedNotes(resolved, "A.md", 1), { notes: ["C.md"], total: 2 });
  assert.deepEqual(linkedNotes(resolved, "Z.md", 20), { notes: [], total: 0 });
});
