import type { Ingredient, Locale, LocalizedString } from './types';

export const SCALES: ReadonlyArray<[number, string]> = [
  [0.25, '¼x'],
  [0.5, '½x'],
  [1.0, '1x'],
  [1.5, '1½x'],
  [2.0, '2x'],
  [2.5, '2½x'],
];

export const BASE_IDX = 2;

export const TO_TASTE: Record<Locale, string> = {
  zh: '适量',
  en: 'to taste',
  ja: '適量',
};

const FRACTIONS: ReadonlyArray<[number, string]> = [
  [0.25, '¼'],
  [0.5, '½'],
  [0.75, '¾'],
  [1.25, '1¼'],
  [1.5, '1½'],
  [1.75, '1¾'],
  [2.25, '2¼'],
  [2.5, '2½'],
  [2.75, '2¾'],
  [3.25, '3¼'],
  [3.5, '3½'],
  [3.75, '3¾'],
  [4.5, '4½'],
  [5.5, '5½'],
];

export const SENTINEL_START = '<!-- SCALED_TABLE:START — do not edit this block manually -->';
export const SENTINEL_END = '<!-- SCALED_TABLE:END -->';

export function loc(value: LocalizedString | undefined | null, locale: Locale): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  return (
    value[locale] ||
    value.zh ||
    value.en ||
    value.ja ||
    Object.values(value).find((v): v is string => typeof v === 'string' && v.length > 0) ||
    ''
  );
}

export function floatToDisplay(v: number): string {
  if (v <= 0) return '—';
  for (const [fval, fstr] of FRACTIONS) {
    if (Math.abs(v - fval) < 0.015) return fstr;
  }
  if (Math.abs(v - Math.round(v)) < 0.015) {
    return String(Math.round(v));
  }
  if (v >= 10) {
    return String(Math.round(v));
  }
  return v.toFixed(1).replace(/\.0$/, '');
}

export function formatAmount(ing: Ingredient, multiplier: number, locale: Locale): string {
  const scaleType = ing.scale ?? 'linear';
  const unit = loc(ing.unit, locale);

  if (scaleType === 'to_taste') {
    return TO_TASTE[locale];
  }
  if (scaleType === 'fixed') {
    return ing.amount != null ? `${ing.amount}${unit}` : TO_TASTE[locale];
  }
  if (ing.amount == null || !Number.isFinite(ing.amount)) {
    return TO_TASTE[locale];
  }

  const raw = ing.amount * multiplier;

  if (scaleType === 'discrete') {
    const snapped = Math.max(0.5, Math.round(raw * 2) / 2);
    const whole = Math.floor(snapped);
    if (snapped === whole) {
      return `${whole}${unit}`;
    }
    return whole === 0 ? `½${unit}` : `${whole}½${unit}`;
  }

  return `${floatToDisplay(raw)}${unit}`;
}

export function scaleIngredientsForServings(
  ingredients: Ingredient[],
  baseServings: number,
  targetServings: number,
  locale: Locale,
): Array<{ name: string; amount: string; note?: string; scale: string }> {
  const safeBase = baseServings > 0 ? baseServings : 2;
  const mult = targetServings / safeBase;
  return ingredients.map((ing) => {
    const note = loc(ing.note, locale);
    return {
      name: loc(ing.name, locale),
      amount: formatAmount(ing, mult, locale),
      ...(note ? { note } : {}),
      scale: ing.scale ?? 'linear',
    };
  });
}

export function formatServingCount(v: number): string {
  for (const [fval, fstr] of FRACTIONS) {
    if (Math.abs(v - fval) < 0.015) return fstr;
  }
  if (Math.abs(v - Math.round(v)) < 0.015) {
    return String(Math.round(v));
  }
  return Number(v.toFixed(2)).toString();
}

