import yaml from 'js-yaml';
import {
  extractLocalesFromFiles,
  type FileCommitInput,
  type GitHubClient,
} from './github';
import { upsertCookingLogIndex } from './indexSync';
import {
  buildScaledTable,
  injectScaledTable,
  loc,
  scaleIngredientsForServings,
} from './scaling';
import { LOCALES, type DishSummary, type Locale, type RecipeYaml } from './types';
import { REQUIRED_SECTIONS, validateUpsertPayload } from './validation';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export const TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: 'list_dishes',
    description:
      'List all dishes in bkmashiro/cooking-log, sorted newest first. Supports filtering by category/tag and choosing display language (zh/en/ja).',
    inputSchema: {
      type: 'object',
      properties: {
        lang: {
          type: 'string',
          enum: ['zh', 'en', 'ja'],
          default: 'zh',
          description: 'Preferred display language for dish names.',
        },
        category: {
          type: 'string',
          description: 'Optional category key filter (e.g. meat, seafood, vegetables, dessert).',
        },
        tag: {
          type: 'string',
          description: 'Optional tag filter (e.g. quick, sichuan, cantonese, western).',
        },
        limit: {
          type: 'number',
          minimum: 1,
          maximum: 200,
          description: 'Optional maximum number of dishes to return.',
        },
      },
    },
  },
  {
    name: 'get_recipe',
    description:
      'Get a dish recipe.yaml and localized Markdown (zh/en/ja). Optionally dynamically scales ingredients to a requested number of servings.',
    inputSchema: {
      type: 'object',
      required: ['slug'],
      properties: {
        slug: {
          type: 'string',
          description:
            'Dish directory slug (e.g. 2026-04-07-黑椒牛小排) or url_slug (e.g. 2026-04-07-black-pepper-short-ribs).',
        },
        lang: {
          type: 'string',
          enum: ['zh', 'en', 'ja'],
          default: 'zh',
          description: 'Language of the Markdown prose and scaled ingredient names.',
        },
        servings: {
          type: 'number',
          exclusiveMinimum: 0,
          description: 'Optional target servings to dynamically scale all ingredients.',
        },
      },
    },
  },
  {
    name: 'search_recipes',
    description:
      'Search dishes by dish name (zh/en/ja), ingredient names/notes, category, tags, or date.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: {
          type: 'string',
          minLength: 1,
          description: 'Search keyword(s) matching dish name, ingredients, tags, or category.',
        },
        lang: {
          type: 'string',
          enum: ['zh', 'en', 'ja'],
          default: 'zh',
          description: 'Preferred display language for returned results.',
        },
        category: {
          type: 'string',
          description: 'Optional category filter.',
        },
        tag: {
          type: 'string',
          description: 'Optional tag filter.',
        },
        limit: {
          type: 'number',
          minimum: 1,
          maximum: 100,
          default: 20,
          description: 'Maximum number of matching dishes to return.',
        },
      },
    },
  },
  {
    name: 'upsert_recipe',
    description:
      'Create or update a recipe (recipe.yaml + zh/en/ja markdown). Validates directory slug, YAML schema, and required section headings; auto-generates scaled ingredient tables; syncs cooking-log.md; and commits all files in a single atomic commit to main.',
    inputSchema: {
      type: 'object',
      required: ['slug', 'recipe_yaml'],
      properties: {
        slug: {
          type: 'string',
          description: 'Dish directory name following YYYY-MM-DD-<name> (e.g. 2026-07-10-红烧肉).',
        },
        recipe_yaml: {
          type: 'string',
          description: 'Full contents of recipe.yaml.',
        },
        zh_md: {
          type: 'string',
          description: 'Chinese recipe Markdown (must include ## 做法, ## 注意要点, ## 反馈).',
        },
        en_md: {
          type: 'string',
          description: 'English recipe Markdown (must include ## Method, ## Key Tips, ## Feedback).',
        },
        ja_md: {
          type: 'string',
          description: 'Japanese recipe Markdown (must include ## 作り方, ## ポイント, ## フィードバック).',
        },
        commit_message: {
          type: 'string',
          description: 'Optional custom git commit message.',
        },
      },
    },
  },
  {
    name: 'add_feedback',
    description:
      'Append dated cooking feedback to a dish markdown file (or multiple locales at once) and commit directly to main.',
    inputSchema: {
      type: 'object',
      required: ['slug'],
      properties: {
        slug: {
          type: 'string',
          description: 'Dish directory slug or url_slug.',
        },
        lang: {
          type: 'string',
          enum: ['zh', 'en', 'ja'],
          default: 'zh',
          description: 'Target locale file when passing `feedback`.',
        },
        feedback: {
          type: 'string',
          description: 'Feedback text or markdown bullet points to append.',
        },
        entries: {
          type: 'object',
          description:
            'Optional map of locale -> feedback text to update multiple languages in a single commit.',
          properties: {
            zh: { type: 'string' },
            en: { type: 'string' },
            ja: { type: 'string' },
          },
        },
        date: {
          type: 'string',
          description: 'Optional feedback date in YYYY-MM-DD format (defaults to today UTC).',
        },
        title: {
          type: 'string',
          description: 'Optional short title next to the date (e.g. "二次复盘" or "Second attempt").',
        },
      },
    },
  },
];

