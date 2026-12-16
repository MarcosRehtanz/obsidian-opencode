import { TFile } from "obsidian";
import { AcpAvailableCommand } from "./types";

export interface PopoverOption {
  id: string;
  label: string;
  detail?: string;
  kind: "command" | "note";
  file?: TFile;
  command?: AcpAvailableCommand;
}

export interface TriggerMatch {
  mode: "command" | "note";
  query: string;
  startOffset: number;
  endOffset: number;
}

/**
 * Detects an active `/` command trigger at the start of the input or `@` note mention
 * immediately preceding the cursor position.
 */
export function detectAutocompleteTrigger(
  value: string,
  cursorPos: number,
): TriggerMatch | null {
  const before = value.slice(0, cursorPos);

  if (before.startsWith("/") && !/\s/.test(before)) {
    return {
      mode: "command",
      query: before.slice(1).toLowerCase(),
      startOffset: 0,
      endOffset: cursorPos,
    };
  }

  const atMatch = /(^|\s)@([^\s@]*)$/.exec(before);
  if (atMatch) {
    const query = atMatch[2] ?? "";
    const startOffset = before.length - query.length - 1;
    return {
      mode: "note",
      query: query.toLowerCase(),
      startOffset,
      endOffset: cursorPos,
    };
  }

  return null;
}

/**
 * Renders and manages keyboard navigation for the `/` and `@` autocomplete popover
 * anchored above the composer.
 */
export class ComposerPopover {
  private el: HTMLElement;
  private options: PopoverOption[] = [];
  private activeIndex = 0;
  private currentMatch: TriggerMatch | null = null;

  constructor(
    container: HTMLElement,
    private onSelect: (option: PopoverOption, match: TriggerMatch) => void,
  ) {
    this.el = container.createDiv({ cls: "opencode-popover is-hidden" });
  }

  isOpen(): boolean {
    return this.options.length > 0 && !this.el.hasClass("is-hidden");
  }

  close(): void {
    this.options = [];
    this.currentMatch = null;
    this.activeIndex = 0;
    this.el.empty();
    this.el.addClass("is-hidden");
  }

  update(
    value: string,
    cursorPos: number,
    commands: AcpAvailableCommand[],
    files: TFile[],
  ): void {
    const match = detectAutocompleteTrigger(value, cursorPos);
    if (!match) {
      this.close();
      return;
    }

    const nextOptions: PopoverOption[] =
      match.mode === "command"
        ? commands
            .filter((cmd) => cmd.name.toLowerCase().includes(match.query))
            .slice(0, 8)
            .map((cmd) => ({
              id: `cmd-${cmd.name}`,
              label: `/${cmd.name}`,
              detail: cmd.description,
              kind: "command" as const,
              command: cmd,
            }))
        : files
            .filter((file) => file.path.toLowerCase().includes(match.query))
            .sort((a, b) => b.stat.mtime - a.stat.mtime)
            .slice(0, 8)
            .map((file) => ({
              id: `file-${file.path}`,
              label: file.basename,
              detail: file.path,
              kind: "note" as const,
              file,
            }));

    if (nextOptions.length === 0) {
      this.close();
      return;
    }

    this.currentMatch = match;
    this.options = nextOptions;
    this.activeIndex = Math.min(this.activeIndex, nextOptions.length - 1);
    this.render();
  }

  handleKeyDown(evt: KeyboardEvent): boolean {
    if (!this.isOpen()) return false;

    if (evt.key === "ArrowDown") {
      evt.preventDefault();
      this.activeIndex = (this.activeIndex + 1) % this.options.length;
      this.render();
      return true;
    }
    if (evt.key === "ArrowUp") {
      evt.preventDefault();
      this.activeIndex =
        (this.activeIndex - 1 + this.options.length) % this.options.length;
      this.render();
      return true;
    }
    if (evt.key === "Enter" || evt.key === "Tab") {
      evt.preventDefault();
      this.confirmActive();
      return true;
    }
    if (evt.key === "Escape") {
      evt.preventDefault();
      this.close();
      return true;
    }
    return false;
  }

  private confirmActive(): void {
    const opt = this.options[this.activeIndex];
    if (opt && this.currentMatch) {
      this.onSelect(opt, this.currentMatch);
    }
    this.close();
  }

  private render(): void {
    this.el.empty();
    this.el.removeClass("is-hidden");

    this.options.forEach((opt, idx) => {
      const row = this.el.createDiv({
        cls: `opencode-popover-item ${idx === this.activeIndex ? "is-active" : ""}`,
      });
      row.createSpan({ cls: "opencode-popover-label", text: opt.label });
      if (opt.detail) {
        row.createSpan({ cls: "opencode-popover-detail", text: opt.detail });
      }
      row.addEventListener("mousedown", (evt) => {
        evt.preventDefault();
        this.activeIndex = idx;
        this.confirmActive();
      });
    });
  }
}
