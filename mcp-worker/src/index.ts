import { verifyRequestToken } from './auth';
import { createGitHubClient } from './github';
import { handleMcpRequest } from './mcp';
import type { Env } from './types';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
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
    return handleMcpRequest(request, gh);
  },
};
