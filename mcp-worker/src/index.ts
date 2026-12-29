import { isMcpPath, isValidMcpTokenConfig, verifyRequestToken } from './auth';
import { createGitHubClient } from './github';
import { buildResponseHeaders, handleMcpRequest, parseAllowedOrigins } from './mcp';
import type { Env } from './types';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!isValidMcpTokenConfig(env.MCP_TOKEN)) {
      return new Response('Not Found', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS);
    const url = new URL(request.url);

    // Allow browser CORS preflight only for explicitly whitelisted origins on /mcp paths.
    if (request.method === 'OPTIONS' && isMcpPath(url.pathname)) {
      const origin = request.headers.get('Origin');
      if (origin !== null && allowedOrigins.has(origin)) {
        return new Response(null, {
          status: 204,
          headers: buildResponseHeaders(origin, allowedOrigins),
        });
      }
    }

    const authorized = await verifyRequestToken(request, env.MCP_TOKEN);
    if (!authorized) {
      // Return a plain 404 so unauthorized probes receive no hint that an MCP endpoint exists.
      return new Response('Not Found', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    if (!env.GITHUB_TOKEN) {
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32603, message: 'Server misconfigured: GITHUB_TOKEN secret is not set.' },
        }),
        { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
      );
    }

    const gh = createGitHubClient(env);
    return handleMcpRequest(request, gh, { allowedOrigins });
  },
};
