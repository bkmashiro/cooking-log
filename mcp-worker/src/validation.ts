import yaml from 'js-yaml';
import type { Locale, RecipeYaml, ScaleType } from './types';

export const REQUIRED_SECTIONS: Record<Locale, readonly string[]> = {
  zh: ['## 做法', '## 注意要点', '## 反馈'],
  en: ['## Method', '## Key Tips', '## Feedback'],
  ja: ['## 作り方', '## ポイント', '## フィードバック'],
};

const VALID_SCALE_TYPES = new Set<ScaleType>(['linear', 'discrete', 'to_taste', 'fixed']);
const SLUG_REGEX = /^\d{4}-\d{2}-\d{2}-.+$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  parsedRecipe?: RecipeYaml;
}

export function validateSlug(slug: string): string[] {
  const errors: string[] = [];
  if (!slug || typeof slug !== 'string') {
    errors.push('slug is required and must follow YYYY-MM-DD-<name> format.');
    return errors;
  }
  if (slug.includes('/') || slug.includes('\\') || slug.includes('..')) {
    errors.push(`slug "${slug}" must not contain path separators or "..".`);
  }
  if (!SLUG_REGEX.test(slug)) {
    errors.push(`slug "${slug}" must follow YYYY-MM-DD-<name> convention (e.g. 2026-07-10-红烧肉).`);
  }
  return errors;
}

export function parseAndValidateRecipeYaml(rawYaml: string): {
  recipe?: RecipeYaml;
  errors: string[];
} {
  const errors: string[] = [];
  if (!rawYaml || typeof rawYaml !== 'string' || !rawYaml.trim()) {
    return { errors: ['recipe_yaml is required and must be non-empty YAML.'] };
  }

  let parsed: unknown;
  try {
    parsed = yaml.load(rawYaml);
  } catch (err) {
    return {
      errors: [`recipe.yaml YAML parse error: ${err instanceof Error ? err.message : String(err)}`],
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { errors: ['recipe.yaml must parse to a YAML mapping/object.'] };
  }

  const data = parsed as Record<string, unknown>;

  // dish
  if (!data.dish) {
    errors.push('recipe.yaml is missing required field "dish".');
  } else if (typeof data.dish === 'string') {
    if (!data.dish.trim()) errors.push('recipe.yaml "dish" must be non-empty.');
  } else if (typeof data.dish === 'object' && !Array.isArray(data.dish)) {
    const dishObj = data.dish as Record<string, unknown>;
    const hasAnyName = ['zh', 'en', 'ja'].some(
      (k) => typeof dishObj[k] === 'string' && (dishObj[k] as string).trim().length > 0,
    );
    if (!hasAnyName) {
      errors.push('recipe.yaml "dish" mapping must contain at least one non-empty locale (zh/en/ja).');
    }
  } else {
    errors.push('recipe.yaml "dish" must be a string or locale mapping { zh, en, ja }.');
  }

  // date (js-yaml may parse bare YYYY-MM-DD as Date)
  let dateStr = '';
  if (data.date instanceof Date) {
    dateStr = data.date.toISOString().slice(0, 10);
  } else if (typeof data.date === 'string') {
    dateStr = data.date.trim();
  }
  if (!DATE_REGEX.test(dateStr)) {
    errors.push('recipe.yaml "date" must be a valid YYYY-MM-DD date.');
  }

  // base_servings
  const baseServings = data.base_servings ?? 2;
  if (typeof baseServings !== 'number' || !Number.isFinite(baseServings) || baseServings <= 0) {
    errors.push('recipe.yaml "base_servings" must be a positive number.');
  }

  // ingredients
  if (!Array.isArray(data.ingredients) || data.ingredients.length === 0) {
    errors.push('recipe.yaml "ingredients" must be a non-empty list.');
  } else {
    data.ingredients.forEach((item, idx) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        errors.push(`ingredients[${idx}] must be an object.`);
        return;
      }
      const ing = item as Record<string, unknown>;
      if (!ing.name) {
        errors.push(`ingredients[${idx}] is missing required field "name".`);
      }
      const scale = (ing.scale ?? 'linear') as ScaleType;
      if (!VALID_SCALE_TYPES.has(scale)) {
        errors.push(
          `ingredients[${idx}].scale "${String(ing.scale)}" is invalid. Allowed: linear, discrete, to_taste, fixed.`,
        );
      }
      if (scale !== 'to_taste') {
        if (typeof ing.amount !== 'number' || !Number.isFinite(ing.amount) || ing.amount <= 0) {
          errors.push(
            `ingredients[${idx}] requires a positive numeric "amount" when scale is "${scale}".`,
          );
        }
      }
    });
  }

  if (errors.length > 0) {
    return { errors };
  }

  const recipe: RecipeYaml = {
    ...(data as unknown as RecipeYaml),
    date: dateStr,
    base_servings: baseServings as number,
  };

  return { recipe, errors: [] };
}

export function validateMarkdownSections(locale: Locale, markdown: string): string[] {
  const errors: string[] = [];
  if (!markdown || !markdown.trim()) {
    errors.push(`[${locale}] Markdown content must not be empty.`);
    return errors;
  }
  for (const section of REQUIRED_SECTIONS[locale]) {
    if (!markdown.includes(section)) {
      errors.push(`[${locale}] Missing required section heading: "${section}"`);
    }
  }
  return errors;
}

export function validateUpsertPayload(input: {
  slug: string;
  recipe_yaml: string;
  markdown: Partial<Record<Locale, string>>;
}): ValidationResult {
  const errors: string[] = [];
  errors.push(...validateSlug(input.slug));

  const { recipe, errors: yamlErrors } = parseAndValidateRecipeYaml(input.recipe_yaml);
  errors.push(...yamlErrors);

  const providedLocales = (Object.keys(input.markdown) as Locale[]).filter(
    (k) => (k === 'zh' || k === 'en' || k === 'ja') && typeof input.markdown[k] === 'string',
  );
  if (providedLocales.length === 0) {
    errors.push('At least one locale markdown file (zh, en, or ja) must be provided.');
  }

  for (const locale of providedLocales) {
    const content = input.markdown[locale];
    if (content !== undefined) {
      errors.push(...validateMarkdownSections(locale, content));
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    parsedRecipe: errors.length === 0 ? recipe : undefined,
  };
}
