export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  run: (args: Record<string, unknown>) => Promise<unknown>;
}

export interface McpServerInfo {
  name: string;
  version: string;
  instructions: string;
  tools: McpTool[];
}

export class ToolError extends Error {}

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY = 4 * 1024 * 1024;

type Id = string | number | null;
type Message = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };

const reply = (id: Id, result: unknown) => ({ jsonrpc: "2.0", id, result });
const error = (id: Id, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

function respond(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: {
      ...(body === null ? {} : { "content-type": "application/json" }),
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
      ...headers,
    },
  });
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function missingArgument(tool: McpTool, args: Record<string, unknown>): string | null {
  const absent = (tool.inputSchema.required ?? []).filter((key) => args[key] === undefined || args[key] === null);
  return absent.length ? `Missing ${absent.join(", ")}.` : null;
}

async function call(server: McpServerInfo, params: unknown) {
  const { name, arguments: raw } = (params ?? {}) as { name?: unknown; arguments?: unknown };
  const tool = server.tools.find((candidate) => candidate.name === name);
  if (!tool) {
    return null;
  }
  const args = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const missing = missingArgument(tool, args);
  if (missing) {
    return { isError: true, content: [{ type: "text", text: missing }] };
  }
  try {
    return { content: [{ type: "text", text: textOf(await tool.run(args)) }] };
  } catch (cause) {
    const message = cause instanceof ToolError || cause instanceof Error ? cause.message : String(cause);
    return { isError: true, content: [{ type: "text", text: message }] };
  }
}

async function answer(server: McpServerInfo, message: Message): Promise<unknown> {
  if (!message || typeof message !== "object" || Array.isArray(message) || typeof message.method !== "string") {
    return error(null, -32600, "Invalid request.");
  }
  const notification = !("id" in message);
  const id = (typeof message.id === "string" || typeof message.id === "number" ? message.id : null) as Id;
  if (notification) {
    return null;
  }
  switch (message.method) {
    case "initialize": {
      const asked = (message.params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
      return reply(id, {
        protocolVersion: typeof asked === "string" && VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: server.name, version: server.version },
        instructions: server.instructions,
      });
    }
    case "ping":
      return reply(id, {});
    case "tools/list":
      return reply(id, {
        tools: server.tools.map(({ name, title, description, inputSchema, annotations }) => ({
          name,
          title,
          description,
          inputSchema,
          ...(annotations ? { annotations: { title, ...annotations } } : {}),
        })),
      });
    case "tools/call": {
      const result = await call(server, message.params);
      return result ? reply(id, result) : error(id, -32602, "Unknown tool.");
    }
    case "resources/list":
      return reply(id, { resources: [] });
    case "prompts/list":
      return reply(id, { prompts: [] });
    default:
      return error(id, -32601, `Method not found: ${message.method}`);
  }
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).hostname;
  } catch {
    return "";
  }
}

export async function serveMcp(request: Request, server: McpServerInfo): Promise<Response> {
  const origin = request.headers.get("origin");
  if (origin) {
    if (hostOf(origin) !== new URL(request.url).hostname) {
      return respond(error(null, -32000, "Cross-origin request refused."), 403);
    }
  }
  if (request.method !== "POST") {
    return respond(error(null, -32000, "Use POST."), 405, { allow: "POST" });
  }
  if (Number(request.headers.get("content-length") ?? "0") > MAX_BODY) {
    return respond(error(null, -32600, "Request too large."), 413);
  }
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY) {
      return respond(error(null, -32600, "Request too large."), 413);
    }
    body = JSON.parse(text);
  } catch {
    return respond(error(null, -32700, "Parse error."), 400);
  }
  if (Array.isArray(body)) {
    const answers = (await Promise.all(body.map((message) => answer(server, message as Message)))).filter((item) => item !== null);
    return answers.length ? respond(answers) : respond(null, 202);
  }
  const single = await answer(server, body as Message);
  return single === null ? respond(null, 202) : respond(single);
}

export function bearer(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}