function ok(data: unknown): McpToolResult {
  return {
    content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }],
  };
}

function fail(message: string): McpToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
  };
}

function parseLocale(val: unknown, fallback: Locale = 'zh'): Locale {
  if (val === 'zh' || val === 'en' || val === 'ja') return val;
  return fallback;
}

function parseRecipeSafe(raw: string): RecipeYaml | null {
  try {
    const parsed = yaml.load(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const dateVal = parsed.date instanceof Date
      ? parsed.date.toISOString().slice(0, 10)
      : String(parsed.date ?? '');
    return {
      ...(parsed as unknown as RecipeYaml),
      date: dateVal,
    };
  } catch {
    return null;
  }
}

interface LoadedDish {
  slug: string;
  recipe: RecipeYaml;
  locales: Locale[];
}

async function loadAllDishes(gh: GitHubClient): Promise<LoadedDish[]> {
  const entries = await gh.listDishEntries();
  const slugsWithYaml: string[] = [];
  for (const [slug, files] of entries.entries()) {
    if (files.has('recipe.yaml')) slugsWithYaml.push(slug);
  }
  slugsWithYaml.sort((a, b) => b.localeCompare(a));

  const yamlPaths = slugsWithYaml.map((s) => `dishes/${s}/recipe.yaml`);
  const yamlContents = await gh.batchGetFiles(yamlPaths);

  const dishes: LoadedDish[] = [];
  for (const slug of slugsWithYaml) {
    const raw = yamlContents.get(`dishes/${slug}/recipe.yaml`);
    if (!raw) continue;
    const recipe = parseRecipeSafe(raw);
    if (!recipe) continue;
    const files = entries.get(slug) ?? new Set<string>();
    dishes.push({
      slug,
      recipe,
      locales: extractLocalesFromFiles(files),
    });
  }
  return dishes;
}

function toDishSummary(dish: LoadedDish, lang: Locale): DishSummary {
  const names: Partial<Record<Locale, string>> = {};
  for (const l of LOCALES) {
    const n = loc(dish.recipe.dish, l);
    if (n) names[l] = n;
  }
  return {
    slug: dish.slug,
    url_slug: dish.recipe.url_slug || dish.slug,
    date: dish.recipe.date || dish.slug.slice(0, 10),
    name: loc(dish.recipe.dish, lang),
    names,
    category: dish.recipe.category,
    tags: dish.recipe.tags ?? [],
    base_servings: dish.recipe.base_servings ?? 2,
    locales: dish.locales,
    ingredient_count: dish.recipe.ingredients?.length ?? 0,
  };
}

async function resolveDishSlug(
  gh: GitHubClient,
  slugOrUrlSlug: string,
): Promise<{ slug: string; files: Set<string> } | null> {
  const entries = await gh.listDishEntries();
  const direct = entries.get(slugOrUrlSlug);
  if (direct) {
    return { slug: slugOrUrlSlug, files: direct };
  }

  // Fallback: look up by url_slug across recipe.yaml files
  const slugs = Array.from(entries.keys()).filter((s) => entries.get(s)?.has('recipe.yaml'));
  const yamlContents = await gh.batchGetFiles(slugs.map((s) => `dishes/${s}/recipe.yaml`));
  for (const slug of slugs) {
    const raw = yamlContents.get(`dishes/${slug}/recipe.yaml`);
    if (!raw) continue;
    const parsed = parseRecipeSafe(raw);
    if (parsed?.url_slug === slugOrUrlSlug) {
      return { slug, files: entries.get(slug)! };
    }
  }
  return null;
}

function appendFeedbackToMarkdown(
  markdown: string,
  locale: Locale,
  dateStr: string,
  feedback: string,
  title?: string,
): string {
  const heading = REQUIRED_SECTIONS[locale][2]; // ## 反馈 / ## Feedback / ## フィードバック
  const headerLine = title ? `**${dateStr} ${title}**` : `**${dateStr}**`;
  const normalizedFeedback = feedback.trim();
  const formattedBody = normalizedFeedback
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return '';
      return /^[-*•]\s/.test(trimmed) ? trimmed : `- ${trimmed}`;
    })
    .join('\n');

  const block = `\n\n${headerLine}\n\n${formattedBody}\n`;

  if (markdown.includes(heading)) {
    return `${markdown.trimEnd()}${block}`;
  }
  return `${markdown.trimEnd()}\n\n---\n\n${heading}${block}`;
}

