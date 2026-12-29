<script lang="ts">
  import { onMount } from 'svelte';
  import { servingsStore } from '../stores/scaler';

  // ── Props ────────────────────────────────────────────────────────
  export let ingredients: {
    name: string; amount: number | null; unit: string;
    scale: string; note: string;
  }[] = [];
  export let baseServings: number = 2;
  export let i18n: {
    label: string; unit: string; ingredient: string; amount: string;
    toTaste: string; reset: string; checkedHint: string; clearChecked: string;
    easter: [number | 'nan' | 'inf', string][];
  };

  // ── State ────────────────────────────────────────────────────────
  let servings = baseServings;
  let checked: boolean[] = ingredients.map(() => false);

  onMount(() => {
    servingsStore.set(baseServings);
  });

  $: servingsStore.set(servings);  // keep store in sync
  $: checkedCount = checked.filter(Boolean).length;

  // Quick serving presets (always include baseServings)
  $: presets = Array.from(new Set([1, 2, 3, 4, 6, baseServings]))
    .filter(n => n > 0)
    .sort((a, b) => a - b);

  // ── Fraction display ─────────────────────────────────────────────
  const FRACTIONS: Record<number, string> = {
    0.25:'¼', 0.5:'½', 0.75:'¾',
    1.25:'1¼', 1.5:'1½', 1.75:'1¾',
    2.25:'2¼', 2.5:'2½', 2.75:'2¾',
    3.25:'3¼', 3.5:'3½', 3.75:'3¾',
    4.5:'4½', 5.5:'5½',
  };

  function fmt(v: number): string {
    if (v <= 0) return '0';
    for (const [fv, fs] of Object.entries(FRACTIONS))
      if (Math.abs(v - +fv) < 0.015) return fs;
    if (Math.abs(v - Math.round(v)) < 0.015) return String(Math.round(v));
    if (v >= 10) return String(Math.round(v));
    return v.toFixed(1).replace(/\.0$/, '');
  }

  export function scaleAmt(ing: typeof ingredients[0], mult: number): string {
    if (ing.scale === 'to_taste') return i18n.toTaste;
    if (ing.scale === 'fixed' || ing.amount == null)
      return ing.amount != null ? `${ing.amount}${ing.unit}` : i18n.toTaste;
    const raw = ing.amount * mult;
    if (ing.scale === 'discrete') {
      const snapped = Math.max(0.5, Math.round(raw * 2) / 2);
      if (snapped === Math.floor(snapped)) return `${Math.floor(snapped)}${ing.unit}`;
      const w = Math.floor(snapped);
      return w === 0 ? `½${ing.unit}` : `${w}½${ing.unit}`;
    }
    return `${fmt(raw)}${ing.unit}`;
  }

  // ── Prose dynamic amounts ────────────────────────────────────────
  function updateProseAmts(sv: number) {
    if (typeof document === 'undefined') return;
    const m = baseServings > 0 ? sv / baseServings : 0;
    document.querySelectorAll<HTMLElement>('.dyn-amt').forEach(span => {
      const base = parseFloat(span.dataset.base ?? '0');
      const unit = decodeURIComponent(span.dataset.unit ?? '');
      const scale = span.dataset.scale ?? 'linear';
      if (scale === 'to_taste' || scale === 'fixed' || isNaN(base)) return;
      const raw = base * m;
      let display: string;
      if (scale === 'discrete') {
        const snapped = Math.max(0.5, Math.round(raw * 2) / 2);
        const w = Math.floor(snapped);
        display = snapped === w ? String(w) : (w === 0 ? '½' : `${w}½`);
      } else {
        display = fmt(raw);
      }
      span.textContent = display + unit;
    });
  }
  $: updateProseAmts(servings);

  // ── Easter egg ───────────────────────────────────────────────────
  function getEaster(v: number, isNaN_: boolean, isInf: boolean): string | null {
    for (const [trigger, msg] of i18n.easter) {
      if (trigger === 'nan' && isNaN_) return msg;
      if (trigger === 'inf' && isInf) return msg;
      if (typeof trigger === 'number') {
        if (trigger < 0 && v < 0) return msg;
        if (trigger === 0 && v === 0) return msg;
        if (trigger > 0 && trigger < 0.1 && v > 0 && v < 0.1) return msg;
        if (trigger >= 999 && v >= 999) return msg;
      }
    }
    return null;
  }

  // ── Derived state ────────────────────────────────────────────────
  $: isNaN_  = isNaN(servings);
  $: isInf   = !isNaN_ && !isFinite(servings);
  $: invalid = isNaN_ || isInf;
  $: easter  = getEaster(servings, isNaN_, isInf);
  $: mult    = baseServings > 0 ? servings / baseServings : 0;
  $: isModified = !invalid && Math.abs(servings - baseServings) > 0.001;

  // ── Controls ─────────────────────────────────────────────────────
  function dec() {
    servings = Math.max(0, Math.round((servings - 0.5) * 10) / 10);
  }
  function inc() {
    servings = Math.round((servings + 0.5) * 10) / 10;
  }
  function onInput(e: Event) {
    servings = parseFloat((e.target as HTMLInputElement).value);
  }
  function toggleRow(idx: number) {
    const next = [...checked];
    next[idx] = !next[idx];
    checked = next;
  }
  function clearChecked() {
    checked = ingredients.map(() => false);
  }
