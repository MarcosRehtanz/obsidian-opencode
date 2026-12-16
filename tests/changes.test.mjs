import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import esbuild from "esbuild";

const require = createRequire(import.meta.url);
function load(entryPoint) {
  const result = esbuild.buildSync({
    stdin: { contents: `import "./tests/lang-es"; export * from "./${entryPoint}";`, resolveDir: process.cwd() },
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
  });
  const mod = { exports: {} };
  new Function("exports", "require", "module", result.outputFiles[0].text)(mod.exports, require, mod);
  return mod.exports;
}
const m = load("src/changes-model.ts");
const mod = (oldText, newText) => ({ path: "x.md", status: "modified", hunks: m.diffHunks(oldText, newText) });

const CASES = [
  ["a\nb\nc\n", "a\nB\nc\n"],
  ["a\nb", "a\nb\n"],
  ["a\nb\n", "a\nb"],
  ["", "hola\n"],
  ["", "hola"],
  ["hola\n", ""],
  ["hola", ""],
  ["uno\r\ndos\r\n", "uno\r\nDOS\r\n"],
  ["\n\n\n", "\n\n"],
  ["a\n", "a\n\n"],
  ["---\nx: 1\n---\n", "---\nx: 2\n---\n\nTexto\n"],
  [Array.from({ length: 60 }, (_, i) => `l${i}`).join("\n"), Array.from({ length: 60 }, (_, i) => (i % 20 ? `l${i}` : `N${i}`)).join("\n")],
];

test("deshacer y rehacer devuelven exactamente el mismo texto", () => {
  for (const [a, b] of CASES) {
    const h = m.diffHunks(a, b);
    assert.equal(m.applyHunks(a, h), b, JSON.stringify([a, b]));
    assert.equal(m.applyHunks(b, h, true), a, JSON.stringify([b, a]));
  }
});

test("textos al azar: ida y vuelta exactas", () => {
  let seed = 7;
  const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const text = () => Array.from({ length: rnd(14) }, () => ["a", "b", "", "c d", "\r"][rnd(5)]).join("\n") + (rnd(2) ? "\n" : "");
  for (let i = 0; i < 4000; i++) {
    const a = text();
    const b = text();
    const h = m.diffHunks(a, b);
    assert.equal(m.applyHunks(a, h), b, JSON.stringify([a, b]));
    assert.equal(m.applyHunks(b, h, true), a, JSON.stringify([a, b]));
  }
});

test("lee los parches de Git y los revierte igual que nuestros bloques", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "oc-diff-"));
  try {
    for (const [a, b] of CASES) {
      writeFileSync(path.join(dir, "a"), a);
      writeFileSync(path.join(dir, "b"), b);
      let patch = "";
      try {
        execFileSync("git", ["-c", "core.autocrlf=false", "diff", "--no-index", "--no-color", "a", "b"], { cwd: dir });
      } catch (err) {
        patch = err.stdout.toString("utf8");
      }
      const h = m.parsePatch(patch);
      assert.ok(h.length > 0, patch);
      assert.equal(m.applyHunks(b, h, true), a, patch);
      assert.equal(m.applyHunks(a, h), b, patch);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lee el parche tal como lo manda OpenCode", () => {
  const patch = "Index: Notas/Multi.md\n===================================================================\n--- Notas/Multi.md\n+++ Notas/Multi.md\n@@ -2,5 +2,5 @@\n b\n c\n d\n e\n-f\n+F1\n";
  const [c] = m.changesFromMetadata([{ file: "Notas/Multi.md", patch, status: "modified" }]);
  assert.equal(m.revertChanges("A1\nb\nc\nd\ne\nF1\n", [c]), "A1\nb\nc\nd\ne\nf\n");
  assert.deepEqual(m.countLines(c.hunks), { added: 1, removed: 1 });
});

test("notas con saltos de línea de Windows", () => {
  const before = "# Huerta\r\n\r\nEn octubre.\r\nFin\r\n";
  const after = before.replace("octubre", "noviembre");
  const patch = "@@ -1,4 +1,4 @@\n # Huerta\r\n \r\n-En octubre.\r\n+En noviembre.\r\n Fin\r\n";
  const c = m.changesFromMetadata([{ file: "Huerta.md", patch, status: "modified" }]);
  assert.equal(m.revertChanges(after, c), before);
  assert.equal(m.revertChanges(before, c, true), after);
  // Obsidian los convierte al guardar: se deshace igual y quedan como están.
  assert.equal(m.revertChanges(m.toLf(after), c), m.toLf(before));
  assert.equal(m.revertChanges(m.toLf(after) + "Línea mía\n", c), m.toLf(before) + "Línea mía\n");
  // Al revés: el parche sin `\\r` y la nota con saltos de Windows.
  const lf = m.changesFromMetadata([{ file: "Huerta.md", patch: m.toLf(patch), status: "modified" }]);
  assert.equal(m.revertChanges(after, lf), before);
  // Con saltos mezclados no se sabe cuál poner: no se toca.
  assert.equal(m.revertChanges("suelta\n" + after, lf), undefined);
  assert.equal(m.revertChanges(m.toLf(after).replace("noviembre", "enero"), c), undefined);
});

