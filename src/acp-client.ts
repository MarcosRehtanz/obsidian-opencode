import { ChildProcessWithoutNullStreams, execFile, spawn } from "child_process";
import { promises as fsp } from "fs";
import * as http from "http";
import * as path from "path";
import { JsonRpcMessage, parseJsonRpcBuffer } from "./acp-framing";
import {
  AcpConfigOption,
  AcpMcpServer,
  AcpPermissionOption,
  AcpPermissionRequest,
  AcpSessionSummary,
  AcpSessionUpdate,
  ConnectionStatus,
  PromptContentPart,
  VisionModelCandidate,
} from "./types";
import {
  FALLBACK_VISION_MODELS,
  parseApiModelsForVision,
} from "./vision-models";
import { buildApiPath, countApiItems, parseAgentModel } from "./opencode-api";
import { childEnv, configDir, customExecutable, findOpenCode } from "./platform";
import { ApiAgent, ApiModel, parseApiAgents, parseApiModels } from "./agents-model";
import { ChatSession, parseApiSessions } from "./sessions-model";
import { parseCompaction, parseMessagePage } from "./chat-actions-model";
import { changesFromDiffs } from "./changes-model";
import { t } from "./i18n";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer?: number;
}

export interface AcpClientEvents {
  onStatusChange?: (status: ConnectionStatus, detail?: string) => void;
  onUpdate?: (sessionId: string, update: AcpSessionUpdate) => void;
  onPermissionRequest?: (request: AcpPermissionRequest) => void;
  onStderr?: (text: string) => void;
}

/**
 * Manages the lifecycle and JSON-RPC 2.0 stdio communication with `opencode acp`.
 */