</script>

<section id="ingredients" class="scaler-section">
  <div class="scaler-toolbar">
    <div class="scaler-control">
      <span class="scaler-label">{i18n.label}</span>
      <button type="button" class="scaler-btn" aria-label="Decrease servings" on:click={dec}>−</button>
      <input
        class="scaler-input"
        type="number"
        min="0"
        step="0.5"
        value={servings}
        on:input={onInput}
        aria-label={i18n.label}
      />
      {#if i18n.unit}<span class="scaler-unit">{i18n.unit}</span>{/if}
      <button type="button" class="scaler-btn" aria-label="Increase servings" on:click={inc}>＋</button>
    </div>

    <div class="scaler-presets" role="group" aria-label="Serving presets">
      {#each presets as p}
        <button
          type="button"
          class="scaler-preset-btn"
          class:active={!invalid && Math.abs(servings - p) < 0.001}
          on:click={() => servings = p}
        >
          {p}{p === baseServings ? '✦' : ''}
        </button>
      {/each}
      {#if isModified}
        <button type="button" class="scaler-reset-btn" on:click={() => servings = baseServings}>
          ↺ {i18n.reset}
        </button>
      {/if}
    </div>
  </div>

  {#if easter}
    <div class="scaler-easter">{easter}</div>
  {/if}

  {#if !invalid}
    <div class="ingredient-table-wrap">
      <div class="ingredient-table-meta">
        <span>
          {#if checkedCount > 0}
            ✓ {checkedCount} / {ingredients.length}
          {:else}
            {i18n.checkedHint}
          {/if}
        </span>
        {#if checkedCount > 0}
          <button type="button" class="ing-clear-btn" on:click={clearChecked}>{i18n.clearChecked}</button>
        {/if}
      </div>
      <table class="ingredient-table">
        <thead>
          <tr>
            <th>{i18n.ingredient}</th>
            <th>{i18n.amount}</th>
          </tr>
        </thead>
        <tbody>
          {#each ingredients as ing, idx}
            {@const raw = scaleAmt(ing, mult)}
            <tr
              class:ing-row-checked={checked[idx]}
              on:click={() => toggleRow(idx)}
            >
              <td>
                <span class="ing-check-dot" class:checked={checked[idx]} aria-hidden="true">
                  {checked[idx] ? '✓' : ''}
                </span>
                <strong class="ing-name-text">{ing.name}</strong>
                {#if ing.note}<em class="ing-note">{ing.note}</em>{/if}
              </td>
              <td class="ing-amt-cell">
                {#if ing.scale === 'to_taste' || ing.amount == null || ing.scale === 'fixed'}
                  <span class="ing-amt-str">{raw}</span>
                {:else}
                  {@const unitStart = raw.search(/[^\d½¼¾.,\s]/)}
                  {#if unitStart > 0}
                    <span class="ing-num">{raw.slice(0, unitStart)}</span><span class="ing-unit">{raw.slice(unitStart)}</span>
                  {:else}
                    <span class="ing-amt-str">{raw}</span>
                  {/if}
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</section>

<style>
.ing-check-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  margin-right: 10px;
  border-radius: 50%;
  border: 1.5px solid var(--border);
  background: var(--bg-paper);
  font-size: 0.68rem;
  font-weight: 700;
  color: #FBF9F4;
  vertical-align: -3px;
  flex-shrink: 0;
  transition: background 0.16s ease, border-color 0.16s ease, transform 0.16s ease;
}

.ing-check-dot.checked {
  background: var(--sage);
  border-color: var(--sage);
}

.ing-clear-btn {
  background: transparent;
  border: none;
  color: var(--accent);
  font-family: inherit;
  font-size: 0.75rem;
  font-weight: 500;
  cursor: pointer;
  padding: 2px 4px;
}

.ing-clear-btn:hover {
  text-decoration: underline;
}

.ing-amt-cell {
  white-space: nowrap;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.ing-num {
  font-weight: 600;
  font-size: 1.02em;
}

.ing-unit {
  font-size: 0.8em;
  opacity: 0.78;
  margin-left: 2px;
}

.ing-amt-str {
  font-weight: 500;
  font-size: 0.92em;
}
</style>
