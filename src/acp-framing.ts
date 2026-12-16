export interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

/**
 * Splits newline-delimited JSON-RPC chunks from stdout into parsed messages,
 * keeping any trailing incomplete line in the returned remainder buffer.
 */
export function parseJsonRpcBuffer(
  buffer: string,
  chunk: string,
  onParseError?: (line: string, err: unknown) => void,
): { messages: JsonRpcMessage[]; remainder: string } {
  const combined = buffer + chunk;
  const lines = combined.split(/\r?\n/);
  const remainder = lines.pop() ?? "";
  const messages: JsonRpcMessage[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as JsonRpcMessage;
      messages.push(parsed);
    } catch (err) {
      onParseError?.(line, err);
    }
  }

  return { messages, remainder };
}
