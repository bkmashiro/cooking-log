/**
 * Constant-time token verification for MCP requests.
 * Supports:
 * 1. Preferred: `Authorization: Bearer <MCP_TOKEN>` on `/mcp`, `/mcp/`, or `/mcp/<segment>`
 * 2. Compatibility fallback: path token `/mcp/<MCP_TOKEN>`
 *
 * Enforces a minimum 32-byte `MCP_TOKEN` length and compares SHA-256 digests
 * so neither token bytes nor token length leak via timing.
 */

export const MIN_MCP_TOKEN_BYTES = 32;

const MCP_PATH_REGEX = /^\/mcp(?:\/[^/]*)?\/?$/;

export function isMcpPath(pathname: string): boolean {
  return MCP_PATH_REGEX.test(pathname);
}

export function isValidMcpTokenConfig(expectedToken: string | undefined): boolean {
  if (!expectedToken) return false;
  const trimmed = expectedToken.trim();
  if (trimmed.length === 0 || trimmed !== expectedToken) return false;
  return new TextEncoder().encode(trimmed).byteLength >= MIN_MCP_TOKEN_BYTES;
}

export function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

export function extractMcpToken(pathname: string): string | null {
  const match = pathname.match(/^\/mcp\/([^/]+)\/?$/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export async function timingSafeTokenEqual(provided: string, expected: string): Promise<boolean> {
  if (!provided || !expected) return false;

  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);

  const a = new Uint8Array(providedHash);
  const b = new Uint8Array(expectedHash);
  if (a.length !== b.length) return false;

  // Use Cloudflare Workers timingSafeEqual when available, else constant-time XOR
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBufferView | ArrayBuffer, b: ArrayBufferView | ArrayBuffer) => boolean;
  };
  if (typeof subtle.timingSafeEqual === 'function') {
    return subtle.timingSafeEqual(a, b);
  }

  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function verifyRequestToken(request: Request, expectedToken: string | undefined): Promise<boolean> {
  if (!isValidMcpTokenConfig(expectedToken)) return false;

  const url = new URL(request.url);
  if (!isMcpPath(url.pathname)) return false;

  // Prefer Authorization: Bearer <token>; if an Authorization header is present,
  // do not silently fall back to path token on mismatch.
  const authHeader = request.headers.get('Authorization');
  if (authHeader !== null) {
    const bearer = extractBearerToken(request);
    if (!bearer) return false;
    return timingSafeTokenEqual(bearer, expectedToken!);
  }

  const provided = extractMcpToken(url.pathname);
  if (!provided) return false;
  return timingSafeTokenEqual(provided, expectedToken!);
}
