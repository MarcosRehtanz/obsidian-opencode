import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import esbuild from "esbuild";

const require = createRequire(import.meta.url);

function load(entryPoint, lang) {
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
  new Function("exports", "require", "module", result.outputFiles[0].text)(mod.exports, require, mod);
  return mod.exports;
}

const { es } = load("src/locales/es.ts", "en");

test("cada traducción conserva los marcadores del inglés", () => {
  const marks = (s) => (s.match(/\{\d+\}/g) ?? []).sort().join();
  for (const [en, text] of Object.entries(es)) {
    assert.ok(text.trim(), `traducción vacía: ${en}`);
    assert.equal(marks(text), marks(en), en);
  }
});

test("no hay traducciones sin usar", () => {
  const src = readdirSync("src")
    .filter((f) => f.endsWith(".ts"))
    .map((f) => readFileSync(`src/${f}`, "utf8"))
    .join("\n");
  const unused = Object.keys(es).filter((k) => !src.includes(JSON.stringify(k)));
  assert.deepEqual(unused, []);
});

test("los argumentos se insertan tal cual, aunque parezcan marcadores", () => {
  const { t } = load("src/i18n.ts", "en");
  assert.equal(t("Couldn't change {0}: {1}", "{1}", "$&"), "Couldn't change {1}: $&");
});

test("un idioma que no es español se muestra en inglés", () => {
  const sessions = load("src/sessions-model.ts", "en");
  const now = Date.UTC(2026, 11, 15);
  assert.equal(sessions.sessionTitle({ title: "" }), "Untitled");
  assert.equal(sessions.relativeTime(now - 5 * 60_000, now), "5 min ago");
  const labels = load("src/labels-model.ts", "en");
  assert.deepEqual(labels.groupByLabel(["a"], (x) => x, {}).map((g) => g.label), ["Other"]);
  const ctx = load("src/contexts-model.ts", "en");
  assert.equal(ctx.formatTokens(10333), "10,333");
});

test("los contextos se leen en los dos idiomas, sea cual sea el de la interfaz", () => {
  for (const lang of ["es", "en"]) {
    const ctx = load("src/contexts-model.ts", lang);
    assert.equal(ctx.isContextFrontmatter({ opencode: "context" }), true);
    assert.equal(ctx.isContextFrontmatter({ opencode: "contexto" }), true);
    assert.equal(ctx.isContextFrontmatter({ opencode: "contextual" }), false);
    assert.deepEqual(ctx.parseContextBody("## Instruction\nX\n\n## Included notes\n- [[A]]\n"), { instruction: "X", links: ["A"] });
    assert.deepEqual(ctx.parseContextBody("## Instrucción\nX\n\n## Notas incluidas\n- [[A]]\n"), { instruction: "X", links: ["A"] });
  }
});

test("guardar conserva los títulos que ya tiene la nota", () => {
  const en = load("src/contexts-model.ts", "en");
  assert.equal(
    en.updateContextBody("## Instrucción\nVieja\n\n## Notas incluidas\n- [[A]]\n", "Nueva", ["B"]),
    "## Instrucción\nNueva\n\n## Notas incluidas\n- [[B]]\n",
  );
  assert.equal(
    en.newContextNote("", "tags: [x]\ndate: {{date}}\nfecha: {{fecha}}", "2026-12-15"),
    "---\nopencode: context\ntags: [x]\ndate: 2026-12-15\nfecha: 2026-12-15\n---\n## Instruction\n\n## Included notes\nNone yet.\n",
  );
});

test("el manifiesto cumple las reglas de la comunidad de Obsidian", () => {
  const m = JSON.parse(readFileSync("manifest.json", "utf8"));
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const versions = JSON.parse(readFileSync("versions.json", "utf8"));
  assert.match(m.id, /^[a-z-]+$/);
  assert.doesNotMatch(m.id, /obsidian|plugin$/);
  assert.doesNotMatch(m.name, /obsidian|plugin/i);
  assert.match(m.version, /^\d+\.\d+\.\d+$/);
  assert.ok(m.description.length <= 250 && m.description.endsWith("."));
  assert.equal(pkg.version, m.version);
  assert.equal(versions[m.version], m.minAppVersion);
});
