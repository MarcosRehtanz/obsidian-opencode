import { Hunk, WordPart, diffWords } from "./changes-model";
import { t } from "./i18n";

/** Líneas que se muestran antes de cortar. */
const MAX_LINES = 400;

/** Dibuja las diferencias: lo quitado, lo agregado y unas líneas alrededor. */
export function renderDiff(parent: HTMLElement, hunks: Hunk[]): void {
  const root = parent.createDiv({ cls: "opencode-diff" });
  let shown = 0;
  let hidden = 0;
  const row = (kind: string, parts: WordPart[]): void => {
    if (shown >= MAX_LINES) {
      hidden++;
      return;
    }
    shown++;
    const cls = kind === "+" ? "is-added" : kind === "-" ? "is-removed" : "is-context";
    const el = root.createDiv({ cls: `opencode-diff-line ${cls}` });
    el.createSpan({ cls: "opencode-diff-sign", text: kind });
    const text = el.createSpan({ cls: "opencode-diff-text" });
    for (const [part, changed] of parts) {
      if (changed) text.createSpan({ cls: "opencode-diff-word", text: part });
      else text.appendText(part);
    }
  };

  hunks.forEach((hunk, index) => {
    if (index > 0) root.createDiv({ cls: "opencode-diff-gap", text: "⋯" });
    const lines = hunk.lines.filter((l) => !l.eof);
    for (let i = 0; i < lines.length; ) {
      if (lines[i].kind === " ") {
        row(" ", [[lines[i++].text, false]]);
        continue;
      }
      const block: Record<"-" | "+", string[]> = { "-": [], "+": [] };
      for (; i < lines.length; i++) {
        const { kind, text } = lines[i];
        if (kind === " ") break;
        block[kind].push(text);
      }
      // Si hay la misma cantidad de líneas, se comparan de a pares.
      const pairs =
        block["-"].length === block["+"].length ? block["-"].map((line, k) => diffWords(line, block["+"][k])) : [];
      block["-"].forEach((line, k) => row("-", pairs[k]?.before ?? [[line, false]]));
      block["+"].forEach((line, k) => row("+", pairs[k]?.after ?? [[line, false]]));
    }
  });
  if (hidden > 0) {
    root.createDiv({ cls: "opencode-diff-gap", text: t("{0} more lines", hidden) });
  }
}
