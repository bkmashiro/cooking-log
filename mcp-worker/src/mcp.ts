import { GitHubApiError, type GitHubClient } from './github';
import { handleToolCall, TOOL_DEFINITIONS } from './tools';

const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

export const MAX_REQUEST_BODY_BYTES = 256 * 1024; // 256 KiB
export const DEFAULT_ALLOWED_ORIGINS: ReadonlySet<string> = new Set(['https://wok.yuzhes.com']);

export interface McpRequestOptions {
  allowedOrigins?: ReadonlySet<string>;
}

export function parseAllowedOrigins(raw?: string): ReadonlySet<string> {
  if (!raw || !raw.trim()) return DEFAULT_ALLOWED_ORIGINS;
  const origins = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return origins.length > 0 ? new Set(origins) : DEFAULT_ALLOWED_ORIGINS;
}

export function isOriginAllowed(
  origin: string | null,
  allowedOrigins: ReadonlySet<string> = DEFAULT_ALLOWED_ORIGINS,
): boolean {
  // Per MCP Streamable HTTP spec: non-browser clients without an Origin header are allowed.
  if (origin === null) return true;
  return allowedOrigins.has(origin);
}

export function buildResponseHeaders(origin: string | null, allowedOrigins: ReadonlySet<string>): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  };
  if (origin !== null && allowedOrigins.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'POST, DELETE, OPTIONS';
    headers['Access-Control-Allow-Headers'] =
      'Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version';
  }
  return headers;
}

class PayloadTooLargeError extends Error {
  constructor() {
    super(`Request body exceeds the ${MAX_REQUEST_BODY_BYTES} byte limit.`);
    this.name = 'PayloadTooLargeError';
  }
}

async function readBodyTextWithLimit(request: Request, maxBytes: number): Promise<string> {
  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader !== null) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new PayloadTooLargeError();
    }
  }

  if (!request.body) {
    return '';
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new PayloadTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(combined);
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

async function processSingleRequest(
  req: JsonRpcRequest,
  gh: GitHubClient,
): Promise<JsonRpcResponse | null> {
  if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    return jsonRpcError(req?.id ?? null, -32600, 'Invalid Request');
  }

  const isNotification = req.id === undefined;
  const id = req.id ?? null;

  switch (req.method) {
    case 'initialize': {
      const requestedVersion =
        typeof req.params?.protocolVersion === 'string' ? req.params.protocolVersion : '';
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
        ? requestedVersion
        : DEFAULT_PROTOCOL_VERSION;

      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: 'cooking-log-mcp',
            version: '1.0.0',
          },
        },
      };
    }

    case 'notifications/initialized':
    case 'notifications/cancelled':
      return isNotification ? null : { jsonrpc: '2.0', id, result: {} };

    case 'ping':
      return isNotification ? null : { jsonrpc: '2.0', id, result: {} };

    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: TOOL_DEFINITIONS,
        },
      };

    case 'tools/call': {
      const toolName = typeof req.params?.name === 'string' ? req.params.name : '';
      const toolArgs =
        req.params?.arguments && typeof req.params.arguments === 'object'
          ? (req.params.arguments as Record<string, unknown>)
          : undefined;

      if (!toolName) {
        return jsonRpcError(id, -32602, 'Invalid params: "name" is required.');
      }

      try {
        const result = await handleToolCall(toolName, toolArgs, gh);
        return { jsonrpc: '2.0', id, result };
      } catch (err) {
        const message =
          err instanceof GitHubApiError
            ? `Upstream GitHub API error (HTTP ${err.status})`
            : err instanceof Error
              ? err.message
              : 'Internal tool execution error';
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: `Tool execution failed: ${message}` }],
          },
        };
      }
    }

    default:
      return isNotification ? null : jsonRpcError(id, -32601, `Method not found: ${req.method}`);
  }
}

export async function handleMcpRequest(
  request: Request,
  gh: GitHubClient,
  options?: McpRequestOptions,
): Promise<Response> {
  const allowedOrigins = options?.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
  const origin = request.headers.get('Origin');

  if (!isOriginAllowed(origin, allowedOrigins)) {
    return new Response(
      JSON.stringify(jsonRpcError(null, -32600, 'Forbidden: Origin not allowed')),
      {
        status: 403,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          Vary: 'Origin',
        },
      },
    );
  }

  const headers = buildResponseHeaders(origin, allowedOrigins);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers });
  }

  if (request.method === 'DELETE') {
    // Stateless worker: acknowledge session termination cleanly
    return new Response(null, { status: 204, headers });
  }

  if (request.method === 'GET') {
    // Per MCP Streamable HTTP spec, stateless servers without server-initiated SSE return 405
    return new Response('Method Not Allowed', {
      status: 405,
      headers: {
        ...headers,
        'Content-Type': 'text/plain; charset=utf-8',
        Allow: 'POST, DELETE, OPTIONS',
      },
    });
  }

  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8', Allow: 'POST, DELETE, OPTIONS' },
    });
  }

  let rawBody: string;
  try {
    rawBody = await readBodyTextWithLimit(request, MAX_REQUEST_BODY_BYTES);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return new Response(
        JSON.stringify(jsonRpcError(null, -32600, err.message)),
        { status: 413, headers },
      );
    }
    return new Response(
      JSON.stringify(jsonRpcError(null, -32700, 'Parse error: failed to read request body')),
      { status: 400, headers },
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return new Response(
      JSON.stringify(jsonRpcError(null, -32700, 'Parse error: invalid JSON body')),
      { status: 400, headers },
    );
  }

  // Per MCP 2025-06-18 Streamable HTTP spec, JSON-RPC array batches are rejected.
  if (Array.isArray(body)) {
    return new Response(
      JSON.stringify(jsonRpcError(null, -32600, 'Invalid Request: JSON-RPC batch requests are not supported')),
      { status: 400, headers },
    );
  }

  const response = await processSingleRequest(body as JsonRpcRequest, gh);
  if (response === null) {
    return new Response(null, { status: 202, headers });
  }
  return new Response(JSON.stringify(response), { status: 200, headers });
}
