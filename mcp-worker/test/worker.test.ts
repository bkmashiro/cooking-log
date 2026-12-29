import { describe, expect, it } from 'vitest';
import { extractMcpToken, timingSafeTokenEqual, verifyRequestToken } from '../src/auth';
import type { CommitResult, FileCommitInput, GitHubClient } from '../src/github';
import { upsertCookingLogIndex } from '../src/indexSync';
import { handleMcpRequest } from '../src/mcp';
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

  it('returns 404 from worker fetch when token is wrong or missing', async () => {
    const env = {
      MCP_TOKEN: 'super-secret-high-entropy-token',
      GITHUB_TOKEN: 'ghp_dummy',
      GITHUB_OWNER: 'bkmashiro',
      GITHUB_REPO: 'cooking-log',
      GITHUB_BRANCH: 'main',
    };

    const wrongRes = await worker.fetch(
      new Request('https://wok.yuzhes.com/mcp/wrong-token', { method: 'POST', body: '{}' }),
      env,
    );
    expect(wrongRes.status).toBe(404);

    const staticRes = await worker.fetch(new Request('https://wok.yuzhes.com/zh/'), env);
    expect(staticRes.status).toBe(404);

    const okAuth = await verifyRequestToken(
      new Request('https://wok.yuzhes.com/mcp/super-secret-high-entropy-token'),
      env.MCP_TOKEN,
    );
    expect(okAuth).toBe(true);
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
});
