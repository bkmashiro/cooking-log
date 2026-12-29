<script lang="ts">
  // Dish metadata passed from Astro at build time
  export let dishes: {
    name: string;
    slug: string;
    urlSlug: string;
    date: string;
    category?: string;
    categoryLabel?: string;
    tags?: string[];
    ingredientCount?: number;
    searchText?: string;
  }[] = [];

  export let lang: string = 'zh';

  export let t: {
    allDishes: string;
    dishCountUnit: string;
    ingredientCountUnit: string;
    searchPlaceholder: string;
    allCategories: string;
    noResults: string;
    clearFilters: string;
  };

  export let categories: { key: string; label: string }[] = [];
  export let tags: { key: string; label: string }[] = [];
  export let langLinks: { l: string; label: string }[] = [];

  // ── Filter state ────────────────────────────────────────────────
  let query = '';
  let activeCategory = '';
  let activeTags: Set<string> = new Set();
  let searchInput: HTMLInputElement | null = null;

  function toggleTag(key: string) {
    const next = new Set(activeTags);
    next.has(key) ? next.delete(key) : next.add(key);
    activeTags = next;
  }

  function clearAll() {
    query = '';
    activeCategory = '';
    activeTags = new Set();
  }

  function onGlobalKeydown(e: KeyboardEvent) {
    if (e.key === '/' && document.activeElement !== searchInput) {
      const tagName = (document.activeElement as HTMLElement | null)?.tagName;
      if (tagName === 'INPUT' || tagName === 'TEXTAREA') return;
      e.preventDefault();
      searchInput?.focus();
    } else if (e.key === 'Escape' && document.activeElement === searchInput) {
      if (query) {
        query = '';
      } else {
        searchInput?.blur();
      }
    }
  }

  // ── Filtering ────────────────────────────────────────────────────
  $: terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);

  $: filtered = dishes.filter(d => {
    if (terms.length > 0) {
      const haystack = d.searchText ?? d.name.toLowerCase();
      if (!terms.every(term => haystack.includes(term))) return false;
    }
    if (activeCategory && d.category !== activeCategory) return false;
    if (activeTags.size > 0) {
      for (const tag of activeTags) {
        if (!d.tags?.includes(tag)) return false;
      }
    }
    return true;
  });

  $: hasFilters = query.trim() !== '' || activeCategory !== '' || activeTags.size > 0;

  // ── Category counts & available filters ──────────────────────────
  $: categoryCounts = dishes.reduce<Record<string, number>>((acc, d) => {
    if (d.category) acc[d.category] = (acc[d.category] ?? 0) + 1;
    return acc;
  }, {});

  $: availableCats = categories
    .filter(c => (categoryCounts[c.key] ?? 0) > 0)
    .map(c => ({ ...c, count: categoryCounts[c.key] ?? 0 }));

  $: availableTags = tags.filter(tag =>
    dishes.some(d => d.tags?.includes(tag.key))
  );
</script>

<svelte:window on:keydown={onGlobalKeydown} />

