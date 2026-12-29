import type { GitHubClient } from './github';
import { handleToolCall, TOOL_DEFINITIONS } from './tools';

const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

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
        const message = err instanceof Error ? err.message : String(err);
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

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version',
};

export async function handleMcpRequest(request: Request, gh: GitHubClient): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: JSON_HEADERS });
  }

  if (request.method === 'DELETE') {
    // Stateless worker: acknowledge session termination cleanly
    return new Response(null, { status: 204, headers: JSON_HEADERS });
  }

  if (request.method === 'GET') {
    // Per MCP Streamable HTTP spec, stateless servers without server-initiated SSE return 405
    return new Response('Method Not Allowed', {
      status: 405,
      headers: {
        ...JSON_HEADERS,
        'Content-Type': 'text/plain; charset=utf-8',
        Allow: 'POST, DELETE, OPTIONS',
      },
    });
  }

  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST, DELETE, OPTIONS' } });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response(
      JSON.stringify(jsonRpcError(null, -32700, 'Parse error: invalid JSON body')),
      { status: 400, headers: JSON_HEADERS },
    );
  }

  if (Array.isArray(body)) {
    if (body.length === 0) {
      return new Response(
        JSON.stringify(jsonRpcError(null, -32600, 'Invalid Request: empty batch')),
        { status: 400, headers: JSON_HEADERS },
      );
    }
    const responses = (
      await Promise.all(body.map((item) => processSingleRequest(item as JsonRpcRequest, gh)))
    ).filter((r): r is JsonRpcResponse => r !== null);

    if (responses.length === 0) {
      return new Response(null, { status: 202, headers: JSON_HEADERS });
    }
    return new Response(JSON.stringify(responses), { status: 200, headers: JSON_HEADERS });
  }

  const response = await processSingleRequest(body as JsonRpcRequest, gh);
  if (response === null) {
    return new Response(null, { status: 202, headers: JSON_HEADERS });
  }
  return new Response(JSON.stringify(response), { status: 200, headers: JSON_HEADERS });
}
