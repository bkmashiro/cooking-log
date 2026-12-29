import { describe, expect, it } from 'vitest';
import {
  extractBearerToken,
  extractMcpToken,
  isValidMcpTokenConfig,
  MIN_MCP_TOKEN_BYTES,
  timingSafeTokenEqual,
  verifyRequestToken,
} from '../src/auth';
import { GitHubApiError, type CommitResult, type FileCommitInput, type GitHubClient } from '../src/github';
import { upsertCookingLogIndex } from '../src/indexSync';
import { handleMcpRequest, MAX_REQUEST_BODY_BYTES } from '../src/mcp';
import {
  buildScaledTable,
  formatAmount,
  injectScaledTable,
  scaleIngredientsForServings,
  SENTINEL_END,
  SENTINEL_START,
} from '../src/scaling';
import { validateUpsertPayload } from '../src/validation';
import worker from '../src/index';

const SAMPLE_YAML = `dish:
  zh: 黑椒牛小排
  en: Black Pepper Short Ribs
  ja: 黒胡椒牛バラ肉
date: 2026-04-07
url_slug: 2026-04-07-black-pepper-short-ribs
base_servings: 2
category: meat
tags: [western, marinate]
ingredients:
  - name: { zh: 牛小排, en: Short Ribs, ja: 牛バラ肉 }
    amount: 500
    unit: g
    scale: linear
  - name: { zh: 蒜, en: Garlic, ja: ニンニク }
    amount: 3
    unit: { zh: 瓣, en: " cloves", ja: 片 }
    scale: discrete
    note: { zh: 切末, en: minced, ja: みじん切り }
  - name: { zh: 食用油, en: Cooking Oil, ja: サラダ油 }
    scale: to_taste
`;

const SAMPLE_ZH_MD = `# 黑椒牛小排

**日期：** 2026-04-07 | [English](en.md) | [日本語](ja.md)

---

## 做法

1. 牛小排擦干煎熟。

## 注意要点

- 锅要够热。

## 反馈

**2026-04-07**

- 味道不错。
`;

function createMockGitHub(initialFiles: Record<string, string>) {
  const files = new Map<string, string>(Object.entries(initialFiles));
  const commits: Array<{ message: string; files: FileCommitInput[] }> = [];

  const client: GitHubClient = {
    async listDishEntries() {
      const map = new Map<string, Set<string>>();
      for (const path of files.keys()) {
        if (!path.startsWith('dishes/')) continue;
        const parts = path.split('/');
        if (parts.length !== 3) continue;
        const [, slug, filename] = parts;
        if (!map.has(slug)) map.set(slug, new Set());
        map.get(slug)!.add(filename);
      }
      return map;
    },
    async batchGetFiles(paths: string[]) {
      const result = new Map<string, string>();
      for (const p of paths) {
        const content = files.get(p);
        if (content !== undefined) result.set(p, content);
      }
      return result;
    },
    async getFile(path: string) {
      return files.get(path) ?? null;
    },
    async commitFiles(commitFiles: FileCommitInput[], message: string): Promise<CommitResult> {
      commits.push({ message, files: commitFiles });
      for (const f of commitFiles) {
        files.set(f.path, f.content);
      }
      return {
        sha: 'abc1234567890',
        url: 'https://github.com/bkmashiro/cooking-log/commit/abc1234567890',
        files: commitFiles.map((f) => f.path),
      };
    },
  };

  return { client, files, commits };
}