export async function handleToolCall(
  name: string,
  args: Record<string, unknown> | undefined,
  gh: GitHubClient,
): Promise<McpToolResult> {
  const input = args ?? {};

  switch (name) {
    case 'list_dishes': {
      const lang = parseLocale(input.lang);
      const category = typeof input.category === 'string' ? input.category.trim().toLowerCase() : '';
      const tag = typeof input.tag === 'string' ? input.tag.trim().toLowerCase() : '';
      const limit = typeof input.limit === 'number' && input.limit > 0 ? Math.floor(input.limit) : undefined;

      const all = await loadAllDishes(gh);
      let filtered = all;
      if (category) {
        filtered = filtered.filter((d) => (d.recipe.category ?? '').toLowerCase() === category);
      }
      if (tag) {
        filtered = filtered.filter((d) =>
          (d.recipe.tags ?? []).some((t) => t.toLowerCase() === tag),
        );
      }

      const total = filtered.length;
      if (limit) filtered = filtered.slice(0, limit);

      return ok({
        total,
        returned: filtered.length,
        lang,
        dishes: filtered.map((d) => toDishSummary(d, lang)),
      });
    }

    case 'get_recipe': {
      const rawSlug = typeof input.slug === 'string' ? input.slug.trim() : '';
      if (!rawSlug) return fail('Parameter "slug" is required.');
      const lang = parseLocale(input.lang);
      const requestedServings =
        typeof input.servings === 'number' && Number.isFinite(input.servings) && input.servings > 0
          ? input.servings
          : undefined;

      const resolved = await resolveDishSlug(gh, rawSlug);
      if (!resolved) {
        return fail(`Dish "${rawSlug}" not found.`);
      }

      const { slug, files } = resolved;
      const availableLocales = extractLocalesFromFiles(files);
      const targetLocale: Locale = files.has(`${lang}.md`)
        ? lang
        : availableLocales[0] ?? 'zh';

      const paths = [`dishes/${slug}/recipe.yaml`];
      if (files.has(`${targetLocale}.md`)) {
        paths.push(`dishes/${slug}/${targetLocale}.md`);
      }

      const fetched = await gh.batchGetFiles(paths);
      const rawYaml = fetched.get(`dishes/${slug}/recipe.yaml`);
      if (!rawYaml) {
        return fail(`dishes/${slug}/recipe.yaml could not be read.`);
      }

      const recipe = parseRecipeSafe(rawYaml);
      if (!recipe) {
        return fail(`dishes/${slug}/recipe.yaml is not valid YAML.`);
      }

      const baseServings = recipe.base_servings ?? 2;
      const effectiveServings = requestedServings ?? baseServings;
      const scaledIngredients = scaleIngredientsForServings(
        recipe.ingredients ?? [],
        baseServings,
        effectiveServings,
        targetLocale,
      );

      return ok({
        slug,
        url_slug: recipe.url_slug || slug,
        lang: targetLocale,
        available_locales: availableLocales,
        base_servings: baseServings,
        servings: effectiveServings,
        scaled_ingredients: scaledIngredients,
        recipe,
        recipe_yaml: rawYaml,
        markdown: fetched.get(`dishes/${slug}/${targetLocale}.md`) ?? '',
      });
    }

    case 'search_recipes': {
      const query = typeof input.query === 'string' ? input.query.trim() : '';
      if (!query) return fail('Parameter "query" must be a non-empty string.');
      const lang = parseLocale(input.lang);
      const category = typeof input.category === 'string' ? input.category.trim().toLowerCase() : '';
      const tag = typeof input.tag === 'string' ? input.tag.trim().toLowerCase() : '';
      const limit = typeof input.limit === 'number' && input.limit > 0 ? Math.floor(input.limit) : 20;

      const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      const all = await loadAllDishes(gh);

      const matches = all.filter((d) => {
        if (category && (d.recipe.category ?? '').toLowerCase() !== category) return false;
        if (tag && !(d.recipe.tags ?? []).some((t) => t.toLowerCase() === tag)) return false;

        const haystackParts: string[] = [
          d.slug,
          d.recipe.url_slug ?? '',
          d.recipe.date ?? '',
          d.recipe.category ?? '',
          ...(d.recipe.tags ?? []),
          ...LOCALES.map((l) => loc(d.recipe.dish, l)),
        ];
        for (const ing of d.recipe.ingredients ?? []) {
          for (const l of LOCALES) {
            haystackParts.push(loc(ing.name, l));
            if (ing.note) haystackParts.push(loc(ing.note, l));
          }
        }
        const haystack = haystackParts.join(' ').toLowerCase();
        return terms.every((term) => haystack.includes(term));
      });

      return ok({
        query,
        total: matches.length,
        returned: Math.min(matches.length, limit),
        dishes: matches.slice(0, limit).map((d) => toDishSummary(d, lang)),
      });
    }

    case 'upsert_recipe': {
      const slug = typeof input.slug === 'string' ? input.slug.trim() : '';
      const recipeYaml = typeof input.recipe_yaml === 'string' ? input.recipe_yaml : '';
      const markdownMap: Partial<Record<Locale, string>> = {};
      if (typeof input.zh_md === 'string') markdownMap.zh = input.zh_md;
      if (typeof input.en_md === 'string') markdownMap.en = input.en_md;
      if (typeof input.ja_md === 'string') markdownMap.ja = input.ja_md;

      const validation = validateUpsertPayload({
        slug,
        recipe_yaml: recipeYaml,
        markdown: markdownMap,
      });

      if (!validation.valid || !validation.parsedRecipe) {
        return fail(
          `Validation failed for "${slug || '(missing slug)'}":\n- ${validation.errors.join('\n- ')}`,
        );
      }

      const recipe = validation.parsedRecipe;
      const baseServings = recipe.base_servings ?? 2;
      const todayIso = new Date().toISOString().slice(0, 10);

      // Check existing dish files + cooking-log.md so we preserve untouched locales in the index
      const [entries, existingIndex] = await Promise.all([
        gh.listDishEntries(),
        gh.getFile('cooking-log.md'),
      ]);
      const existingFiles = entries.get(slug);
      const isUpdate = Boolean(existingFiles && existingFiles.size > 0);

      const availableLocales = new Set<Locale>(
        existingFiles ? extractLocalesFromFiles(existingFiles) : [],
      );

      // Re-inject scaled tables into all existing untouched locale files so no
      // language is left with stale ingredient quantities after a recipe.yaml update.
      const untouchedLocales = LOCALES.filter(
        (l) => markdownMap[l] === undefined && existingFiles?.has(`${l}.md`),
      );
      const untouchedContents =
        untouchedLocales.length > 0
          ? await gh.batchGetFiles(untouchedLocales.map((l) => `dishes/${slug}/${l}.md`))
          : new Map<string, string>();

      const filesToCommit: FileCommitInput[] = [
        {
          path: `dishes/${slug}/recipe.yaml`,
          content: recipeYaml.endsWith('\n') ? recipeYaml : `${recipeYaml}\n`,
        },
      ];

      const rescaledLocales: Locale[] = [];

      for (const locale of LOCALES) {
        const rawMd = markdownMap[locale];
        if (rawMd !== undefined) {
          availableLocales.add(locale);
          const tableBlock = buildScaledTable(recipe.ingredients, baseServings, locale, todayIso);
          const scaledMd = injectScaledTable(rawMd, tableBlock);
          filesToCommit.push({
            path: `dishes/${slug}/${locale}.md`,
            content: scaledMd.endsWith('\n') ? scaledMd : `${scaledMd}\n`,
          });
          continue;
        }

        const existingMd = untouchedContents.get(`dishes/${slug}/${locale}.md`);
        if (existingMd !== undefined) {
          const tableBlock = buildScaledTable(recipe.ingredients, baseServings, locale, todayIso);
          const scaledMd = injectScaledTable(existingMd, tableBlock);
          filesToCommit.push({
            path: `dishes/${slug}/${locale}.md`,
            content: scaledMd.endsWith('\n') ? scaledMd : `${scaledMd}\n`,
          });
          rescaledLocales.push(locale);
        }
      }

      const updatedIndex = upsertCookingLogIndex(existingIndex, slug, recipe, availableLocales);
      filesToCommit.push({
        path: 'cooking-log.md',
        content: updatedIndex,
      });

      const dishName = loc(recipe.dish, 'zh') || loc(recipe.dish, 'en') || slug;
      const customMsg = typeof input.commit_message === 'string' ? input.commit_message.trim() : '';
      const commitMessage =
        customMsg || (isUpdate ? `📝 Update ${dishName} (${slug})` : `🍳 Add ${dishName} (${slug})`);

      const commit = await gh.commitFiles(filesToCommit, commitMessage);

      return ok({
        action: isUpdate ? 'updated' : 'created',
        slug,
        dish: dishName,
        locales_written: Object.keys(markdownMap),
        locales_rescaled: rescaledLocales,
        commit_sha: commit.sha,
        commit_url: commit.url,
        files_committed: commit.files,
      });
    }

    case 'add_feedback': {
      const rawSlug = typeof input.slug === 'string' ? input.slug.trim() : '';
      if (!rawSlug) return fail('Parameter "slug" is required.');

      const dateStr =
        typeof input.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.date.trim())
          ? input.date.trim()
          : new Date().toISOString().slice(0, 10);
      const title = typeof input.title === 'string' ? input.title.trim() : undefined;

      const feedbackByLocale: Partial<Record<Locale, string>> = {};
      if (input.entries && typeof input.entries === 'object' && !Array.isArray(input.entries)) {
        const entriesObj = input.entries as Record<string, unknown>;
        for (const l of LOCALES) {
          if (typeof entriesObj[l] === 'string' && entriesObj[l].trim()) {
            feedbackByLocale[l] = entriesObj[l];
          }
        }
      }
      if (typeof input.feedback === 'string' && input.feedback.trim()) {
        const lang = parseLocale(input.lang);
        feedbackByLocale[lang] = input.feedback;
      }

      const targetLocales = Object.keys(feedbackByLocale) as Locale[];
      if (targetLocales.length === 0) {
        return fail('Provide non-empty "feedback" (with optional "lang") or "entries" ({ zh, en, ja }).');
      }

      const resolved = await resolveDishSlug(gh, rawSlug);
      if (!resolved) {
        return fail(`Dish "${rawSlug}" not found.`);
      }

      const { slug, files } = resolved;
      const missingLocales = targetLocales.filter((l) => !files.has(`${l}.md`));
      if (missingLocales.length > 0) {
        return fail(
          `Locale file(s) not found for "${slug}": ${missingLocales.map((l) => `${l}.md`).join(', ')}.`,
        );
      }

      const paths = targetLocales.map((l) => `dishes/${slug}/${l}.md`);
      const fetched = await gh.batchGetFiles(paths);

      const filesToCommit: FileCommitInput[] = [];
      for (const locale of targetLocales) {
        const path = `dishes/${slug}/${locale}.md`;
        const current = fetched.get(path);
        if (current === undefined) {
          return fail(`Failed to read ${path}.`);
        }
        const updated = appendFeedbackToMarkdown(
          current,
          locale,
          dateStr,
          feedbackByLocale[locale]!,
          title,
        );
        filesToCommit.push({ path, content: updated });
      }

      const commit = await gh.commitFiles(
        filesToCommit,
        `💬 Add feedback for ${slug} (${dateStr})`,
      );

      return ok({
        slug,
        date: dateStr,
        locales_updated: targetLocales,
        commit_sha: commit.sha,
        commit_url: commit.url,
        files_committed: commit.files,
      });
    }

    default:
      return fail(`Unknown tool: "${name}"`);
  }
}
