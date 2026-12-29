import { loc } from './scaling';
import type { Locale, RecipeYaml } from './types';

export interface IndexRow {
  date: string;
  slug: string;
  line: string;
}

const DEFAULT_HEADER = [
  '# 🍳 每日做菜记录 / Cooking Log / 料理記録',
  '',
  '## 目录 / Index',
  '',
  '| 日期 Date | 中文 | English | 日本語 |',
  '|-----------|------|---------|--------|',
].join('\n');

const DEFAULT_FOOTER = ['---', '', '*由奇尔沙治自动记录 📝*'].join('\n');

export function buildIndexRow(slug: string, recipe: RecipeYaml, availableLocales: Set<Locale>): string {
  const date = recipe.date || slug.slice(0, 10);
  const cell = (locale: Locale): string => {
    if (!availableLocales.has(locale)) return '—';
    const title = loc(recipe.dish, locale).replace(/\|/g, '\\|');
    return `[${title}](dishes/${slug}/${locale}.md)`;
  };
  return `| ${date} | ${cell('zh')} | ${cell('en')} | ${cell('ja')} |`;
}

/**
 * Upserts a dish entry into cooking-log.md while preserving existing rows and formatting.
 * Rows are sorted by date descending (newest first), then by slug ascending.
 */
export function upsertCookingLogIndex(
  existingContent: string | null,
  slug: string,
  recipe: RecipeYaml,
  availableLocales: Set<Locale>,
): string {
  const newRowLine = buildIndexRow(slug, recipe, availableLocales);
  const newDate = recipe.date || slug.slice(0, 10);

  if (!existingContent || !existingContent.trim()) {
    return `${DEFAULT_HEADER}\n${newRowLine}\n\n${DEFAULT_FOOTER}\n`;
  }

  const lines = existingContent.split(/\r?\n/);
  const sepIdx = lines.findIndex((line) => /^\|\s*-+\s*\|/.test(line.trim()));

  if (sepIdx === -1) {
    return `${DEFAULT_HEADER}\n${newRowLine}\n\n${DEFAULT_FOOTER}\n`;
  }

  // Collect table rows immediately following separator line
  const headerLines = lines.slice(0, sepIdx + 1);
  let rowEndIdx = sepIdx + 1;
  const rows: IndexRow[] = [];

  while (rowEndIdx < lines.length && lines[rowEndIdx].trim().startsWith('|')) {
    const line = lines[rowEndIdx];
    const slugMatch = line.match(/dishes\/([^/)]+)\//);
    const dateMatch = line.match(/^\|\s*(\d{4}-\d{2}-\d{2})\s*\|/);
    rows.push({
      date: dateMatch ? dateMatch[1] : '',
      slug: slugMatch ? slugMatch[1] : '',
      line,
    });
    rowEndIdx++;
  }

  const footerLines = lines.slice(rowEndIdx);

  const existingIdx = rows.findIndex((r) => r.slug === slug);
  if (existingIdx >= 0) {
    rows[existingIdx] = { date: newDate, slug, line: newRowLine };
  } else {
    rows.push({ date: newDate, slug, line: newRowLine });
  }

  rows.sort((a, b) => {
    const dateCmp = b.date.localeCompare(a.date);
    if (dateCmp !== 0) return dateCmp;
    return a.slug.localeCompare(b.slug);
  });

  const combined = [...headerLines, ...rows.map((r) => r.line), ...footerLines].join('\n');
  return combined.endsWith('\n') ? combined : `${combined}\n`;
}