/** El sistema no encontró el programa que se quiso iniciar. */
function isMissingProgram(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

/** Los campos de ACP llegan sin tipo: lo que no es texto se toma como vacío. */
function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export class OpenCodeAcpClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private status: ConnectionStatus = "stopped";
  private nextId = 1;
  private buffer = "";
  private pending = new Map<number, PendingRequest>();
  private startPromise: Promise<void> | null = null;
  private cachedVisionModels: VisionModelCandidate[] | null = null;

  constructor(
    private vaultPath: string,
    private executablePath: string,
    private events: AcpClientEvents,
  ) {}

  getStatus(): ConnectionStatus {
    return this.status;
  }

  setExecutablePath(executablePath: string): void {
    this.executablePath = executablePath;
  }

  private setStatus(status: ConnectionStatus, detail?: string): void {
    this.status = status;
    this.events.onStatusChange?.(status, detail);
  }

  /** Herramientas propias que se ofrecen en cada sesión. */
  toolServers: () => Promise<AcpMcpServer[]> = () => Promise.resolve([]);
  private acceptsHttpTools = false;

  /** Sin las herramientas el chat funciona igual: si fallan, se sigue sin ellas. */
  private async getToolServers(): Promise<AcpMcpServer[]> {
    if (!this.acceptsHttpTools) return [];
    try {
      return await this.toolServers();
    } catch (err) {
      console.error("OpenCode Agents: tool server not available", err);
      return [];
    }
  }

  /** El último intento de usar `opencode` falló porque el programa no está. */
  notFound = false;

  /** Ruta puesta a mano en los ajustes, o "" si se usa la de siempre. */
  get customPath(): string {
    return customExecutable(this.executablePath);
  }

  async ensureStarted(): Promise<void> {
    if (this.proc && this.status === "connected") {
      return;
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    this.startPromise = this.startInternal().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async startInternal(): Promise<void> {
    this.stop();
    this.notFound = false;
    this.setStatus("starting");

    try {
      const child = spawn(findOpenCode(this.executablePath), ["acp"], {
        cwd: this.vaultPath,
        env: childEnv(),
        stdio: ["pipe", "pipe", "pipe"],
        // En Windows, sin esto se abre una ventana de consola.
        windowsHide: true,
      });
      this.proc = child;
      this.buffer = "";

      // Una letra con acento puede llegar partida entre dos bloques.
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        const { messages, remainder } = parseJsonRpcBuffer(
          this.buffer,
          chunk,
          (line) => {
            this.events.onStderr?.(t("Invalid JSON from ACP: {0}", line));
          },
        );
        this.buffer = remainder;
        for (const msg of messages) {
          this.handleMessage(msg);
        }
      });

      child.stderr.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8").trim();
        if (text) {
          this.events.onStderr?.(text);
        }
      });

      child.on("error", (err: Error) => {
        this.rejectAllPending(err);
        this.proc = null;
        this.setStatus("error", err.message);
      });

      child.on("exit", (code, signal) => {
        const reason =
          code !== null ? t("code {0}", code) : t("signal {0}", signal ?? t("unknown"));
        this.rejectAllPending(new Error(t("OpenCode process closed ({0})", reason)));
        this.proc = null;
        if (this.status !== "stopped") {
          this.setStatus("stopped", reason);
        }
      });

      const info = (await this.request(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: {},
        },
        20000,
      )) as { agentCapabilities?: { mcpCapabilities?: { http?: boolean } } } | null;
      this.acceptsHttpTools = info?.agentCapabilities?.mcpCapabilities?.http === true;

      this.setStatus("connected");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.notFound = isMissingProgram(err);
      this.stop();
      this.setStatus("error", message);
      throw err;
    }
  }

  stop(): void {
    this.setStatus("stopped");
    this.cachedVisionModels = null;
    this.agentsLoaded = false;
    this.rejectAllPending(new Error(t("OpenCode client stopped")));
    if (this.proc) {
      const child = this.proc;
      this.proc = null;
      try {
        child.stdin.end();
        child.kill();
      } catch {
        // Ignore errors when shutting down an already exited process.
      }
    }
  }

  async newSession(): Promise<{
    sessionId: string;
    configOptions: AcpConfigOption[];
  }> {
    await this.ensureStarted();
    return (await this.request(
      "session/new",
      { cwd: this.vaultPath, mcpServers: await this.getToolServers() },
      20000,
    )) as { sessionId: string; configOptions: AcpConfigOption[] };
  }

  async listSessions(): Promise<AcpSessionSummary[]> {
    await this.ensureStarted();
    const res = (await this.request(
      "session/list",
      { cwd: this.vaultPath },
      15000,
    )) as { sessions?: AcpSessionSummary[] };
    return res.sessions ?? [];
  }

  async loadSession(
    sessionId: string,
  ): Promise<{ configOptions: AcpConfigOption[] }> {
    await this.ensureStarted();
    return (await this.request(
      "session/load",
      { sessionId, cwd: this.vaultPath, mcpServers: await this.getToolServers() },
      0,
    )) as { configOptions: AcpConfigOption[] };
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string,
  ): Promise<{ configOptions: AcpConfigOption[] }> {
    await this.ensureStarted();
    return (await this.request(
      "session/set_config_option",
      { sessionId, configId, value },
      15000,
    )) as { configOptions: AcpConfigOption[] };
  }

  /**
   * Ejecuta `opencode api GET <ruta>` sobre el vault. Devuelve el stdout o
   * `null` si falla.
   */
  private runApiOnce(apiPath: string): Promise<string | null> {
    return new Promise((resolve) => {
      const options = {
        cwd: this.vaultPath,
        env: childEnv(),
        timeout: 10000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      };
      const args = ["api", "GET", buildApiPath(apiPath, this.vaultPath)];
      try {
        execFile(findOpenCode(this.executablePath), args, options, (err, stdout) => {
          this.notFound = isMissingProgram(err);
          resolve(err || !stdout ? null : stdout);
        });
      } catch {
        // Windows rechaza en el acto lo que no es un programa (un `.cmd`, por ejemplo).
        resolve(null);
      }
    });
  }

  /**
   * Consulta una lista de la API. La primera consulta sobre el vault puede
   * volver vacía o incompleta mientras OpenCode lo carga: se repite hasta que
   * dos respuestas seguidas traen la misma cantidad (máximo 4 intentos) y, si se
   * da `isComplete`, hasta que esté completa (máximo 8).
   */
  private async runApiList(
    apiPath: string,
    isComplete?: (out: string) => boolean,
  ): Promise<string | null> {
    let last: string | null = null;
    let lastCount = -1;
    for (let attempt = 0; attempt < (isComplete ? 8 : 4); attempt++) {
      if (attempt > 0) await new Promise((r) => window.setTimeout(r, 400));
      const out = await this.runApiOnce(apiPath);
      if (out === null) return last;
      const count = countApiItems(out);
      if (count > 0 && count === lastCount && (isComplete?.(out) ?? true)) return out;
      if (count >= lastCount) {
        last = out;
        lastCount = count;
      }
    }
    return last;
  }

  async listVisionModels(): Promise<VisionModelCandidate[]> {
    if (this.cachedVisionModels) {
      return this.cachedVisionModels;
    }
    const stdout = await this.runApiList("/api/model");
    if (!stdout) return FALLBACK_VISION_MODELS;
    try {
      const parsed = parseApiModelsForVision(stdout);
      if (parsed.length === 0) return FALLBACK_VISION_MODELS;
      this.cachedVisionModels = parsed;
      return parsed;
    } catch {
      return FALLBACK_VISION_MODELS;
    }
  }

  private server: { url: string; auth: string } | null = null;

  /**
   * URL y credenciales del servicio local de OpenCode (el mismo que usa
   * `opencode api`). La URL sale de `GET /api/info`; la contraseña, de
   * `~/.config/opencode/service.json` (usuario `opencode`).
   */
  private async getServer(): Promise<{ url: string; auth: string }> {
    if (this.server) return this.server;
    const info = await this.runApiOnce("/api/info");
    const url = info ? (JSON.parse(info) as { urls?: string[] }).urls?.[0] : undefined;
    if (!url) throw new Error(t("OpenCode service not found"));
    const raw = await fsp.readFile(path.join(configDir(), "opencode", "service.json"), "utf8");
    const password = (JSON.parse(raw) as { password?: string }).password ?? "";
    this.server = {
      url,
      auth: "Basic " + Buffer.from(`opencode:${password}`).toString("base64"),
    };
    return this.server;
  }

  /**
   * Pedido HTTP directo al servicio. Se usa para cuerpos grandes: `opencode
   * api -d` pasa el cuerpo como argumento y Linux limita cada argumento a
   * 128 KB.
   */
  async httpApi(
    method: string,
    apiPath: string,
    body?: unknown,
    retry = true,
  ): Promise<{ status: number; text: string }> {
    const server = await this.getServer();
    const target = new URL(buildApiPath(apiPath, this.vaultPath), server.url);
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), "utf8");
    try {
      return await new Promise((resolve, reject) => {
        const req = http.request(
          target,
          {
            method,
            headers: {
              Authorization: server.auth,
              ...(payload
                ? { "Content-Type": "application/json", "Content-Length": payload.length }
                : {}),
            },
            timeout: 15000,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () =>
              resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }),
            );
          },
        );
        req.on("timeout", () => req.destroy(new Error(t("Timed out talking to OpenCode"))));
        req.on("error", reject);
        if (payload) req.write(payload);
        req.end();
      });
    } catch (err) {
      // El servicio pudo reiniciarse en otro puerto: se vuelve a buscar una vez.
      this.server = null;
      if (retry) return this.httpApi(method, apiPath, body, false);
      throw err;
    }
  }

  private entriesPath(sessionId: string, key?: string): string {
    const base = `/api/experimental/session/${encodeURIComponent(sessionId)}/instructions/entries`;
    return key ? `${base}/${encodeURIComponent(key)}` : base;
  }

  /** Claves de las instrucciones de la sesión, o `null` si la API no existe. */
  async listInstructionEntries(sessionId: string): Promise<string[] | null> {
    const res = await this.httpApi("GET", this.entriesPath(sessionId));
    if (res.status === 404) return null;
    if (res.status >= 400) throw new Error(t("OpenCode answered {0}", res.status));
    const data = (JSON.parse(res.text) as { data?: Array<{ key?: string }> }).data ?? [];
    return data.map((e) => e.key ?? "").filter(Boolean);
  }

  async putInstructionEntry(sessionId: string, key: string, value: string): Promise<void> {
    const res = await this.httpApi("PUT", this.entriesPath(sessionId, key), { value });
    if (res.status >= 400) {
      throw new Error(t("OpenCode answered {0}: {1}", res.status, res.text.slice(0, 200)));
    }
  }

  async deleteInstructionEntry(sessionId: string, key: string): Promise<void> {
    const res = await this.httpApi("DELETE", this.entriesPath(sessionId, key));
    if (res.status >= 400 && res.status !== 404) {
      throw new Error(t("OpenCode answered {0}", res.status));
    }
  }

  /** JSON de una lista de la API, o `null` si falla. */
  async getApiList(apiPath: string): Promise<string | null> {
    return this.runApiList(apiPath);
  }

  private async expectOk(method: string, apiPath: string, body?: unknown): Promise<void> {
    const res = await this.httpApi(method, apiPath, body);
    if (res.status >= 400) {
      let msg = res.text;
      try {
        msg = (JSON.parse(res.text) as { message?: string }).message ?? res.text;
      } catch {
        // Respuesta sin JSON.
      }
      throw new Error(t("OpenCode answered {0}: {1}", res.status, msg.slice(0, 200)));
    }
  }

  /** Conecta un servidor MCP hasta que se reinicie OpenCode (no toca la configuración). */
  async mcpConnect(name: string): Promise<void> {
    await this.expectOk("POST", `/api/experimental/mcp/${encodeURIComponent(name)}/connect`);
  }

  /** Desconecta un servidor MCP hasta reconectarlo (no toca la configuración). */
  async mcpDisconnect(name: string): Promise<void> {
    await this.expectOk("POST", `/api/experimental/mcp/${encodeURIComponent(name)}/disconnect`);
  }

  async deleteSavedPermission(id: string): Promise<void> {
    await this.expectOk("DELETE", `/api/permission/saved/${encodeURIComponent(id)}`);
  }

  /** Chats del vault, con título, fechas y tokens (`GET /api/session`). */
  async listChatSessions(): Promise<ChatSession[]> {
    const res = await this.httpApi("GET", "/api/session");
    if (res.status >= 400) throw new Error(t("OpenCode answered {0}", res.status));
    return parseApiSessions(res.text, this.vaultPath);
  }

  async renameSession(sessionId: string, title: string): Promise<void> {
    await this.expectOk("PATCH", `/api/session/${encodeURIComponent(sessionId)}`, { title });
  }

  /** IDs de los mensajes del usuario en un chat, del más viejo al más nuevo. */
  async listUserMessageIds(sessionId: string): Promise<string[]> {
    const base = `/api/session/${encodeURIComponent(sessionId)}/message?type=user`;
    const ids: string[] = [];
    let page = `${base}&order=asc&limit=200`;
    for (let i = 0; i < 100; i++) {
      const res = await this.httpApi("GET", page);
      if (res.status >= 400) throw new Error(t("OpenCode answered {0}", res.status));
      const { ids: more, next } = parseMessagePage(res.text);
      ids.push(...more);
      if (!next || more.length === 0) break;
      page = `${base}&cursor=${encodeURIComponent(next)}`;
    }
    return ids;
  }

  /**
   * Copia un chat en uno nuevo. Con `beforeMessageId`, la copia llega hasta
   * justo antes de ese mensaje. El original no cambia. Devuelve el ID nuevo.
   */
  async forkSession(sessionId: string, beforeMessageId?: string): Promise<string> {
    const res = await this.httpApi(
      "POST",
      `/api/session/${encodeURIComponent(sessionId)}/fork`,
      beforeMessageId ? { before: beforeMessageId } : {},
    );
    if (res.status >= 400) throw new Error(t("OpenCode answered {0}: {1}", res.status, res.text.slice(0, 200)));
    const id = (JSON.parse(res.text) as { data?: { id?: unknown } }).data?.id;
    if (typeof id !== "string") throw new Error(t("OpenCode didn't return the new chat."));
    return id;
  }

  /**
   * Resume la charla para liberar la ventana de contexto y espera a que
   * termine. La charla completa sigue guardada y visible.
   */
  async compactSession(sessionId: string, timeoutMs = 5 * 60_000): Promise<void> {
    const sid = encodeURIComponent(sessionId);
    const res = await this.httpApi("POST", `/api/session/${sid}/compact`, {});
    if (res.status >= 400) throw new Error(t("OpenCode answered {0}: {1}", res.status, res.text.slice(0, 200)));
    const id = (JSON.parse(res.text) as { data?: { id?: unknown } }).data?.id;
    if (typeof id !== "string") throw new Error(t("OpenCode didn't confirm the summary."));
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      await new Promise((r) => window.setTimeout(r, 1000));
      const msg = await this.httpApi("GET", `/api/session/${sid}/message/${encodeURIComponent(id)}`);
      const state = parseCompaction(msg.status, msg.text);
      if (state.status === "done") return;
      if (state.status === "failed") throw new Error(state.error || t("The summary didn't finish."));
    }
    throw new Error(t("The summary is taking too long. Check the chat again in a while."));
  }

  async deleteSession(sessionId: string): Promise<void> {
    const res = await this.httpApi("DELETE", `/api/session/${encodeURIComponent(sessionId)}`);
    if (res.status >= 400 && res.status !== 404) {
      throw new Error(t("OpenCode answered {0}", res.status));
    }
  }

  /** OpenCode ya cargó los agentes del vault (o se esperó lo suficiente). */
  private agentsLoaded = false;

  /**
   * Agentes que conoce OpenCode para el vault (`GET /api/agent`). Al abrirlo
   * responde por un rato solo los propios: la primera vez se espera a que estén
   * los de `fileNames`. Después no, porque un archivo desactivado nunca aparece.
   */
  async listAgents(fileNames: string[]): Promise<ApiAgent[] | null> {
    const hasAll = (json: string): boolean => {
      const ids = new Set(parseApiAgents(json).map((a) => a.id));
      return fileNames.every((name) => ids.has(name));
    };
    const out = await this.runApiList("/api/agent", this.agentsLoaded ? undefined : hasAll);
    this.agentsLoaded = out !== null;
    return out ? parseApiAgents(out) : null;
  }

  /** Modelos que acepta el servidor ahora (`GET /api/model`). */
  async listModels(): Promise<ApiModel[]> {
    const out = await this.runApiList("/api/model");
    return out ? parseApiModels(out) : [];
  }

  /**
   * Modelo que declara un agente (`proveedor/modelo`), leído con
   * `GET /api/agent/{id}`. `null` si no fija modelo o si la consulta falla.
   */
  async getAgentModel(agentId: string): Promise<string | null> {
    const apiPath = `/api/agent/${encodeURIComponent(agentId)}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) await new Promise((r) => window.setTimeout(r, 400));
      const out = await this.runApiOnce(apiPath);
      if (out && /"data"\s*:\s*\{/.test(out)) return parseAgentModel(out);
    }
    return null;
  }

  async prompt(
    sessionId: string,
    parts: PromptContentPart[],
  ): Promise<{ stopReason?: string }> {
    await this.ensureStarted();
    return (await this.request(
      "session/prompt",
      { sessionId, prompt: parts },
      0,
    )) as { stopReason?: string };
  }

  cancel(sessionId: string): void {
    if (!this.proc || this.proc.stdin.destroyed) return;
    this.sendRaw({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId },
    });
  }

  respondPermission(
    requestId: number | string,
    optionId: string | null,
  ): void {
    if (!this.proc || this.proc.stdin.destroyed) return;
    const outcome = optionId
      ? { outcome: "selected", optionId }
      : { outcome: "cancelled" };
    this.sendRaw({
      jsonrpc: "2.0",
      id: requestId,
      result: { outcome },
    });
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<unknown> {
    if (!this.proc || this.proc.stdin.destroyed) {
      return Promise.reject(new Error(t("The OpenCode process is not running")));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const entry: PendingRequest = { resolve, reject };
      if (timeoutMs > 0) {
        entry.timer = window.setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(t("Timed out waiting for ACP ({0})", method)));
        }, timeoutMs);
      }
      this.pending.set(id, entry);
      this.sendRaw({ jsonrpc: "2.0", id, method, params });
    });
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.proc || this.proc.stdin.destroyed) return;
    this.proc.stdin.write(JSON.stringify(payload) + "\n");
  }

  private rejectAllPending(err: Error): void {
    for (const [, entry] of this.pending) {
      if (entry.timer) window.clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  private handleMessage(msg: JsonRpcMessage): void {
    // Response to an outgoing request
    if (msg.id !== undefined && msg.method === undefined) {
      const id = Number(msg.id);
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      if (entry.timer) window.clearTimeout(entry.timer);

      if (msg.error) {
        entry.reject(
          new Error(msg.error.message || t("Unknown OpenCode ACP error")),
        );
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Server-to-client notification
    if (msg.method === "session/update" && msg.params) {
      const sessionId = asText(msg.params.sessionId);
      const update = msg.params.update as AcpSessionUpdate | undefined;
      if (update) {
        this.events.onUpdate?.(sessionId, update);
      }
      return;
    }

    // Server-to-client request (e.g. permission approval)
    if (msg.id !== undefined && msg.method === "session/request_permission") {
      const params = msg.params ?? {};
      const toolCall = (params.toolCall ?? {}) as Record<string, unknown>;
      const rawOptions = Array.isArray(params.options)
        ? (params.options as AcpPermissionOption[])
        : [];
      const request: AcpPermissionRequest = {
        requestId: msg.id,
        sessionId: asText(params.sessionId),
        toolCallId:
          typeof toolCall.toolCallId === "string"
            ? toolCall.toolCallId
            : undefined,
        title:
          typeof toolCall.title === "string"
            ? toolCall.title
            : typeof params.title === "string"
              ? params.title
              : t("Permission required"),
        description:
          typeof params.description === "string"
            ? params.description
            : undefined,
        options: rawOptions,
        changes: changesFromDiffs(toolCall.content),
      };
      this.events.onPermissionRequest?.(request);
      return;
    }

    // Fallback for any unexpected server-to-client request so ACP never stalls
    if (msg.id !== undefined && msg.method) {
      this.sendRaw({
        jsonrpc: "2.0",
        id: msg.id,
        error: {
          code: -32601,
          message: `Method not implemented by Obsidian client: ${msg.method}`,
        },
      });
    }
  }
}