export function formatServingLabel(servings: number, locale: Locale, isBase = false): string {
  const display = formatServingCount(servings);
  const star = isBase ? '✦' : '';
  switch (locale) {
    case 'zh':
      return `${display}人份${star}`;
    case 'en':
      return `${display} ${servings <= 1 ? 'serving' : 'servings'}${star}`;
    case 'ja':
      return `${display}人前${star}`;
  }
}

export function buildScaledTable(
  ingredients: Ingredient[],
  baseServings: number,
  locale: Locale,
  todayIso?: string,
): string {
  const today = todayIso ?? new Date().toISOString().slice(0, 10);
  const safeBase = baseServings > 0 ? baseServings : 2;
  const baseDisplay = formatServingCount(safeBase);

  const baseLabel: Record<Locale, string> = {
    zh: `基础份量：${baseDisplay}人份`,
    en: `base: ${baseDisplay} ${safeBase <= 1 ? 'serving' : 'servings'}`,
    ja: `基準：${baseDisplay}人前`,
  };
  const noteLabel: Record<Locale, string> = {
    zh: '`discrete` 食材已取整至½步进；`适量` 食材不参与换算。',
    en: '`discrete` items snapped to nearest ½; `to taste` items not scaled.',
    ja: '`discrete` 食材は½単位に丸め；`適量` 食材はスケールしません。',
  };
  const nameHeader: Record<Locale, string> = {
    zh: '食材',
    en: 'Ingredient',
    ja: '食材',
  };
  const heading: Record<Locale, string> = {
    zh: '## 📐 份量换算',
    en: '## 📐 Serving Sizes',
    ja: '## 📐 份量換算',
  };
  const autoGen: Record<Locale, string> = {
    zh: '自动生成',
    en: 'Auto-generated',
    ja: '自動生成',
  };
  const origLabel: Record<Locale, string> = {
    zh: '原始食谱',
    en: 'original recipe',
    ja: '元のレシピ',
  };

  const headerCells = [
    nameHeader[locale],
    ...SCALES.map(
      ([mult, label], idx) =>
        `${label}<br/>(${formatServingLabel(safeBase * mult, locale, idx === BASE_IDX)})`,
    ),
  ];
  const headerRow = `| ${headerCells.join(' | ')} |`;
  const sepRow = `|${[':---', ...SCALES.map(() => '---:')].join('|')}|`;

  const rows = [headerRow, sepRow];
  for (const ing of ingredients) {
    const name = loc(ing.name, locale);
    const note = loc(ing.note, locale);
    const nameCell = note ? `**${name}** *(${note})*` : `**${name}**`;
    const cells = [nameCell];
    SCALES.forEach(([mult], idx) => {
      const val = formatAmount(ing, mult, locale);
      cells.push(idx === BASE_IDX ? `**${val}**` : val);
    });
    rows.push(`| ${cells.join(' | ')} |`);
  }

  const tableMd = rows.join('\n');
  return [
    SENTINEL_START,
    `<!-- Generated by cooking-log-mcp · ${today} -->`,
    '',
    heading[locale],
    '',
    `> 🤖 ${autoGen[locale]} · ${baseLabel[locale]} · ✦ = ${origLabel[locale]}`,
    `> ${noteLabel[locale]}`,
    '',
    tableMd,
    '',
    SENTINEL_END,
  ].join('\n');
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function injectScaledTable(markdown: string, block: string): string {
  const sentinelPattern = new RegExp(
    `${escapeRegExp(SENTINEL_START)}[\\s\\S]*?${escapeRegExp(SENTINEL_END)}`,
  );
  if (sentinelPattern.test(markdown)) {
    return markdown.replace(sentinelPattern, () => block);
  }
  const firstH2 = markdown.search(/^## /m);
  if (firstH2 >= 0) {
    return `${markdown.slice(0, firstH2)}${block}\n\n${markdown.slice(firstH2)}`;
  }
  return `${markdown.trimEnd()}\n\n${block}\n`;
}