test("deshacer respeta lo que se editó en otra parte de la nota", () => {
  const before = Array.from({ length: 20 }, (_, i) => `línea ${i}`).join("\n") + "\n";
  const after = before.replace("línea 10", "LÍNEA 10");
  const edited = "# Título agregado a mano\n\n" + after.replace("línea 18", "línea 18 editada a mano");
  const undone = m.revertChanges(edited, [mod(before, after)]);
  assert.equal(undone, edited.replace("LÍNEA 10", "línea 10"));
});

test("si se editó la misma parte, no se deshace nada", () => {
  const a = "uno\ndos\ntres\n";
  const b = "uno\nDOS\ntres\n";
  assert.equal(m.revertChanges("uno\nDOS a mano\ntres\n", [mod(a, b)]), undefined);
  assert.equal(m.revertChanges(null, [mod(a, b)]), undefined);
  // Dos lugares iguales y ninguno donde se esperaba: no se adivina.
  const c = mod("x\n", "y\n");
  assert.equal(m.applyHunks("a\ny\nb\ny\n", [{ ...c.hunks[0], lines: c.hunks[0].lines.filter((l) => !l.eof) }], true), null);
});

test("varias ediciones de una nota se deshacen juntas o no se deshace ninguna", () => {
  const v1 = "a\nb\nc\nd\ne\nf\ng\nh\ni\n";
  const v2 = v1.replace("a", "A1");
  const v3 = v2.replace("A1", "A2").replace("i\n", "I\n");
  const changes = [mod(v1, v2), mod(v2, v3)];
  assert.equal(m.revertChanges(v3, changes), v1);
  assert.equal(m.revertChanges(v1, changes, true), v3);
  assert.equal(m.revertChanges(v3.replace("I\n", "otra\n"), changes), undefined);
});

test("notas creadas y eliminadas", () => {
  const added = m.changeFromWrite("n.md", "hola\n", null);
  assert.equal(added.status, "added");
  assert.deepEqual(m.countLines(added.hunks), { added: 1, removed: 0 });
  assert.equal(m.revertChanges("hola\n", [added]), null);
  assert.equal(m.revertChanges(null, [added], true), "hola\n");
  // Si ya escribiste en la nota nueva, no se manda a la papelera.
  assert.equal(m.revertChanges("hola\nmío\n", [added]), undefined);

  for (const text of ["chau\n", "chau", "a\n\nb\n"]) {
    const lines = text.replace(/\n$/, "").split("\n");
    const end = text.endsWith("\n") ? "\n" : "\n\\ No newline at end of file\n";
    const del = `--- a/x\n+++ /dev/null\n@@ -1,${lines.length} +0,0 @@\n${lines.map((l) => "-" + l).join("\n")}${end}`;
    const [c] = m.changesFromMetadata([{ file: "x", patch: del, status: "deleted" }]);
    assert.equal(m.revertChanges(null, [c]), text);
    assert.equal(m.revertChanges("otra cosa", [c]), undefined);
    const add = `--- /dev/null\n+++ b/x\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => "+" + l).join("\n")}${end}`;
    const [d] = m.changesFromMetadata([{ file: "x", patch: add, status: "added" }]);
    assert.equal(m.revertChanges(text, [d]), null);
  }
});

test("una sobrescritura sin texto anterior conocido nunca se deshace", () => {
  const c = m.changeFromWrite("n.md", "nuevo\n", undefined);
  assert.equal(c.unknownBefore, true);
  assert.equal(m.revertChanges("nuevo\n", [c]), undefined);
  assert.equal(m.changeFromWrite("n.md", "igual\n", "igual\n"), null);
});

test("resalta las palabras que cambiaron", () => {
  const w = m.diffWords("El tomate se planta en octubre.", "El tomate se planta en noviembre.");
  assert.deepEqual(w.before, [["El tomate se planta en ", false], ["octubre", true], [".", false]]);
  assert.deepEqual(w.after[1], ["noviembre", true]);
  assert.equal(m.diffWords("nada que ver", "otra frase distinta"), null);
});

test("una nota enorme reescrita por completo no se cuelga", () => {
  const a = Array.from({ length: 5000 }, (_, i) => `a${i}`).join("\n");
  const b = Array.from({ length: 5000 }, (_, i) => `b${i}`).join("\n");
  const t0 = Date.now();
  assert.equal(m.applyHunks(b, m.diffHunks(a, b), true), a);
  assert.ok(Date.now() - t0 < 1500);
});