describe('auth', () => {
  it('extracts token from /mcp/<token> with optional trailing slash', () => {
    expect(extractMcpToken('/mcp/secret-token-123')).toBe('secret-token-123');
    expect(extractMcpToken('/mcp/secret-token-123/')).toBe('secret-token-123');
    expect(extractMcpToken('/mcp/')).toBeNull();
    expect(extractMcpToken('/mcp/a/b')).toBeNull();
    expect(extractMcpToken('/zh/')).toBeNull();
  });

  it('compares tokens in constant time', async () => {
    expect(await timingSafeTokenEqual('tok_abc', 'tok_abc')).toBe(true);
    expect(await timingSafeTokenEqual('tok_abc', 'tok_abd')).toBe(false);
    expect(await timingSafeTokenEqual('short', 'much-longer-token')).toBe(false);
    expect(await timingSafeTokenEqual('', 'tok_abc')).toBe(false);
  });

  it('enforces minimum 32-byte MCP_TOKEN length and refuses service when too short', async () => {
    const shortToken = 'a'.repeat(MIN_MCP_TOKEN_BYTES - 1);
    const validToken = 'a'.repeat(MIN_MCP_TOKEN_BYTES);

    expect(isValidMcpTokenConfig(undefined)).toBe(false);
    expect(isValidMcpTokenConfig('')).toBe(false);
    expect(isValidMcpTokenConfig(shortToken)).toBe(false);
    expect(isValidMcpTokenConfig(validToken)).toBe(true);

    const shortEnv = {
      MCP_TOKEN: shortToken,
      GITHUB_TOKEN: 'ghp_dummy',
      GITHUB_OWNER: 'bkmashiro',
      GITHUB_REPO: 'cooking-log',
      GITHUB_BRANCH: 'main',
    };

    const resPath = await worker.fetch(
      new Request(`https://wok.yuzhes.com/mcp/${shortToken}`, {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
      shortEnv,
    );
    expect(resPath.status).toBe(404);

    const resBearer = await worker.fetch(
      new Request('https://wok.yuzhes.com/mcp/', {
        method: 'POST',
        headers: { Authorization: `Bearer ${shortToken}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
      shortEnv,
    );
    expect(resBearer.status).toBe(404);
  });

  it('supports Authorization: Bearer (preferred) and path token (compatibility) and returns 404 on mismatch', async () => {
    const validToken = 'super-secret-high-entropy-token-32bytes';
    const env = {
      MCP_TOKEN: validToken,
      GITHUB_TOKEN: 'ghp_dummy',
      GITHUB_OWNER: 'bkmashiro',
      GITHUB_REPO: 'cooking-log',
      GITHUB_BRANCH: 'main',
    };

    expect(
      extractBearerToken(
        new Request('https://wok.yuzhes.com/mcp/', {
          headers: { Authorization: `Bearer ${validToken}` },
        }),
      ),
    ).toBe(validToken);

    // Wrong path token -> 404
    const wrongRes = await worker.fetch(
      new Request('https://wok.yuzhes.com/mcp/wrong-token', { method: 'POST', body: '{}' }),
      env,
    );
    expect(wrongRes.status).toBe(404);

    // Non-/mcp path -> 404 even with valid Bearer header
    const staticRes = await worker.fetch(
      new Request('https://wok.yuzhes.com/zh/', {
        headers: { Authorization: `Bearer ${validToken}` },
      }),
      env,
    );
    expect(staticRes.status).toBe(404);

    // Valid path token -> authorized
    expect(
      await verifyRequestToken(
        new Request(`https://wok.yuzhes.com/mcp/${validToken}`),
        env.MCP_TOKEN,
      ),
    ).toBe(true);

    // Valid Bearer token on /mcp/ and /mcp/<unguessable-path> -> authorized
    expect(
      await verifyRequestToken(
        new Request('https://wok.yuzhes.com/mcp/', {
          headers: { Authorization: `Bearer ${validToken}` },
        }),
        env.MCP_TOKEN,
      ),
    ).toBe(true);
    expect(
      await verifyRequestToken(
        new Request('https://wok.yuzhes.com/mcp/unguessable-subpath', {
          headers: { Authorization: `Bearer ${validToken}` },
        }),
        env.MCP_TOKEN,
      ),
    ).toBe(true);

    // Invalid Bearer header must NOT fall back to path token
    expect(
      await verifyRequestToken(
        new Request(`https://wok.yuzhes.com/mcp/${validToken}`, {
          headers: { Authorization: 'Bearer wrong-token' },
        }),
        env.MCP_TOKEN,
      ),
    ).toBe(false);

    // End-to-end ping with Bearer token succeeds
    const pingRes = await worker.fetch(
      new Request('https://wok.yuzhes.com/mcp/', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${validToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
      env,
    );
    expect(pingRes.status).toBe(200);
  });
});

describe('scaling', () => {
  it('formats linear, discrete, to_taste, and fixed amounts accurately', () => {
    expect(formatAmount({ name: 'Beef', amount: 500, unit: 'g', scale: 'linear' }, 0.5, 'zh')).toBe(
      '250g',
    );
    expect(
      formatAmount({ name: 'Pepper', amount: 1, unit: { zh: '茶匙', en: ' tsp' }, scale: 'linear' }, 0.25, 'zh'),
    ).toBe('¼茶匙');
    expect(
      formatAmount({ name: 'Garlic', amount: 3, unit: { zh: '瓣', en: ' cloves' }, scale: 'discrete' }, 0.5, 'zh'),
    ).toBe('1½瓣');
    expect(
      formatAmount({ name: 'Onion', amount: 0.5, unit: '个', scale: 'discrete' }, 0.25, 'zh'),
    ).toBe('½个');
    expect(formatAmount({ name: 'Oil', scale: 'to_taste' }, 2, 'en')).toBe('to taste');
    expect(formatAmount({ name: 'Pan', amount: 1, unit: '个', scale: 'fixed' }, 2.5, 'zh')).toBe(
      '1个',
    );
  });

  it('builds and idempotently injects scaled table before first ## heading', () => {
    const table = buildScaledTable(
      [{ name: { zh: '牛小排', en: 'Short Ribs' }, amount: 500, unit: 'g', scale: 'linear' }],
      2,
      'zh',
      '2026-07-10',
    );
    expect(table).toContain(SENTINEL_START);
    expect(table).toContain(SENTINEL_END);
    expect(table).toContain('| **牛小排** | 125g | 250g | **500g** | 750g | 1000g | 1250g |');

    const injected = injectScaledTable(SAMPLE_ZH_MD, table);
    expect(injected.indexOf(SENTINEL_START)).toBeLessThan(injected.indexOf('## 做法'));

    const reinjected = injectScaledTable(injected, table);
    expect(reinjected).toBe(injected);
  });

  it('computes dynamic column headers for non-2 base_servings (1, 4, 12, 30)', () => {
    const ing = [{ name: { zh: '细砂糖', en: 'Sugar', ja: '砂糖' }, amount: 100, unit: 'g', scale: 'linear' as const }];

    const table4Zh = buildScaledTable(ing, 4, 'zh', '2026-07-10');
    expect(table4Zh).toContain('基础份量：4人份');
    expect(table4Zh).toContain(
      '| 食材 | ¼x<br/>(1人份) | ½x<br/>(2人份) | 1x<br/>(4人份✦) | 1½x<br/>(6人份) | 2x<br/>(8人份) | 2½x<br/>(10人份) |',
    );
    expect(table4Zh).not.toContain('2人份✦');

    const table12En = buildScaledTable(ing, 12, 'en', '2026-07-10');
    expect(table12En).toContain('base: 12 servings');
    expect(table12En).toContain(
      '| Ingredient | ¼x<br/>(3 servings) | ½x<br/>(6 servings) | 1x<br/>(12 servings✦) | 1½x<br/>(18 servings) | 2x<br/>(24 servings) | 2½x<br/>(30 servings) |',
    );

    const table30Zh = buildScaledTable(ing, 30, 'zh', '2026-07-10');
    expect(table30Zh).toContain('基础份量：30人份');
    expect(table30Zh).toContain(
      '| 食材 | ¼x<br/>(7.5人份) | ½x<br/>(15人份) | 1x<br/>(30人份✦) | 1½x<br/>(45人份) | 2x<br/>(60人份) | 2½x<br/>(75人份) |',
    );

    const table1En = buildScaledTable(ing, 1, 'en', '2026-07-10');
    expect(table1En).toContain('base: 1 serving');
    expect(table1En).toContain('1x<br/>(1 serving✦)');
    expect(table1En).toContain('1½x<br/>(1½ servings)');

    const table4Ja = buildScaledTable(ing, 4, 'ja', '2026-07-10');
    expect(table4Ja).toContain('1x<br/>(4人前✦)');
  });

  it('scales ingredients dynamically for arbitrary servings', () => {
    const scaled = scaleIngredientsForServings(
      [
        { name: { zh: '牛小排' }, amount: 500, unit: 'g', scale: 'linear' },
        { name: { zh: '蒜' }, amount: 3, unit: '瓣', scale: 'discrete' },
      ],
      2,
      4,
      'zh',
    );
    expect(scaled[0].amount).toBe('1000g');
    expect(scaled[1].amount).toBe('6瓣');
  });
});

describe('validation', () => {
  it('accepts valid payload and rejects invalid slug, yaml, and missing sections', () => {
    const valid = validateUpsertPayload({
      slug: '2026-04-07-黑椒牛小排',
      recipe_yaml: SAMPLE_YAML,
      markdown: { zh: SAMPLE_ZH_MD },
    });
    expect(valid.valid).toBe(true);
    expect(valid.errors).toEqual([]);

    const invalid = validateUpsertPayload({
      slug: '../bad-slug',
      recipe_yaml: 'dish: ""\ningredients: []',
      markdown: {
        zh: '# 标题\n## 做法\n1. 炒',
        en: '# Title\n## Method\n1. Cook',
      },
    });
    expect(invalid.valid).toBe(false);
    expect(invalid.errors.some((e) => e.includes('YYYY-MM-DD'))).toBe(true);
    expect(invalid.errors.some((e) => e.includes('## 注意要点'))).toBe(true);
    expect(invalid.errors.some((e) => e.includes('## Key Tips'))).toBe(true);
  });
});

describe('cooking-log.md index sync', () => {
  it('inserts new dish sorted by date desc and updates existing dish in place', () => {
    const existing = `# 🍳 每日做菜记录 / Cooking Log / 料理記録

## 目录 / Index

| 日期 Date | 中文 | English | 日本語 |
|-----------|------|---------|--------|
| 2026-04-07 | [黑椒牛小排](dishes/2026-04-07-黑椒牛小排/zh.md) | [Black Pepper Short Ribs](dishes/2026-04-07-黑椒牛小排/en.md) | [黒胡椒牛バラ肉](dishes/2026-04-07-黑椒牛小排/ja.md) |

---

*由奇尔沙治自动记录 📝*
`;
    const updated = upsertCookingLogIndex(
      existing,
      '2026-07-10-红烧肉',
      {
        dish: { zh: '红烧肉', en: 'Braised Pork Belly', ja: '豚の角煮' },
        date: '2026-07-10',
        ingredients: [],
      },
      new Set(['zh', 'en']),
    );
    const lines = updated.split('\n');
    const row1 = lines.find((l) => l.includes('2026-07-10-红烧肉'))!;
    const row2 = lines.find((l) => l.includes('2026-04-07-黑椒牛小排'))!;
    expect(row1).toContain('| 2026-07-10 | [红烧肉](dishes/2026-07-10-红烧肉/zh.md) | [Braised Pork Belly](dishes/2026-07-10-红烧肉/en.md) | — |');
    expect(lines.indexOf(row1)).toBeLessThan(lines.indexOf(row2));
  });
});

describe('MCP Streamable HTTP protocol & tools', () => {
  async function callMcp(gh: GitHubClient, payload: unknown): Promise<{ status: number; json: any }> {
    const req = new Request('https://wok.yuzhes.com/mcp/tok', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const res = await handleMcpRequest(req, gh);
    return { status: res.status, json: res.status === 200 ? await res.json() : null };
  }

  it('handles initialize, tools/list, list_dishes, get_recipe, search_recipes, upsert_recipe, add_feedback', async () => {
    const mock = createMockGitHub({
      'dishes/2026-04-07-黑椒牛小排/recipe.yaml': SAMPLE_YAML,
      'dishes/2026-04-07-黑椒牛小排/zh.md': SAMPLE_ZH_MD,
      'cooking-log.md': `| 日期 Date | 中文 | English | 日本語 |\n|-----------|------|---------|--------|\n| 2026-04-07 | [黑椒牛小排](dishes/2026-04-07-黑椒牛小排/zh.md) | — | — |\n`,
    });

    // initialize
    const init = await callMcp(mock.client, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' },
    });
    expect(init.status).toBe(200);
    expect(init.json.result.serverInfo.name).toBe('cooking-log-mcp');

    // tools/list
    const listTools = await callMcp(mock.client, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    expect(listTools.json.result.tools.map((t: { name: string }) => t.name)).toEqual([
      'list_dishes',
      'get_recipe',
      'search_recipes',
      'upsert_recipe',
      'add_feedback',
    ]);

    // list_dishes
    const listDishes = await callMcp(mock.client, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'list_dishes', arguments: { lang: 'en', category: 'meat' } },
    });
    const listData = JSON.parse(listDishes.json.result.content[0].text);
    expect(listData.total).toBe(1);
    expect(listData.dishes[0].name).toBe('Black Pepper Short Ribs');

    // get_recipe with dynamic servings scaling
    const getRecipe = await callMcp(mock.client, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'get_recipe',
        arguments: { slug: '2026-04-07-black-pepper-short-ribs', lang: 'zh', servings: 4 },
      },
    });
    const recipeData = JSON.parse(getRecipe.json.result.content[0].text);
    expect(recipeData.servings).toBe(4);
    expect(recipeData.scaled_ingredients[0].amount).toBe('1000g');

    // search_recipes by ingredient
    const search = await callMcp(mock.client, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'search_recipes', arguments: { query: 'garlic' } },
    });
    const searchData = JSON.parse(search.json.result.content[0].text);
    expect(searchData.total).toBe(1);

    // upsert_recipe invalid -> returns isError without committing
    const badUpsert = await callMcp(mock.client, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'upsert_recipe',
        arguments: {
          slug: 'bad-name',
          recipe_yaml: SAMPLE_YAML,
          zh_md: '# Missing sections',
        },
      },
    });
    expect(badUpsert.json.result.isError).toBe(true);
    expect(mock.commits.length).toBe(0);

    // upsert_recipe valid -> auto-scales table + updates cooking-log.md in 1 commit
    const goodUpsert = await callMcp(mock.client, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'upsert_recipe',
        arguments: {
          slug: '2026-07-10-黑椒牛小排2',
          recipe_yaml: SAMPLE_YAML.replace('2026-04-07', '2026-07-10'),
          zh_md: SAMPLE_ZH_MD,
        },
      },
    });
    expect(goodUpsert.json.result.isError).toBeUndefined();
    expect(mock.commits.length).toBe(1);
    expect(mock.files.get('dishes/2026-07-10-黑椒牛小排2/zh.md')).toContain(SENTINEL_START);
    expect(mock.files.get('cooking-log.md')).toContain('2026-07-10-黑椒牛小排2');

    // add_feedback -> appends dated entry & commits
    const feedback = await callMcp(mock.client, {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'add_feedback',
        arguments: {
          slug: '2026-04-07-黑椒牛小排',
          lang: 'zh',
          date: '2026-07-11',
          title: '二次复盘',
          feedback: '加一点红酒收汁更香',
        },
      },
    });
    expect(feedback.json.result.isError).toBeUndefined();
    expect(mock.commits.length).toBe(2);
    expect(mock.files.get('dishes/2026-04-07-黑椒牛小排/zh.md')).toContain('**2026-07-11 二次复盘**');
    expect(mock.files.get('dishes/2026-04-07-黑椒牛小排/zh.md')).toContain('- 加一点红酒收汁更香');
  });

  it('validates Origin header and omits wildcard CORS', async () => {
    const mock = createMockGitHub({});
    const pingBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });

    // No Origin (cloud agent) -> allowed, no Access-Control-Allow-Origin header
    const noOriginRes = await handleMcpRequest(
      new Request('https://wok.yuzhes.com/mcp/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: pingBody,
      }),
      mock.client,
    );
    expect(noOriginRes.status).toBe(200);
    expect(noOriginRes.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(noOriginRes.headers.get('Vary')).toBe('Origin');

    // Allowed Origin -> 200 with exact Origin echoed
    const allowedRes = await handleMcpRequest(
      new Request('https://wok.yuzhes.com/mcp/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://wok.yuzhes.com',
        },
        body: pingBody,
      }),
      mock.client,
    );
    expect(allowedRes.status).toBe(200);
    expect(allowedRes.headers.get('Access-Control-Allow-Origin')).toBe('https://wok.yuzhes.com');
    expect(allowedRes.headers.get('Vary')).toBe('Origin');

    // Disallowed Origin -> 403 without Access-Control-Allow-Origin
    const evilRes = await handleMcpRequest(
      new Request('https://wok.yuzhes.com/mcp/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
        },
        body: pingBody,
      }),
      mock.client,
    );
    expect(evilRes.status).toBe(403);
    expect(evilRes.headers.get('Access-Control-Allow-Origin')).toBeNull();

    // Origin: null -> 403
    const nullOriginRes = await handleMcpRequest(
      new Request('https://wok.yuzhes.com/mcp/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'null',
        },
        body: pingBody,
      }),
      mock.client,
    );
    expect(nullOriginRes.status).toBe(403);

    // OPTIONS preflight via worker.fetch: allowed Origin -> 204; disallowed Origin -> 404
    const env = {
      MCP_TOKEN: 'super-secret-high-entropy-token-32bytes',
      GITHUB_TOKEN: 'ghp_dummy',
      GITHUB_OWNER: 'bkmashiro',
      GITHUB_REPO: 'cooking-log',
      GITHUB_BRANCH: 'main',
    };
    const allowedPreflight = await worker.fetch(
      new Request('https://wok.yuzhes.com/mcp/', {
        method: 'OPTIONS',
        headers: { Origin: 'https://wok.yuzhes.com' },
      }),
      env,
    );
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get('Access-Control-Allow-Origin')).toBe('https://wok.yuzhes.com');
    expect(allowedPreflight.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');

    const evilPreflight = await worker.fetch(
      new Request('https://wok.yuzhes.com/mcp/', {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      }),
      env,
    );
    expect(evilPreflight.status).toBe(404);
  });

  it('rejects oversized bodies (>256 KiB), rejects JSON-RPC array batches, and sanitizes GitHub errors', async () => {
    const mock = createMockGitHub({});

    // Oversized body -> 413
    const hugePayload = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'ping',
      params: { pad: 'x'.repeat(MAX_REQUEST_BODY_BYTES + 100) },
    });
    const tooLargeRes = await handleMcpRequest(
      new Request('https://wok.yuzhes.com/mcp/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: hugePayload,
      }),
      mock.client,
    );
    expect(tooLargeRes.status).toBe(413);

    // JSON-RPC array batch -> 400 (MCP 2025-06-18)
    const batchRes = await handleMcpRequest(
      new Request('https://wok.yuzhes.com/mcp/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([
          { jsonrpc: '2.0', id: 1, method: 'ping' },
          { jsonrpc: '2.0', id: 2, method: 'ping' },
        ]),
      }),
      mock.client,
    );
    expect(batchRes.status).toBe(400);

    // Sanitized upstream GitHubApiError
    const failingClient: GitHubClient = {
      ...mock.client,
      async listDishEntries() {
        throw new GitHubApiError(502, 'Upstream GitHub API request failed (HTTP 502).');
      },
    };
    const errRes = await callMcp(failingClient, {
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'list_dishes', arguments: {} },
    });
    expect(errRes.status).toBe(200);
    expect(errRes.json.result.isError).toBe(true);
    expect(errRes.json.result.content[0].text).toBe(
      'Tool execution failed: Upstream GitHub API error (HTTP 502)',
    );
  });

  it('re-injects scaled tables into all untouched existing locale files when upsert_recipe updates recipe.yaml', async () => {
    const oldEnTable = buildScaledTable(
      [{ name: { zh: '牛小排', en: 'Short Ribs', ja: '牛バラ肉' }, amount: 500, unit: 'g', scale: 'linear' }],
      2,
      'en',
      '2026-04-07',
    );
    const oldJaTable = buildScaledTable(
      [{ name: { zh: '牛小排', en: 'Short Ribs', ja: '牛バラ肉' }, amount: 500, unit: 'g', scale: 'linear' }],
      2,
      'ja',
      '2026-04-07',
    );

    const existingEnMd = injectScaledTable(
      `# Black Pepper Short Ribs\n\n## Method\n\n1. Sear the ribs.\n\n## Key Tips\n\n- Keep the pan hot.\n\n## Feedback\n\n- Great!\n`,
      oldEnTable,
    );
    const existingJaMd = injectScaledTable(
      `# 黒胡椒牛バラ肉\n\n## 作り方\n\n1. 牛肉を焼く。\n\n## ポイント\n\n- 強火で焼く。\n\n## フィードバック\n\n- 美味しい！\n`,
      oldJaTable,
    );

    const mock = createMockGitHub({
      'dishes/2026-04-07-黑椒牛小排/recipe.yaml': SAMPLE_YAML,
      'dishes/2026-04-07-黑椒牛小排/zh.md': SAMPLE_ZH_MD,
      'dishes/2026-04-07-黑椒牛小排/en.md': existingEnMd,
      'dishes/2026-04-07-黑椒牛小排/ja.md': existingJaMd,
      'cooking-log.md': `| 日期 Date | 中文 | English | 日本語 |\n|-----------|------|---------|--------|\n| 2026-04-07 | [黑椒牛小排](dishes/2026-04-07-黑椒牛小排/zh.md) | [Black Pepper Short Ribs](dishes/2026-04-07-黑椒牛小排/en.md) | [黒胡椒牛バラ肉](dishes/2026-04-07-黑椒牛小排/ja.md) |\n`,
    });

    const updatedYaml = SAMPLE_YAML.replace('amount: 500', 'amount: 600');
    const res = await callMcp(mock.client, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'upsert_recipe',
        arguments: {
          slug: '2026-04-07-黑椒牛小排',
          recipe_yaml: updatedYaml,
          zh_md: SAMPLE_ZH_MD,
        },
      },
    });

    expect(res.json.result.isError).toBeUndefined();
    const data = JSON.parse(res.json.result.content[0].text);
    expect(data.locales_written).toEqual(['zh']);
    expect(data.locales_rescaled).toEqual(['en', 'ja']);
    expect(data.files_committed).toEqual([
      'dishes/2026-04-07-黑椒牛小排/recipe.yaml',
      'dishes/2026-04-07-黑椒牛小排/zh.md',
      'dishes/2026-04-07-黑椒牛小排/en.md',
      'dishes/2026-04-07-黑椒牛小排/ja.md',
      'cooking-log.md',
    ]);

    const newEn = mock.files.get('dishes/2026-04-07-黑椒牛小排/en.md')!;
    const newJa = mock.files.get('dishes/2026-04-07-黑椒牛小排/ja.md')!;
    expect(newEn).toContain('**600g**');
    expect(newEn).not.toContain('**500g**');
    expect(newEn).toContain('1. Sear the ribs.');
    expect(newJa).toContain('**600g**');
    expect(newJa).not.toContain('**500g**');
    expect(newJa).toContain('1. 牛肉を焼く。');
  });
});
