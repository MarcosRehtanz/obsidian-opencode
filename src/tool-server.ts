import { randomBytes, timingSafeEqual } from "crypto";
import * as http from "http";
import type { AddressInfo } from "net";
import { AcpMcpServer } from "./types";

/** Una herramienta de solo lectura que los agentes pueden usar. */
export interface VaultTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(args: Record<string, unknown>): Promise<string>;
}

interface RpcRequest {
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const PROTOCOL_VERSION = "2025-06-18";
const MAX_BODY = 256 * 1024;

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Servidor MCP mínimo, para que OpenCode le pregunte cosas a Obsidian. Escucha
 * solo en esta computadora, en un puerto libre, y pide una clave que cambia
 * cada vez que arranca: OpenCode la recibe al abrir la sesión.
 */
export class ToolServer {
  private server: http.Server | null = null;
  private starting: Promise<AcpMcpServer> | null = null;
  private token = "";

  constructor(
    private name: string,
    private version: string,
    private instructions: string,
    private tools: VaultTool[],
    private isEnabled: () => boolean = () => true,
  ) {}

  /** Arranca si hace falta y devuelve los datos para conectarse. */
  start(): Promise<AcpMcpServer> {
    this.starting ??= this.listen().catch((err: unknown) => {
      this.stop();
      throw err;
    });
    return this.starting;
  }

  stop(): void {
    const server = this.server;
    this.server = null;
    this.starting = null;
    this.token = "";
    server?.close();
    server?.closeAllConnections();
  }

  private listen(): Promise<AcpMcpServer> {
    this.token = randomBytes(32).toString("hex");
    const token = this.token;
    const server = http.createServer((req, res) => void this.handle(req, res));
    this.server = server;
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as AddressInfo;
        resolve({
          type: "http",
          name: this.name,
          url: `http://127.0.0.1:${port}/mcp`,
          headers: [{ name: "Authorization", value: `Bearer ${token}` }],
        });
      });
    });
  }

  private isAllowed(req: http.IncomingMessage): boolean {
    // Una página web abierta en el navegador manda `Origin`; OpenCode, no.
    if (req.headers.origin !== undefined || !this.token) return false;
    const given = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from(`Bearer ${this.token}`);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const send = (status: number, body?: unknown) => {
      if (res.destroyed) return;
      res.writeHead(status, body === undefined ? {} : { "Content-Type": "application/json" });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (!this.isAllowed(req)) return send(403);
    if (req.url !== "/mcp") return send(404);
    if (req.method !== "POST") return send(405);

    let message: RpcRequest;
    try {
      message = JSON.parse(await readBody(req)) as RpcRequest;
    } catch {
      return send(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } });
    }
    // Un aviso no lleva `id` ni espera respuesta.
    if (message?.id === undefined || message.id === null) return send(202);
    try {
      const result = await this.answer(message);
      send(200, { jsonrpc: "2.0", id: message.id, result });
    } catch (err) {
      const code = err instanceof RpcError ? err.code : -32603;
      const text = err instanceof Error ? err.message : String(err);
      send(200, { jsonrpc: "2.0", id: message.id, error: { code, message: text } });
    }
  }

  private async answer({ method, params }: RpcRequest): Promise<unknown> {
    switch (method) {
      case "initialize":
        return {
          protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: this.name, version: this.version },
          instructions: this.instructions,
        };
      case "ping":
        return {};
      case "tools/list":
        return {
          tools: this.tools.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema,
            annotations: { readOnlyHint: true, openWorldHint: false },
          })),
        };
      case "tools/call": {
        const tool = this.tools.find((item) => item.name === params?.name);
        if (!tool) throw new RpcError(-32602, `Unknown tool: ${String(params?.name)}`);
        // OpenCode conserva las herramientas hasta que se reinicia: si se
        // desactivan en los ajustes, dejan de contestar en el momento.
        if (!this.isEnabled()) {
          const text = "The user turned off these tools in the plugin settings. Don't use them.";
          return { content: [{ type: "text", text }], isError: true };
        }
        try {
          const text = await tool.run((params?.arguments ?? {}) as Record<string, unknown>);
          return { content: [{ type: "text", text }] };
        } catch (err) {
          // El modelo lee el error y puede corregir el pedido.
          const text = err instanceof Error ? err.message : String(err);
          return { content: [{ type: "text", text }], isError: true };
        }
      }
      default:
        throw new RpcError(-32601, `Unknown method: ${String(method)}`);
    }
  }
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("Body too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
