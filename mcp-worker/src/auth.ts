/**
 * Constant-time path token verification.
 * Matches `/mcp/<token>` (optional trailing slash) and compares SHA-256 digests
 * so neither token bytes nor token length leak via timing.
 */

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
  if (!expectedToken || expectedToken.trim().length === 0) return false;
  const url = new URL(request.url);
  const provided = extractMcpToken(url.pathname);
  if (!provided) return false;
  return timingSafeTokenEqual(provided, expectedToken);
}
