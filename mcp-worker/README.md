# Cooking Log Remote MCP Worker

Cloudflare Worker exposing a stateless **Streamable HTTP MCP** server for `bkmashiro/cooking-log`.

## Security & Protocol Design

- **Preferred Auth (`Authorization: Bearer`)**: Send `Authorization: Bearer <MCP_TOKEN>` to `https://wok.yuzhes.com/mcp/` (or an unguessable sub-path like `https://wok.yuzhes.com/mcp/<unguessable-path>`).
- **Compatibility Auth (Path Token)**: `https://wok.yuzhes.com/mcp/<MCP_TOKEN>` is still supported for clients that cannot set custom headers. Avoid sharing screenshots, logs, or configs containing real tokens.
- **Minimum Token Entropy**: `MCP_TOKEN` must be **at least 32 bytes** (e.g. `openssl rand -hex 32`). If unset or shorter than 32 bytes, the Worker refuses all requests with `404 Not Found`.
- **Constant-Time Verification & 404 Stealth**: SHA-256 digests are compared via `crypto.subtle.timingSafeEqual`. Unauthorized or non-`/mcp` requests receive a plain `404 Not Found`.
- **Origin / CORS Validation (MCP Streamable HTTP)**:
  - Requests without an `Origin` header (non-browser cloud agents / CLI clients) are allowed without `Access-Control-Allow-Origin`.
  - Requests with an `Origin` header are only allowed if listed in the allowlist (default: `https://wok.yuzhes.com`). Disallowed origins receive `403 Forbidden`. `Access-Control-Allow-Origin: *` is never returned.
- **Abuse Guards**:
  - Request body size is capped at **256 KiB** (`413 Payload Too Large`).
  - JSON-RPC array batches are rejected (`400 Bad Request`, aligned with MCP `2025-06-18`).
  - Upstream GitHub API errors are sanitized so raw upstream response bodies are never echoed back to clients.
- **Zero Static Traffic Cost**: `workers_dev: false`, `preview_urls: false`, and route `wok.yuzhes.com/mcp/*` ensure all static site requests on `wok.yuzhes.com/*` go straight to Cloudflare Pages without invoking the Worker.

## MCP Tools

| Tool | Description |
| :--- | :--- |
| `list_dishes` | List dishes (newest first) with optional `lang` (`zh`/`en`/`ja`), `category`, `tag`, `limit`. |
| `get_recipe` | Fetch `recipe.yaml` + localized Markdown; pass `servings` to dynamically scale ingredients. |
| `search_recipes` | Search across dish names (`zh`/`en`/`ja`), ingredients, notes, tags, category, and date. |
| `upsert_recipe` | Validate slug (`YYYY-MM-DD-<name>`), `recipe.yaml`, and required Markdown headings; dynamically compute scaled ingredient tables for `base_servings` across **all** existing locale `.md` files; sync `cooking-log.md`; and commit atomically to `main`. |
| `add_feedback` | Append dated cooking feedback (single locale or multilingual `entries`) and commit to `main`. |

## Deployment (Cloudflare Dashboard Git Integration)

Production deployments are managed automatically via **Cloudflare Git Integration** — no local `wrangler login` or manual CLI deploys are needed.

### 1. MCP Worker (`mcp-worker/`) — Cloudflare Workers Builds

In the Cloudflare Dashboard, go to **Workers & Pages → Create → Workers → Connect to Git** and select `bkmashiro/cooking-log`:

| Setting | Value |
| :--- | :--- |
| **Worker name** | `cooking-log-mcp` *(must match `name` in `mcp-worker/wrangler.jsonc`)* |
| **Production branch** | `main` |
| **Root directory** | `mcp-worker` |
| **Build command** | `npm ci && npm test && npm run typecheck` |
| **Deploy command** | `npx wrangler deploy` |
| **Watch paths** | `mcp-worker/**` *(prevents `dishes/**` commits from triggering Worker rebuilds)* |

#### Runtime Secrets (Required)

Configure runtime secrets in **Workers & Pages → cooking-log-mcp → Settings → Variables and Secrets** *(note: Workers Builds build-time secrets do NOT automatically become Worker runtime secrets)*:

- `MCP_TOKEN`: High-entropy secret, **at least 32 bytes** (generate with `openssl rand -hex 32`).
- `GITHUB_TOKEN`: Fine-grained GitHub PAT scoped to `bkmashiro/cooking-log` with **Contents: Read and write**.

> Never commit `MCP_TOKEN` or `GITHUB_TOKEN` to git, `wrangler.jsonc`, or public screenshots.

#### Recommended Edge Rate Limiting

In **Cloudflare Dashboard → Security → WAF → Rate limiting rules**, add a rule matching `URI Path starts with /mcp/` (for example, strict rate limit on `404` responses and a per-IP quota on `POST /mcp/*`) for edge-level brute-force protection.

### 2. Static Site (`site/`) — Cloudflare Pages Git Integration

In **Workers & Pages → Create → Pages → Connect to Git**, select `bkmashiro/cooking-log`:

| Setting | Value |
| :--- | :--- |
| **Production branch** | `main` |
| **Root directory** | `site` |
| **Build command** | `npm ci && npm run build` |
| **Build output directory** | `dist` |
| **Watch paths** | `site/**`, `dishes/**` |
| **Custom domain** | `wok.yuzhes.com` |

When Pages and the Worker share `wok.yuzhes.com`, the more specific Worker route `wok.yuzhes.com/mcp/*` takes precedence for MCP traffic while all other paths are served directly by Cloudflare Pages.

## Connecting a Cloud Agent

### Preferred: `Authorization: Bearer` Header

```json
{
  "mcpServers": {
    "cooking-log": {
      "type": "http",
      "url": "https://wok.yuzhes.com/mcp/",
      "headers": {
        "Authorization": "Bearer <MCP_TOKEN>"
      }
    }
  }
}
```

Smoke test with `curl`:

```bash
curl -sS -X POST "https://wok.yuzhes.com/mcp/" \
  -H "Authorization: Bearer ${MCP_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

### Compatibility: Path Token (for clients without custom header support)

```json
{
  "mcpServers": {
    "cooking-log": {
      "type": "http",
      "url": "https://wok.yuzhes.com/mcp/<MCP_TOKEN>"
    }
  }
}
```

Unauthorized requests always return `404 Not Found`:

```bash
curl -i -X POST "https://wok.yuzhes.com/mcp/wrong-token" -d '{}'
# HTTP/2 404
```

## Local Development & Testing

Local Wrangler commands are strictly for development and debugging (not production deployment):

```bash
cd mcp-worker
npm ci
npm test
npm run typecheck

# Copy .dev.vars.example to .dev.vars (gitignored) and fill in local test secrets
cp .dev.vars.example .dev.vars
npm run dev
```

## CI Workflows

- `.github/workflows/recipe-lint.yml`: Runs automatically on `pull_request` and `push` touching `dishes/**` (plus `workflow_dispatch`) as the repository-level quality gate.
- `.github/workflows/scale-recipes.yml`: Kept on manual `workflow_dispatch` as a fallback/backfill tool, since `upsert_recipe` updates scaled tables for all existing locales inline in the same commit.
