export type Locale = 'zh' | 'en' | 'ja';

export const LOCALES: readonly Locale[] = ['zh', 'en', 'ja'] as const;

export type LocalizedString = string | Partial<Record<Locale, string>>;

export type ScaleType = 'linear' | 'discrete' | 'to_taste' | 'fixed';

export interface Ingredient {
  name: LocalizedString;
  amount?: number;
  unit?: LocalizedString;
  scale?: ScaleType;
  note?: LocalizedString;
}

export interface RecipeYaml {
  dish: LocalizedString;
  date: string;
  url_slug?: string;
  base_servings?: number;
  category?: string;
  tags?: string[];
  ingredients: Ingredient[];
}

export interface Env {
  MCP_TOKEN: string;
  GITHUB_TOKEN: string;
  GITHUB_OWNER: string;
  GITHUB_REPO: string;
  GITHUB_BRANCH: string;
  ALLOWED_ORIGINS?: string;
}

export interface DishSummary {
  slug: string;
  url_slug: string;
  date: string;
  name: string;
  names: Partial<Record<Locale, string>>;
  category?: string;
  tags: string[];
  base_servings: number;
  locales: Locale[];
  ingredient_count: number;
}