<!-- Search bar -->
<div class="sf-search-wrap">
  <div class="sf-input-box">
    <span class="sf-search-icon" aria-hidden="true">⌕</span>
    <input
      bind:this={searchInput}
      class="sf-search"
      type="search"
      placeholder={t.searchPlaceholder}
      bind:value={query}
      aria-label={t.searchPlaceholder}
    />
  </div>
  {#if hasFilters}
    <button class="sf-clear" type="button" on:click={clearAll}>{t.clearFilters} ✕</button>
  {/if}
</div>

<!-- Category pills -->
{#if availableCats.length > 0}
  <div class="sf-pills" role="group" aria-label="Categories">
    <button
      type="button"
      class="sf-pill"
      class:sf-pill-active={activeCategory === ''}
      on:click={() => activeCategory = ''}
    >
      <span>{t.allCategories}</span>
      <span class="sf-pill-count">{dishes.length}</span>
    </button>
    {#each availableCats as cat}
      <button
        type="button"
        class="sf-pill"
        class:sf-pill-active={activeCategory === cat.key}
        on:click={() => activeCategory = activeCategory === cat.key ? '' : cat.key}
      >
        <span>{cat.label}</span>
        <span class="sf-pill-count">{cat.count}</span>
      </button>
    {/each}
  </div>
{/if}

<!-- Tag chips -->
{#if availableTags.length > 0}
  <div class="sf-tags" role="group" aria-label="Tags">
    {#each availableTags as tag}
      <button
        type="button"
        class="sf-tag"
        class:sf-tag-active={activeTags.has(tag.key)}
        on:click={() => toggleTag(tag.key)}
      >#{tag.label}</button>
    {/each}
  </div>
{/if}

<!-- Section header with live count -->
<div class="sf-list-header">
  <span class="section-label">{t.allDishes}</span>
  <span class="sf-count">
    {#if hasFilters}
      <strong>{filtered.length}</strong> / {dishes.length} {t.dishCountUnit}
    {:else}
      {dishes.length} {t.dishCountUnit}
    {/if}
  </span>
</div>

<!-- Results -->
{#if filtered.length === 0}
  <div class="sf-empty">
    <p>{t.noResults}</p>
    {#if hasFilters}
      <button type="button" class="sf-empty-reset" on:click={clearAll}>{t.clearFilters}</button>
    {/if}
  </div>
{:else}
  <div class="dish-list">
    {#each filtered as dish (dish.slug)}
      <div class="dish-entry">
        <div class="dish-entry-main">
          <span class="dish-name">
            <a href={`/${lang}/${dish.urlSlug}/`}>{dish.name}</a>
          </span>
          {#if dish.categoryLabel}
            <span class="dish-cat-badge">{dish.categoryLabel}</span>
          {/if}
          {#if dish.ingredientCount}
            <span class="dish-ing-count">{dish.ingredientCount} {t.ingredientCountUnit}</span>
          {/if}
        </div>
        <div class="dish-entry-right">
          {#if dish.tags && dish.tags.length > 0}
            <div class="dish-tag-chips">
              {#each dish.tags.slice(0, 3) as tagKey}
                {@const tagObj = tags.find(tg => tg.key === tagKey)}
                {#if tagObj}
                  <button
                    type="button"
                    class="dish-tag-chip"
                    class:dish-tag-chip-active={activeTags.has(tagKey)}
                    on:click={() => toggleTag(tagKey)}
                  >{tagObj.label}</button>
                {/if}
              {/each}
            </div>
          {/if}
          <div class="dish-lang-links">
            {#each langLinks as { l, label }}
              <a
                href={`/${l}/${dish.urlSlug}/`}
                class={l === lang ? 'active' : ''}
                title={label}
              >{l}</a>
            {/each}
          </div>
          <span class="dish-date">{dish.date}</span>
        </div>
      </div>
    {/each}
  </div>
{/if}

<style>
.sf-search-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}

.sf-input-box {
  position: relative;
  flex: 1;
  display: flex;
  align-items: center;
}

.sf-search-icon {
  position: absolute;
  left: 12px;
  color: var(--text-muted);
  font-size: 1.05rem;
  pointer-events: none;
  line-height: 1;
}

.sf-search {
  width: 100%;
  padding: 10px 14px 10px 36px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-surface);
  color: var(--text-strong);
  font-family: inherit;
  font-size: 0.92rem;
  outline: none;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.sf-search::placeholder {
  color: var(--text-muted);
  opacity: 0.78;
}

.sf-search:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.sf-clear {
  flex-shrink: 0;
  font-family: inherit;
  font-size: 0.78rem;
  color: var(--text-muted);
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 9px 12px;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s;
}

.sf-clear:hover {
  color: var(--red);
  border-color: var(--red);
}

/* Category pills */
.sf-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}

.sf-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 12px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-muted);
  font-family: inherit;
  font-size: 0.8rem;
  cursor: pointer;
  transition: all 0.15s;
}

.sf-pill:hover {
  border-color: var(--accent);
  color: var(--text-strong);
}

.sf-pill-count {
  font-size: 0.7rem;
  opacity: 0.65;
  font-variant-numeric: tabular-nums;
}

.sf-pill-active {
  background: var(--accent);
  border-color: var(--accent);
  color: #0d1117;
  font-weight: 700;
}

.sf-pill-active .sf-pill-count {
  opacity: 0.8;
}

/* Tag chips */
.sf-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 20px;
}

.sf-tag {
  padding: 3px 10px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: transparent;
  color: var(--text-muted);
  font-family: inherit;
  font-size: 0.74rem;
  cursor: pointer;
  transition: all 0.15s;
}

.sf-tag:hover {
  border-color: var(--accent-border);
  color: var(--text);
}

.sf-tag-active {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 600;
}

/* List header */
.sf-list-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 10px;
}

.sf-list-header .section-label {
  margin-bottom: 0;
}

.sf-count {
  font-size: 0.76rem;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.sf-count strong {
  color: var(--accent);
}

/* Per-dish tag chips in list */
.dish-tag-chips {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}

.dish-tag-chip {
  font-family: inherit;
  font-size: 0.68rem;
  padding: 1px 7px;
  border-radius: 4px;
  background: var(--accent-soft);
  color: var(--accent);
  border: 1px solid var(--accent-border);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.dish-tag-chip:hover,
.dish-tag-chip-active {
  background: var(--accent);
  color: #0d1117;
}

.sf-empty {
  padding: 48px 16px;
  text-align: center;
  color: var(--text-muted);
  font-size: 0.9rem;
  border: 1px dashed var(--border);
  border-radius: var(--radius-lg);
  background: var(--bg-surface);
}

.sf-empty-reset {
  margin-top: 12px;
  padding: 6px 14px;
  font-family: inherit;
  font-size: 0.8rem;
  color: var(--accent);
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  border-radius: var(--radius);
  cursor: pointer;
}

.sf-empty-reset:hover {
  background: var(--accent);
  color: #0d1117;
}
</style>
