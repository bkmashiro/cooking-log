# Cooking Log Remote MCP Worker

Cloudflare Worker exposing a stateless **Streamable HTTP MCP** server for `bkmashiro/cooking-log`.

- Mounted at `https://wok.yuzhes.com/mcp/<MCP_TOKEN>`
- `workers_dev: false` and `preview_urls: false` — only reachable through the custom route
- Route pattern `wok.yuzhes.com/mcp/*` ensures all static site requests on `wok.yuzhes.com/*` bypass the Worker completely (zero Worker invocations / zero cost)
- Constant-time SHA-256 token verification; unauthorized or mismatched paths return plain `404 Not Found`
- Built-in recipe validation, ingredient scaling table generation, `cooking-log.md` index sync, and atomic multi-file Git Data API commits to `main` (1 commit = 1 Pages build)

## MCP Tools

| Tool | Description |
| :--- | :--- |
| `list_dishes` | List dishes (newest first) with optional `lang` (`zh`/`en`/`ja`), `category`, `tag`, `limit`. |
| `get_recipe` | Fetch `recipe.yaml` + localized Markdown; pass `servings` to dynamically scale ingredients. |
| `search_recipes` | Search across dish names (`zh`/`en`/`ja`), ingredients, notes, tags, category, and date. |
| `upsert_recipe` | Validate slug (`YYYY-MM-DD-<name>`), `recipe.yaml`, and required Markdown headings (`## 做法`/`## 注意要点`/`## 反馈`, `## Method`/`## Key Tips`/`## Feedback`, `## 作り方`/`## ポイント`/`## フィードバック`), generate scaled tables, sync `cooking-log.md`, and commit atomically to `main`. |
| `add_feedback` | Append dated cooking feedback (single locale or multilingual `entries`) and commit to `main`. |

## Deployment

### 1. Authenticate Wrangler

```bash
cd mcp-worker
npm install
npx wrangler login
```

### 2. Configure Secrets

Generate a high-entropy `MCP_TOKEN` (e.g. 32 bytes hex/base64url) and store both secrets in Cloudflare Workers (**never commit tokens to git or `wrangler.jsonc`**):

```bash
# Generate and upload MCP_TOKEN (save the printed value in your password manager)
openssl rand -hex 32 | tee /dev/tty | npx wrangler secret put MCP_TOKEN

# Upload Fine-grained GitHub PAT (Contents: Read and write on bkmashiro/cooking-log)
npx wrangler secret put GITHUB_TOKEN
# Or pipe directly from a local file without printing it:
# tr -d '\r\n' < /path/to/github-pat.txt | npx wrangler secret put GITHUB_TOKEN
```

### 3. Route Binding & Deploy

`wrangler.jsonc` already binds the narrow route:

```jsonc
"workers_dev": false,
"preview_urls": false,
"routes": [
  {
    "pattern": "wok.yuzhes.com/mcp/*",
    "zone_name": "yuzhes.com"
  }
]
```

> If you prefer binding the exact secret path in the Cloudflare Dashboard instead of `wok.yuzhes.com/mcp/*`, remove `routes` from `wrangler.jsonc` and add a Custom Route `wok.yuzhes.com/mcp/<MCP_TOKEN>` in **Workers & Pages → cooking-log-mcp → Settings → Domains & Routes**. The Worker still enforces `MCP_TOKEN` verification internally.

Deploy:

```bash
npm run deploy
```

### 4. Local Development & Testing

```bash
# Run unit & protocol tests
npm test

# Type-check
npm run typecheck

# Local dev (put secrets in gitignored .dev.vars, never commit it)
# MCP_TOKEN=local-dev-token
# GITHUB_TOKEN=github_pat_...
npm run dev
```

## Connecting a Cloud Agent

Point any MCP client that supports **Streamable HTTP** to:

```text
https://wok.yuzhes.com/mcp/<MCP_TOKEN>
```

Example MCP client JSON config:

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

Quick smoke test with `curl`:

```bash
curl -sS -X POST "https://wok.yuzhes.com/mcp/<MCP_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Unauthorized requests return `404`:

```bash
curl -i -X POST "https://wok.yuzhes.com/mcp/wrong-token" -d '{}'
# HTTP/2 404
```

## CI Workflows Note

Because `upsert_recipe` validates recipes and generates scaled ingredient tables inline before committing, `.github/workflows/recipe-lint.yml` and `.github/workflows/scale-recipes.yml` have been switched to manual `workflow_dispatch` triggers as fallback tools (avoiding duplicate CI runs and extra auto-scale commits).