test("datos inesperados no rompen la lectura", () => {
  assert.deepEqual(m.changesFromMetadata(undefined), []);
  assert.deepEqual(m.changesFromMetadata([null, {}, { file: 1, patch: 2 }, { file: "a", patch: "no es un parche" }]), []);
});

const chat = load("src/chat-state.ts");
const V = "/v/Notas/A.md";
function runTool(updates, readFile) {
  const items = [];
  for (const u of updates) chat.applySessionUpdate(items, { toolCallId: "1", ...u }, readFile);
  return items[0].toolCalls[0];
}
const writeCall = (text) => [
  { sessionUpdate: "tool_call", name: "write", kind: "edit", status: "pending", rawInput: {}, locations: [] },
  { sessionUpdate: "tool_call_update", kind: "edit", status: "in_progress", rawInput: { path: "Notas/A.md", content: "nuevo\n" }, locations: [{ path: V }] },
  { sessionUpdate: "tool_call_update", status: "completed", locations: [{ path: V }], content: [{ type: "content", content: { type: "text", text } }], rawOutput: { metadata: { truncated: false } } },
];

test("write: guarda lo que había antes, leyendo la ruta absoluta", () => {
  const read = [];
  const tc = runTool(writeCall("Wrote file successfully: Notas/A.md"), (p) => (read.push(p), "viejo\n"));
  assert.deepEqual(read, [V]);
  assert.equal(m.revertChanges("nuevo\n", tc.changes), "viejo\n");
  assert.equal(tc.write, undefined);
});

test("write: un archivo que ya existía nunca se toma por nuevo", () => {
  // Deshacer un archivo «nuevo» lo manda a la papelera: ante la duda, no se ofrece.
  for (const before of [null, undefined, "nuevo\n", ""]) {
    const [c] = runTool(writeCall("Wrote file successfully: Notas/A.md"), () => before).changes;
    assert.equal(c.unknownBefore, true, String(before));
    assert.equal(m.revertChanges("nuevo\n", [c]), undefined);
  }
  const [c] = runTool(writeCall("Created file successfully: Notas/A.md"), () => null).changes;
  assert.equal(c.status, "added");
});

test("write: al reabrir un chat no se inventa el texto anterior", () => {
  const [c] = runTool(writeCall("Wrote file successfully: Notas/A.md")).changes;
  assert.equal(c.unknownBefore, true);
});

test("edit: usa el parche y no los textos que arma OpenCode", () => {
  const patch = "@@ -1,2 +1,2 @@\n-a\n+b\n c\n";
  const tc = runTool([
    { sessionUpdate: "tool_call", name: "edit", kind: "edit", status: "pending", locations: [{ path: V }] },
    { sessionUpdate: "tool_call_update", status: "completed", content: [{ type: "diff", path: V, oldText: "cualquier cosa", newText: "otra" }], rawOutput: { metadata: { files: [{ file: "Notas/A.md", patch, status: "modified" }] } } },
  ]);
  assert.equal(m.revertChanges("b\nc\n", tc.changes), "a\nc\n");
});

test("una herramienta que falla o que solo lee no deja cambios", () => {
  const [a, b, c] = writeCall("x");
  assert.equal(runTool([a, b, { ...c, status: "failed" }], () => "viejo").changes, undefined);
  assert.equal(runTool([{ sessionUpdate: "tool_call", name: "read", kind: "read", status: "completed", locations: [{ path: V }] }]).changes, undefined);
});

test("junta los cambios por archivo", () => {
  const files = m.groupByFile(
    [m.changeFromWrite("/v/N.md", "a\n", null), { ...mod("a\n", "b\n"), path: "N.md" }, { ...m.changeFromWrite("/v/M.md", "x\n", undefined) }],
    (p) => p.replace("/v/", ""),
  );
  assert.deepEqual(files.map((f) => [f.path, f.status, f.added, f.removed, f.reversible]), [["N.md", "added", 2, 1, true], ["M.md", "modified", 1, 0, false]]);
  assert.equal(m.revertChanges("b\n", files[0].changes), null);
});

test("pedido de permiso: diferencias antes de aprobar", () => {
  const c = m.changesFromDiffs([{ type: "diff", path: V, oldText: "a\n", newText: "b\n" }, { type: "diff", path: V, oldText: null, newText: "n\n" }, { type: "content" }, null]);
  assert.deepEqual(c.map((x) => [x.status, m.countLines(x.hunks)]), [["modified", { added: 1, removed: 1 }], ["added", { added: 1, removed: 0 }]]);
  assert.deepEqual(m.changesFromDiffs(undefined), []);
});
