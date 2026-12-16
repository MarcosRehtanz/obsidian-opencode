import { ContextAttachment, QueuedPrompt } from "./types";

/**
 * FIFO queue of prompts waiting for the current OpenCode ACP turn to finish.
 */
export class PromptQueue {
  private items: QueuedPrompt[] = [];

  get length(): number {
    return this.items.length;
  }

  all(): readonly QueuedPrompt[] {
    return this.items;
  }

  enqueue(
    sessionId: string,
    text: string,
    attachments: ContextAttachment[],
  ): QueuedPrompt {
    const entry: QueuedPrompt = {
      id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      sessionId,
      text,
      attachments,
    };
    this.items.push(entry);
    return entry;
  }

  shiftForSession(sessionId: string): QueuedPrompt | null {
    const idx = this.items.findIndex((item) => item.sessionId === sessionId);
    if (idx === -1) return null;
    const [next] = this.items.splice(idx, 1);
    return next ?? null;
  }

  remove(id: string): void {
    this.items = this.items.filter((item) => item.id !== id);
  }

  clear(): void {
    this.items = [];
  }
}
