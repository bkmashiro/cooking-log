<script lang="ts">
  // Dish metadata passed from Astro at build time
  export let dishes: {
    name: string;
    secondaryName?: string;
    slug: string;
    urlSlug: string;
    date: string;
    baseServings?: number;
    category?: string;
    categoryLabel?: string;
    tags?: string[];
    ingredientCount?: number;
    keyIngredients?: string[];
    stepCount?: number;
    searchText?: string;
  }[] = [];

  export let lang: string = 'zh';

  export let t: {
    allDishes: string;
    dishCountUnit: string;
    ingredientCountUnit: string;
    servingsUnit?: string;
    stepsUnit?: string;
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

<div class="sf-controls">
  <!-- Search bar -->
  <div class="sf-search-wrap">
    <div class="sf-input-box">
      <span class="sf-search-icon" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
      </span>
      <input
        bind:this={searchInput}
        class="sf-search"
        type="search"
        placeholder={t.searchPlaceholder}
        bind:value={query}
        aria-label={t.searchPlaceholder}
      />
      {#if !query}
        <kbd class="sf-kbd" aria-hidden="true">/</kbd>
      {/if}
    </div>
    {#if hasFilters}
      <button class="sf-clear" type="button" on:click={clearAll}>{t.clearFilters}</button>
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
</div>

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

<!-- Results Grid -->
{#if filtered.length === 0}
  <div class="sf-empty">
    <p>{t.noResults}</p>
    {#if hasFilters}
      <button type="button" class="sf-empty-reset" on:click={clearAll}>{t.clearFilters}</button>
    {/if}
  </div>
{:else}
  <div class="dish-grid">
    {#each filtered as dish (dish.slug)}
      <article class="dish-card">
        <div class="dish-card-top">
          {#if dish.categoryLabel}
            <button
              type="button"
              class="dish-card-cat"
              on:click={() => activeCategory = activeCategory === dish.category ? '' : (dish.category ?? '')}
            >{dish.categoryLabel}</button>
          {:else}
            <span></span>
          {/if}
          <time class="dish-card-date" datetime={dish.date}>{dish.date}</time>
        </div>

        <div class="dish-card-body">
          <h2 class="dish-card-title">
            <a href={`/${lang}/${dish.urlSlug}/`}>{dish.name}</a>
          </h2>
          {#if dish.secondaryName}
            <p class="dish-card-sub">{dish.secondaryName}</p>
          {/if}
          {#if dish.keyIngredients && dish.keyIngredients.length > 0}
            <p class="dish-card-ings">
              {dish.keyIngredients.join(' · ')}{dish.ingredientCount && dish.ingredientCount > dish.keyIngredients.length ? ' …' : ''}
            </p>
          {/if}
          {#if dish.tags && dish.tags.length > 0}
            {@const visibleTags = dish.tags.map(k => tags.find(tg => tg.key === k)).filter(Boolean).slice(0, 3)}
            {#if visibleTags.length > 0}
              <div class="dish-tag-chips">
                {#each visibleTags as tagObj}
                  {#if tagObj}
                    <button
                      type="button"
                      class="dish-tag-chip"
                      class:dish-tag-chip-active={activeTags.has(tagObj.key)}
                      on:click={() => toggleTag(tagObj.key)}
                    >#{tagObj.label}</button>
                  {/if}
                {/each}
              </div>
            {/if}
          {/if}
        </div>

        <div class="dish-card-footer">
          <div class="dish-card-meta">
            {#if dish.baseServings && t.servingsUnit}
              <span>{dish.baseServings} {t.servingsUnit}</span>
              <span class="meta-dot" aria-hidden="true">·</span>
            {/if}
            {#if dish.ingredientCount}
              <span>{dish.ingredientCount} {t.ingredientCountUnit}</span>
            {/if}
          </div>

          <div class="dish-lang-links" aria-label="Languages">
            {#each langLinks as { l, label }}
              <a
                href={`/${l}/${dish.urlSlug}/`}
                class={l === lang ? 'active' : ''}
                title={label}
              >{l}</a>
            {/each}
          </div>
        </div>
      </article>
    {/each}
  </div>
{/if}

<style>
.sf-controls {
  margin-bottom: 28px;
}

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
  left: 14px;
  color: var(--text-faint);
  display: inline-flex;
  align-items: center;
  pointer-events: none;
}

.sf-search {
  width: 100%;
  padding: 12px 42px 12px 42px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--bg-paper);
  color: var(--text-strong);
  font-family: inherit;
  font-size: 0.94rem;
  outline: none;
  box-shadow: var(--shadow-sm);
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}

.sf-search::placeholder {
  color: var(--text-faint);
}

.sf-search:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft), var(--shadow-sm);
}

.sf-kbd {
  position: absolute;
  right: 12px;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--text-faint);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 1px 6px;
  line-height: 1.5;
  pointer-events: none;
}

.sf-clear {
  flex-shrink: 0;
  font-family: inherit;
  font-size: 0.82rem;
  font-weight: 500;
  color: var(--accent);
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  border-radius: var(--radius-lg);
  padding: 11px 16px;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.sf-clear:hover {
  background: var(--accent);
  color: #FBF9F4;
}

/* Category pills */
.sf-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}

.sf-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 14px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-paper);
  color: var(--text-muted);
  font-family: inherit;
  font-size: 0.82rem;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.16s ease;
}

.sf-pill:hover {
  border-color: var(--accent-border);
  color: var(--text-strong);
  background: var(--bg-subtle);
}

.sf-pill-count {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  opacity: 0.7;
  font-variant-numeric: tabular-nums;
}

.sf-pill-active {
  background: var(--text-strong);
  border-color: var(--text-strong);
  color: var(--bg-paper);
  font-weight: 600;
}

.sf-pill-active:hover {
  background: var(--text-strong);
  color: var(--bg-paper);
}

.sf-pill-active .sf-pill-count {
  opacity: 0.85;
}

/* Tag chips */
.sf-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.sf-tag {
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: var(--bg-subtle);
  color: var(--text-muted);
  font-family: inherit;
  font-size: 0.76rem;
  cursor: pointer;
  transition: all 0.15s ease;
}

.sf-tag:hover {
  color: var(--accent);
  border-color: var(--accent-border);
  background: var(--accent-soft);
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
  padding-bottom: 12px;
  margin-bottom: 18px;
  border-bottom: 1px solid var(--border);
}

.sf-list-header .section-label {
  margin-bottom: 0;
}

.sf-count {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.sf-count strong {
  color: var(--accent);
}

/* Dish Grid */
.dish-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 20px;
}

.dish-card {
  position: relative;
  display: flex;
  flex-direction: column;
  background: var(--bg-paper);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 20px 22px 16px;
  box-shadow: var(--shadow-sm);
  transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1),
              box-shadow 0.2s ease,
              border-color 0.2s ease;
}

.dish-card::before {
  content: '';
  position: absolute;
  top: 0;
  left: 20px;
  right: 20px;
  height: 2px;
  background: var(--accent);
  opacity: 0;
  border-radius: 0 0 2px 2px;
  transition: opacity 0.2s ease;
}

.dish-card:hover {
  transform: translateY(-2px);
  box-shadow: var(--shadow-hover);
  border-color: var(--accent-border);
}

.dish-card:hover::before {
  opacity: 1;
}

.dish-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}

.dish-card-cat {
  font-family: inherit;
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--bg-subtle);
  color: var(--text-muted);
  border: 1px solid var(--border-subtle);
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}

.dish-card-cat:hover {
  color: var(--accent);
  border-color: var(--accent-border);
  background: var(--accent-soft);
}

.dish-card-date {
  font-family: var(--font-mono);
  font-size: 0.74rem;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.dish-card-body {
  flex: 1;
  margin-bottom: 16px;
}

.dish-card-title {
  font-family: var(--font-serif);
  font-size: 1.28rem;
  font-weight: 600;
  line-height: 1.32;
  letter-spacing: -0.005em;
  color: var(--text-strong);
  margin-bottom: 4px;
}

.dish-card-title a {
  color: inherit;
  text-decoration: none;
}

.dish-card-title a:hover {
  color: var(--accent);
  text-decoration: none;
}

.dish-card-sub {
  font-family: var(--font-serif);
  font-style: italic;
  font-size: 0.86rem;
  color: var(--text-muted);
  line-height: 1.4;
  margin-bottom: 10px;
}

.dish-card-ings {
  font-size: 0.81rem;
  color: var(--text-muted);
  line-height: 1.55;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.dish-card-footer {
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dish-card-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-family: var(--font-mono);
  font-size: 0.74rem;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.meta-dot {
  opacity: 0.45;
}

.dish-tag-chips {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  margin-top: 10px;
}

.dish-tag-chip {
  font-family: inherit;
  font-size: 0.7rem;
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--accent-soft);
  color: var(--accent);
  border: 1px solid transparent;
  cursor: pointer;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}

.dish-tag-chip:hover,
.dish-tag-chip-active {
  background: var(--accent);
  color: #FBF9F4;
}

.dish-lang-links {
  display: inline-flex;
  gap: 3px;
  margin-left: auto;
  font-family: var(--font-mono);
  font-size: 0.7rem;
}

.dish-lang-links a {
  color: var(--text-faint);
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--border-subtle);
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}

.dish-lang-links a:hover,
.dish-lang-links a.active {
  color: var(--accent);
  border-color: var(--accent-border);
  background: var(--accent-soft);
  text-decoration: none;
}

.sf-empty {
  padding: 56px 20px;
  text-align: center;
  color: var(--text-muted);
  font-size: 0.94rem;
  border: 1px dashed var(--border);
  border-radius: var(--radius-lg);
  background: var(--bg-paper);
}

.sf-empty-reset {
  margin-top: 14px;
  padding: 8px 18px;
  font-family: inherit;
  font-size: 0.82rem;
  font-weight: 500;
  color: var(--accent);
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  border-radius: var(--radius);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.sf-empty-reset:hover {
  background: var(--accent);
  color: #FBF9F4;
}

@media (max-width: 640px) {
  .sf-pills,
  .sf-tags {
    flex-wrap: nowrap;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
    margin-left: -16px;
    margin-right: -16px;
    padding-left: 16px;
    padding-right: 16px;
    padding-bottom: 2px;
  }

  .sf-pills::-webkit-scrollbar,
  .sf-tags::-webkit-scrollbar {
    display: none;
  }

  .sf-pill,
  .sf-tag {
    flex-shrink: 0;
  }

  .dish-grid {
    grid-template-columns: 1fr;
    gap: 14px;
  }

  .dish-card {
    padding: 18px 18px 14px;
  }

  .sf-kbd {
    display: none;
  }

  .sf-search {
    padding-right: 14px;
  }
}
</style>
