<script lang="ts">
  import { onMount } from 'svelte';
  import { servingsStore } from '../stores/scaler';

  // ── Props ────────────────────────────────────────────────────────
  export let ingredients: {
    name: string; amount: number | null; unit: string;
    scale: string; note: string;
  }[] = [];
  export let steps: string[] = [];
  export let dishName: string = '';
  export let baseServings: number = 2;
  export let t: {
    enterCooking: string; prepMode: string; cookMode: string;
    prepReady: string; startCooking: string; prev: string; next: string;
    done: string; exit: string; step: string; of: string;
    timer: string; start: string; pause: string; reset: string;
    min: string; timerDone: string; allPrepped: string; tapToExpand: string;
    toTaste: string; servUnit: string;
  };
  // Reactive servings from the shared store (set by Scaler.svelte)
  $: scalerServings = $servingsStore;

  // ── State ────────────────────────────────────────────────────────
  let open = false;
  let mode: 'prep' | 'cook' = 'prep';
  let currentStep = 0;
  let checked: boolean[] = ingredients.map(() => false);
  $: checkedCount = checked.filter(Boolean).length;
  $: prepPct = ingredients.length ? (checkedCount / ingredients.length) * 100 : 0;

  // ── Multi-timer ──────────────────────────────────────────────────
  type TimerInst = {
    id: number; seconds: number; running: boolean;
    expired: boolean; flash: boolean; customMins: string;
    _iv: ReturnType<typeof setInterval> | null;
  };
  let _tidSeq = 0;
  const mkTimer = (): TimerInst =>
    ({ id: _tidSeq++, seconds: 0, running: false, expired: false, flash: false, customMins: '', _iv: null });
  let timers: TimerInst[] = [mkTimer()];
  let timerExpanded = true;
  let audioCtx: AudioContext | null = null;
  let isMobile = false;

  onMount(() => {
    isMobile = window.innerWidth <= 768;
    window.addEventListener('resize', () => { isMobile = window.innerWidth <= 768; });
  });

  // ── Ingredient scaling ───────────────────────────────────────────
  const FRACTIONS: Record<number, string> = {
    0.25:'¼', 0.5:'½', 0.75:'¾', 1.25:'1¼', 1.5:'1½', 1.75:'1¾',
    2.25:'2¼', 2.5:'2½', 2.75:'2¾', 3.25:'3¼', 3.5:'3½', 3.75:'3¾',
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
  // Returns {num, unit} so they can be styled separately
  function scaleAmtParts(ing: typeof ingredients[0], sv = scalerServings): {num: string; unit: string} {
    const mult = baseServings > 0 ? sv / baseServings : 0;
    if (ing.scale === 'to_taste') return {num: t.toTaste, unit: ''};
    if (ing.scale === 'fixed' || ing.amount == null)
      return ing.amount != null ? {num: String(ing.amount), unit: ing.unit} : {num: t.toTaste, unit: ''};
    const raw = ing.amount * mult;
    if (ing.scale === 'discrete') {
      const snapped = Math.max(0.5, Math.round(raw * 2) / 2);
      const w = Math.floor(snapped);
      const numStr = snapped === w ? String(w) : (w === 0 ? '½' : `${w}½`);
      return {num: numStr, unit: ing.unit};
    }
    return {num: fmt(raw), unit: ing.unit};
  }

  // ── Confetti ─────────────────────────────────────────────────────
  // Panicked emoji burst — for timer expiry
  function fireEmojiConfetti() {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:99999;';
    canvas.width = window.innerWidth; canvas.height = window.innerHeight;
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d')!;
    const emojis = ['⏰','🔥','😱','⚡','💥','🚨','😰','⏱'];
    type P = {x:number;y:number;vx:number;vy:number;emoji:string;size:number;angle:number;spin:number};
    const cx = canvas.width/2, cy = canvas.height*0.35;
    // Fewer particles + fixed font size to keep rendering cheap
    const pts: P[] = Array.from({length: 20}, () => ({
      x: cx + (Math.random()-0.5)*120, y: cy + (Math.random()-0.5)*60,
      vx: (Math.random()-0.5)*14, vy: Math.random()*-11 - 2,
      emoji: emojis[Math.floor(Math.random()*emojis.length)],
      size: 28, angle: (Math.random()-0.5)*0.5,
      spin: (Math.random()-0.5)*0.12,
    }));
    ctx.font = '28px serif'; // set once — don't change per particle
    let f = 0;
    function draw() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.globalAlpha = Math.max(0, 1 - f/80);
      for (const p of pts) {
        p.x += p.vx; p.y += p.vy; p.vy += 0.3; p.angle += p.spin;
        ctx.save();
        ctx.translate(p.x, p.y); ctx.rotate(p.angle);
        ctx.fillText(p.emoji, -14, 14);
        ctx.restore();
      }
      if (++f < 80) requestAnimationFrame(draw); else canvas.remove();
    }
    // Defer first draw out of the setInterval callback
    requestAnimationFrame(draw);
  }

  // Side-cannon burst — for cook complete (left + right, 3 salvos)
  function fireSideConfetti() {
    const W = window.innerWidth, H = window.innerHeight;
    const colors = ['#e6a817','#3fb950','#58a6ff','#ff6b6b','#c9d1d9','#bc8cff','#ffd700'];
    type P = {x:number;y:number;vx:number;vy:number;color:string;w:number;h:number;angle:number;spin:number};

    function oneSide(side: 'left'|'right') {
      const canvas = document.createElement('canvas');
      canvas.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:99999;';
      canvas.width = W; canvas.height = H;
      document.body.appendChild(canvas);
      const ctx = canvas.getContext('2d')!;
      const sx = side === 'left' ? -10 : W + 10;
      const dirMult = side === 'left' ? 1 : -1;
      const pts: P[] = Array.from({length: 55}, () => ({
        x: sx, y: H * (0.15 + Math.random()*0.7),
        vx: dirMult * (Math.random()*14 + 5),
        vy: (Math.random()-0.5)*10 - 1,
        color: colors[Math.floor(Math.random()*colors.length)],
        w: Math.random()*12+4, h: Math.random()*6+3,
        angle: Math.random()*Math.PI*2, spin: (Math.random()-0.5)*0.4,
      }));
      let f = 0;
      function draw() {
        ctx.clearRect(0, 0, W, H);
        for (const p of pts) {
          p.x += p.vx; p.y += p.vy; p.vy += 0.28; p.angle += p.spin;
          ctx.save(); ctx.globalAlpha = Math.max(0, 1 - f/95);
          ctx.translate(p.x, p.y); ctx.rotate(p.angle);
          ctx.fillStyle = p.color; ctx.fillRect(-p.w/2, -p.h/2, p.w, p.h);
          ctx.restore();
        }
        if (++f < 95) requestAnimationFrame(draw); else canvas.remove();
      }
      requestAnimationFrame(draw);
    }

    function salvo(n: number) {
      oneSide('left'); oneSide('right');
      if (n > 1) setTimeout(() => salvo(n - 1), 380);
    }
    salvo(3);
  }

  // ── Overlay ──────────────────────────────────────────────────────
  function openOverlay() {
    mode = 'prep';
    currentStep = 0;
    checked = ingredients.map(() => false);
    open = true;
    document.body.style.overflow = 'hidden';
  }
  function closeOverlay() {
    open = false;
    document.body.style.overflow = '';
    timers.forEach(tm => stopInst(tm));
  }

  // ── Cook navigation ──────────────────────────────────────────────
  function goNext() {
    if (currentStep < steps.length - 1) {
      currentStep++;
    } else {
      fireSideConfetti();
      setTimeout(() => closeOverlay(), 2500);
    }
  }
  function goPrev() {
    if (currentStep > 0) currentStep--;
  }

  // ── Timer instance operations ────────────────────────────────────
  function addTime(tm: TimerInst, secs: number) {
    tm.seconds = Math.max(0, tm.seconds) + secs;
    tm.expired = false;
    timers = timers;
    if (!tm.running) startInst(tm);
  }
  function startInst(tm: TimerInst) {
    if (tm.seconds === 0) return;
    tm.expired = false; tm.running = true; timers = timers;
    tm._iv = setInterval(() => {
      if (tm.seconds > 0) {
        tm.seconds--; timers = timers;
      } else {
        stopInst(tm);
        tm.expired = true; tm.flash = true; timers = timers;
        setTimeout(() => { playBeeps(); fireEmojiConfetti(); }, 0);
        setTimeout(() => { tm.flash = false; timers = timers; }, 3500);
      }
    }, 1000);
  }
  function stopInst(tm: TimerInst) {
    if (tm._iv) { clearInterval(tm._iv); tm._iv = null; }
    tm.running = false; timers = timers;
  }
  function toggleInst(tm: TimerInst) {
    if (tm.running) stopInst(tm); else startInst(tm);
  }
  function resetInst(tm: TimerInst) {
    stopInst(tm); tm.seconds = 0; tm.expired = false; timers = timers;
  }
  function addTimerInst() {
    timers = [...timers, mkTimer()];
  }
  function removeTimerInst(id: number) {
    const tm = timers.find(x => x.id === id);
    if (tm) stopInst(tm);
    timers = timers.filter(x => x.id !== id);
  }
  function onCustom(tm: TimerInst) {
    const v = parseInt(tm.customMins);
    if (v > 0) { addTime(tm, v * 60); tm.customMins = ''; timers = timers; }
  }
  function fmtTime(s: number): string {
    return `${String(Math.floor(s / 60)).padStart(2,'0')}:${String(s % 60).padStart(2,'0')}`;
  }
  function playBeeps() {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const beep = (t: number) => {
        const osc = audioCtx!.createOscillator();
        const g   = audioCtx!.createGain();
        osc.connect(g); g.connect(audioCtx!.destination);
        osc.frequency.value = 880; osc.type = 'sine';
        g.gain.setValueAtTime(0.3, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
        osc.start(t); osc.stop(t + 0.25);
      };
      const now = audioCtx!.currentTime;
      beep(now); beep(now + 0.35); beep(now + 0.70);
    } catch {}
  }

  // ── Keyboard ─────────────────────────────────────────────────────
  function onKey(e: KeyboardEvent) {
    if (!open) return;
    if (mode === 'cook') {
      if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); goNext(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); goPrev(); }
      else if (e.key === 'Escape') closeOverlay();
    } else {
      if (e.key === 'Escape') closeOverlay();
    }
  }

  // ── Swipe ────────────────────────────────────────────────────────
  let swipeX = 0;
  function swipeStart(e: TouchEvent) { swipeX = e.touches[0].clientX; }
  function swipeEnd(e: TouchEvent) {
    const dx = e.changedTouches[0].clientX - swipeX;
    if (Math.abs(dx) > 60) { dx < 0 ? goNext() : goPrev(); }
  }

  // ── Slot machine step positions ──────────────────────────────────
  const SLOT_H = 90;
  $: stepStyles = steps.map((_, idx) => {
    const rel = idx - currentStep;
    let scale: number, opacity: number;
    if      (rel === 0)  { scale = 1;    opacity = 1; }
    else if (rel === -1) { scale = 0.75; opacity = 0.28; }
    else if (rel < -1)   { scale = 0.65; opacity = 0; }
    else if (rel === 1)  { scale = 0.80; opacity = 0.65; }
    else if (rel === 2)  { scale = 0.70; opacity = 0.38; }
    else if (rel === 3)  { scale = 0.62; opacity = 0.18; }
    else                 { scale = 0.58; opacity = 0; }
    const offset = rel === 0 ? '' : ` + ${rel * SLOT_H}px`;
    return `transform: translateY(calc(-50%${offset})) scale(${scale}); opacity: ${opacity};`;
  });

  function boldify(text: string): string {
    return text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  }

  // ── Step rendering: ingredient refs + time badges ────────────────
  function timeUnitToSecs(n: number, unit: string): number {
    const u = unit.toLowerCase();
    if (/小时|hours?|hrs?|時間/.test(u)) return n * 3600;
    if (/分钟|分|minutes?|mins?/.test(u)) return n * 60;
    return n; // seconds
  }
  function fmtBadgeLabel(secs: number): string {
    if (secs >= 3600) return `${secs % 3600 === 0 ? secs/3600 : (secs/3600).toFixed(1)}h`;
    if (secs >= 60)   return `${Math.round(secs/60)}min`;
    return `${secs}s`;
  }
  // scalerServings param ensures reactive re-render when servings change
  function renderStep(text: string, _sv: number): string {
    // 1. {{N}} → scaled amount for ingredient at index N in recipe.yaml
    //    Language-neutral: same index works in zh/en/ja step files
    let out = text.replace(/\{\{(\d+)\}\}/g, (_, idx) => {
      const ing = ingredients[parseInt(idx)];
      if (!ing) return `<span class="cm-step-ing-missing">{{${idx}}}</span>`;
      const p = scaleAmtParts(ing, _sv);
      return `<span class="cm-step-ing">${p.num}${p.unit ? `<small>${p.unit}</small>` : ''}</span>`;
    });
    // 2. Boldify **...**
    out = boldify(out);
    // 3. Time patterns → clickable timer badge (keep original text inside)
    out = out.replace(
      /(\d+(?:\.\d+)?)(?:\s*[-~到至]\s*\d+(?:\.\d+)?)?\s*(分钟|小时|秒钟?|minutes?|hours?|mins?|hrs?|seconds?|secs?|分|時間)/gi,
      (match, num, unit) => {
        const secs = timeUnitToSecs(parseFloat(num), unit);
        return `<button class="cm-time-badge" data-secs="${secs}">⏰ ${match.trim()}</button>`;
      }
    );
    return out;
  }
  // renderedSteps computed inline in template for reliable reactivity

  // ── Timer badge click / panel click ──────────────────────────────
  function addTimerFromBadge(secs: number) {
    const tm = mkTimer();
    tm.seconds = secs;
    timers = [...timers, tm];
    startInst(tm);
  }
  function onPanelClick(e: MouseEvent) {
    const badge = (e.target as Element).closest('.cm-time-badge');
    if (badge) {
      const secs = parseInt((badge as HTMLElement).dataset.secs ?? '0');
      if (secs > 0) addTimerFromBadge(secs);
      return; // don't advance step
    }
    goNext();
  }

  $: progressPct = steps.length > 1 ? (currentStep / (steps.length - 1)) * 100 : 100;
</script>

<svelte:window on:keydown={onKey} />

<!-- Entry button -->
<div class="cm-entry">
  <button type="button" class="cm-open-btn" on:click={openOverlay}>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 2c.5 3.5-2.5 5.5-2.5 9a4.5 4.5 0 0 0 9 0c0-2.5-1.5-4.5-2.5-5.5 0 2-1 3-2 3 .5-2.5-.5-5-2-6.5z" />
      <path d="M4 20h16" />
    </svg>
    <span>{t.enterCooking}</span>
  </button>
</div>

{#if open}
<!-- svelte-ignore a11y-click-events-have-key-events -->
<div class="cm-overlay" class:cm-visible={open} role="dialog" aria-modal="true">

  <!-- ═══════════════ PREP MODE ═══════════════ -->
  {#if mode === 'prep'}
  <div class="cm-screen">
    <header class="cm-header">
      <span class="cm-dish-name">{dishName}</span>
      <span class="cm-badge cm-badge-prep">{t.prepMode}</span>
      <div class="cm-srv-ctrl">
        <button class="cm-srv-btn" on:click={() => servingsStore.update(v => Math.max(0.5, Math.round((v - 0.5) * 10) / 10))}>−</button>
        <span class="cm-srv-val">{$servingsStore}{t.servUnit}</span>
        <button class="cm-srv-btn" on:click={() => servingsStore.update(v => Math.round((v + 0.5) * 10) / 10)}>+</button>
      </div>
      <button class="cm-exit-btn" on:click={closeOverlay}>✕</button>
    </header>

    <div class="cm-prep-body">
      <!-- Progress -->
      <div class="cm-prep-progress">
        <div class="cm-prep-progress-row">
          <span class="cm-prep-count">
            {checkedCount} <span class="cm-prep-sep">/</span> {ingredients.length}
          </span>
          <span class="cm-prep-label">{t.prepReady}</span>
        </div>
        <div class="cm-prep-bar-wrap">
          <div class="cm-prep-bar" style="width:{prepPct}%"></div>
        </div>
      </div>

      <!-- Ingredient checklist -->
      <ul class="cm-ing-list">
        {#each ingredients as ing, idx}
          {@const parts = scaleAmtParts(ing, $servingsStore)}
          <!-- svelte-ignore a11y-click-events-have-key-events -->
          <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
          <li
            class="cm-ing-item"
            class:cm-checked={checked[idx]}
            on:click={() => { const c = [...checked]; c[idx] = !c[idx]; checked = c; }}
          >
            <div class="cm-ing-label">
              <span class="cm-ing-check-vis"></span>
              <div class="cm-ing-name-wrap">
                <span class="cm-ing-name">{ing.name}</span>
                {#if ing.note}<span class="cm-ing-note">{ing.note}</span>{/if}
              </div>
              <span class="cm-ing-amt">
                <span class="cm-ing-amt-num">{parts.num}</span>
                {#if parts.unit}<span class="cm-ing-amt-unit">{parts.unit}</span>{/if}
              </span>
            </div>
          </li>
        {/each}
      </ul>
    </div>

    <footer class="cm-footer">
      <button
        class="cm-action-btn"
        class:cm-btn-glow={checkedCount === ingredients.length && ingredients.length > 0}
        on:click={() => { mode = 'cook'; }}
      >{t.startCooking}</button>
    </footer>
  </div>

  <!-- ═══════════════ COOK MODE ═══════════════ -->
  {:else}
  <div class="cm-screen">
    <header class="cm-header">
      <span class="cm-dish-name">{dishName}</span>
      <div class="cm-cook-meta">
        <span class="cm-badge cm-badge-cook">{t.cookMode}</span>
        <span class="cm-step-counter">{t.step} {currentStep + 1}{t.of}{steps.length}</span>
      </div>
      <div class="cm-srv-ctrl">
        <button class="cm-srv-btn" on:click={() => servingsStore.update(v => Math.max(0.5, Math.round((v - 0.5) * 10) / 10))}>−</button>
        <span class="cm-srv-val">{$servingsStore}{t.servUnit}</span>
        <button class="cm-srv-btn" on:click={() => servingsStore.update(v => Math.round((v + 0.5) * 10) / 10)}>+</button>
      </div>
      <button class="cm-exit-btn" on:click={closeOverlay}>✕</button>
    </header>

    <!-- Progress bar -->
    <div class="cm-progress-wrap">
      <div class="cm-progress-bar" style="width:{progressPct}%"></div>
    </div>

    <div class="cm-cook-layout">
      <!-- Steps drum — clicking anywhere advances (except timer badges) -->
      <!-- svelte-ignore a11y-no-static-element-interactions -->
      <!-- svelte-ignore a11y-click-events-have-key-events -->
      <div
        class="cm-steps-panel"
        on:click={onPanelClick}
        on:touchstart={swipeStart}
        on:touchend={swipeEnd}
      >
        <div class="cm-steps-drum">
          {#each steps as step, idx}
            <!-- svelte-ignore a11y-click-events-have-key-events -->
            <div
              class="cm-step"
              class:cm-step-current={idx === currentStep}
              style={stepStyles[idx]}
            >
              <span class="cm-step-num">{idx + 1}</span>
              <div class="cm-step-text">{@html renderStep(step, $servingsStore)}</div>
            </div>
          {/each}
        </div>
      </div>

      <!-- Timer panel (multi-instance) -->
      <aside class="cm-timer-panel">
        <!-- svelte-ignore a11y-no-static-element-interactions -->
        <!-- svelte-ignore a11y-click-events-have-key-events -->
        <div class="cm-timer-header"
          on:click={() => { if (isMobile) timerExpanded = !timerExpanded; }}
          role="button" tabindex="0"
          on:keydown={(e) => e.key==='Enter' && isMobile && (timerExpanded=!timerExpanded)}
        ><span>{t.timer}</span></div>

        <div class="cm-timer-body" class:cm-timer-open={timerExpanded || !isMobile}>
          {#each timers as tm (tm.id)}
            <div class="cm-timer-inst" class:cm-timer-inst-expired={tm.expired}>

              <div class="cm-timer-inst-top">
                <div
                  class="cm-timer-display"
                  class:cm-timer-expired={tm.expired}
                  class:cm-timer-flashing={tm.flash}
                >{fmtTime(tm.seconds)}</div>
                {#if timers.length > 1}
                  <button class="cm-timer-remove" on:click={() => removeTimerInst(tm.id)}>✕</button>
                {/if}
              </div>

              <div class="cm-timer-presets">
                <button class="cm-preset-btn" on:click={() => addTime(tm, 30)}>+30s</button>
                {#each [1,3,5,10] as m}
                  <button class="cm-preset-btn" on:click={() => addTime(tm, m * 60)}>+{m}m</button>
                {/each}
              </div>

              <div class="cm-timer-custom">
                <input type="number" min="1" max="99" placeholder="—"
                  bind:value={tm.customMins}
                  on:change={() => onCustom(tm)}
                  class="cm-custom-input" />
                <span>{t.min}</span>
              </div>

              <div class="cm-timer-controls">
                <button class="cm-timer-btn cm-btn-start"
                  on:click={() => toggleInst(tm)}
                  disabled={tm.seconds === 0 && !tm.running}
                >{tm.running ? t.pause : t.start}</button>
                <button class="cm-timer-btn cm-btn-reset" on:click={() => resetInst(tm)}>{t.reset}</button>
              </div>
            </div>
          {/each}

          <button class="cm-add-timer-btn" on:click={addTimerInst}>＋ {t.timer}</button>
        </div>
      </aside>
    </div>

    <footer class="cm-footer cm-cook-footer">
      <button class="cm-nav-btn" disabled={currentStep === 0} on:click={goPrev}>{t.prev}</button>
      <span class="cm-step-display">{currentStep + 1} {t.of} {steps.length}</span>
      <button
        class="cm-nav-btn"
        class:cm-btn-done={currentStep >= steps.length - 1}
        on:click={goNext}
      >{currentStep >= steps.length - 1 ? '🎉 ' + t.done : t.next}</button>
    </footer>
  </div>
  {/if}

</div>
{/if}

<style>
/* ── Entry ───────────────────────────────────────────────────────── */
.cm-entry { margin: 0; }
.cm-open-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  background: var(--accent);
  border: 1px solid var(--accent);
  color: #FBF9F4;
  font-family: var(--font-sans);
  font-size: 0.86rem;
  font-weight: 600;
  padding: 9px 18px;
  border-radius: 999px;
  cursor: pointer;
  box-shadow: var(--shadow-sm);
  transition: background 0.16s ease, transform 0.16s ease, box-shadow 0.16s ease;
  letter-spacing: 0.02em;
  min-height: 40px;
}
.cm-open-btn:hover {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
  transform: translateY(-1px);
  box-shadow: 0 4px 14px rgba(181, 82, 51, 0.28);
}

/* ── Overlay (Warm Charcoal Culinary Focus Theme) ────────────────── */
.cm-overlay {
  --bg:           #171411;
  --bg-surface:   #201C17;
  --bg-elevated:  #2A251F;
  --border:       #3B342C;
  --text:         #F4EFE6;
  --text-muted:   #A79C8F;
  --accent:       #E27D56;
  --green:        #6FA67A;
  --red:          #E05D54;
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
  display: flex;
  flex-direction: column;
  animation: cm-fade-in 0.22s ease forwards;
}
@keyframes cm-fade-in { from { opacity: 0 } to { opacity: 1 } }

/* ── Screen ──────────────────────────────────────────────────────── */
.cm-screen {
  display: flex;
  flex-direction: column;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
}

/* ── Header ──────────────────────────────────────────────────────── */
.cm-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 20px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
  min-height: 52px;
}
.cm-dish-name {
  flex: 1;
  font-family: var(--font-serif);
  font-weight: 600;
  font-size: 1.12rem;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cm-cook-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.cm-badge {
  font-size: 0.72rem;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  padding: 2px 8px;
  border-radius: var(--radius);
  font-weight: 700;
  flex-shrink: 0;
}
.cm-badge-prep {
  background: rgba(63,185,80,0.12);
  color: var(--green);
  border: 1px solid var(--green);
}
.cm-badge-cook {
  background: rgba(230,168,23,0.12);
  color: var(--accent);
  border: 1px solid var(--accent);
}
.cm-step-counter {
  font-size: 0.8rem;
  color: var(--text-muted);
  flex-shrink: 0;
}
.cm-exit-btn {
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text-muted);
  width: 32px; height: 32px;
  border-radius: var(--radius);
  cursor: pointer;
  font-size: 0.9rem;
  display: flex; align-items: center; justify-content: center;
  flex-shrink: 0;
  transition: border-color 0.15s, color 0.15s;
}
.cm-exit-btn:hover { border-color: var(--red); color: var(--red); }

/* ── Servings stepper (inside cooking mode) ──────────────────────── */
.cm-srv-ctrl {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.cm-srv-btn {
  width: 28px; height: 28px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font-size: 1.1rem;
  line-height: 1;
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: border-color 0.15s, background 0.15s;
  padding: 0;
}
.cm-srv-btn:hover { border-color: var(--accent); background: rgba(230,168,23,0.08); }
.cm-srv-val {
  font-size: 0.82rem;
  font-variant-numeric: tabular-nums;
  min-width: 28px;
  text-align: center;
  color: var(--text-muted);
}

/* ── Progress bar (cook) ─────────────────────────────────────────── */
.cm-progress-wrap {
  height: 3px;
  background: var(--bg-elevated);
  flex-shrink: 0;
}
.cm-progress-bar {
  height: 100%;
  background: var(--accent);
  transition: width 0.4s ease;
}

/* ── Prep body ───────────────────────────────────────────────────── */
.cm-prep-body {
  flex: 1;
  overflow-y: auto;
  padding: 24px 20px;
  max-width: 700px;
  width: 100%;
  margin: 0 auto;
}
.cm-prep-progress {
  margin-bottom: 20px;
  padding: 12px 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
.cm-prep-progress-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 10px;
}
.cm-prep-count {
  font-size: 1.1rem;
  font-weight: 700;
  color: var(--accent);
}
.cm-prep-sep { color: var(--text-muted); font-weight: 400; margin: 0 4px; }
.cm-prep-label {
  font-size: 0.78rem;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}
.cm-prep-bar-wrap {
  height: 4px;
  background: var(--border);
  border-radius: 2px;
  overflow: hidden;
}
.cm-prep-bar {
  height: 100%;
  background: var(--accent);
  border-radius: 2px;
  transition: width 0.4s cubic-bezier(0.4,0,0.2,1);
}

/* ── Ingredient list ─────────────────────────────────────────────── */
.cm-ing-list {
  list-style: none;
  padding: 0; margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.cm-ing-item {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-elevated);
  transition: border-color 0.25s, background 0.25s, opacity 0.3s;
  overflow: hidden;
}
.cm-ing-item.cm-checked {
  background: rgba(63,185,80,0.06);
  border-color: rgba(63,185,80,0.35);
  opacity: 0.65;
}
.cm-ing-label {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  cursor: pointer;
  min-height: 52px;
  user-select: none;
}
.cm-ing-label:hover { background: rgba(255,255,255,0.03); }

/* Custom checkbox visual */
@keyframes cm-pop {
  0%  { transform: scale(1); }
  40% { transform: scale(1.25); }
  100%{ transform: scale(1); }
}
.cm-ing-check-vis {
  width: 22px;
  min-width: 22px;
  height: 22px;
  border: 2px solid var(--border);
  border-radius: 5px;
  background: var(--bg);
  position: relative;
  transition: border-color 0.2s, background 0.2s;
  flex-shrink: 0;
}
.cm-ing-check-vis::after {
  content: '';
  position: absolute;
  left: 5px; top: 2px;
  width: 6px; height: 11px;
  border: 2px solid transparent;
  border-top: none; border-left: none;
  transform: rotate(45deg) scale(0);
  transform-origin: center center;
  transition: transform 0.18s ease 0.04s, border-color 0.15s;
}
.cm-checked .cm-ing-check-vis {
  background: var(--green);
  border-color: var(--green);
  animation: cm-pop 0.28s ease forwards;
}
.cm-checked .cm-ing-check-vis::after {
  border-color: #0d1117;
  transform: rotate(45deg) scale(1);
}

/* Name + note */
.cm-ing-name-wrap {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.cm-ing-name {
  color: var(--text);
  font-size: 0.95rem;
  font-weight: 600;
  transition: color 0.25s;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cm-checked .cm-ing-name {
  color: var(--text-muted);
  text-decoration: line-through;
  text-decoration-color: var(--green);
}
.cm-ing-note {
  font-size: 0.78rem;
  color: var(--text-muted);
  font-style: italic;
}

/* Amount pill */
.cm-ing-amt {
  display: flex;
  align-items: baseline;
  gap: 2px;
  white-space: nowrap;
  flex-shrink: 0;
  color: var(--accent);
  background: rgba(230,168,23,0.1);
  border: 1px solid rgba(230,168,23,0.25);
  padding: 4px 10px;
  border-radius: 12px;
  transition: color 0.25s, background 0.25s, border-color 0.25s;
}
.cm-ing-amt-num {
  font-weight: 800;
  font-size: 1.05rem;
  line-height: 1;
}
.cm-ing-amt-unit {
  font-weight: 500;
  font-size: 0.75rem;
  opacity: 0.85;
}
.cm-checked .cm-ing-amt {
  color: var(--text-muted);
  background: transparent;
  border-color: var(--border);
}

/* ── Footer ──────────────────────────────────────────────────────── */
.cm-footer {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 14px 20px;
  padding-bottom: calc(14px + env(safe-area-inset-bottom, 0px));
  background: var(--bg-surface);
  border-top: 1px solid var(--border);
  gap: 16px;
  flex-shrink: 0;
}
.cm-cook-footer { justify-content: space-between; }

.cm-action-btn {
  background: var(--bg-elevated);
  border: 2px solid var(--accent);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 1rem;
  font-weight: 700;
  padding: 10px 28px;
  border-radius: var(--radius);
  cursor: pointer;
  transition: background 0.15s, color 0.15s, box-shadow 0.2s;
  letter-spacing: 0.04em;
  min-height: 48px;
}
.cm-action-btn:hover { background: var(--accent); color: #0d1117; }
@keyframes cm-pulse {
  0%,100% { box-shadow: 0 0 10px rgba(230,168,23,0.4); }
  50%      { box-shadow: 0 0 24px rgba(230,168,23,0.7); }
}
.cm-btn-glow { animation: cm-pulse 2s ease-in-out infinite; }

.cm-nav-btn {
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  color: var(--text);
  font-family: var(--font-sans);
  font-size: 0.94rem;
  font-weight: 600;
  padding: 10px 22px;
  border-radius: 999px;
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s, background 0.15s;
  min-height: 48px; min-width: 112px;
}
.cm-nav-btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.cm-nav-btn:disabled { opacity: 0.3; cursor: default; }
.cm-btn-done { border-color: var(--green); color: var(--green); }
.cm-step-display { color: var(--text-muted); font-size: 0.85rem; flex-shrink: 0; }

/* ── Cook layout ─────────────────────────────────────────────────── */
.cm-cook-layout {
  display: flex;
  flex: 1;
  overflow: hidden;
}

/* ── Step drum ───────────────────────────────────────────────────── */
.cm-steps-panel {
  flex: 1;
  position: relative;
  overflow: hidden;
  -webkit-mask-image: linear-gradient(
    to bottom, transparent 0%, black 18%, black 82%, transparent 100%);
  mask-image: linear-gradient(
    to bottom, transparent 0%, black 18%, black 82%, transparent 100%);
}
/* Center highlight rail */
.cm-steps-panel::before {
  content: '';
  position: absolute;
  left: 20px; right: 20px;
  top: 50%;
  height: 90px;
  transform: translateY(-50%);
  background: var(--bg-elevated);
  border: 1px solid rgba(230,168,23,0.18);
  border-left: 3px solid rgba(230,168,23,0.55);
  border-radius: var(--radius);
  pointer-events: none;
  z-index: 0;
}
/* Steps anchor at panel center */
.cm-steps-drum {
  position: absolute;
  top: 50%;
  left: 0; right: 0;
  height: 0;
}
.cm-step {
  position: absolute;
  left: 24px; right: 24px;
  top: 0;
  display: flex;
  gap: 14px;
  align-items: flex-start;
  padding: 14px 20px;
  border-radius: var(--radius);
  border-left: 3px solid transparent;
  transform-origin: center center;
  transition: transform 0.42s cubic-bezier(0.4,0,0.2,1), opacity 0.38s ease,
              background 0.25s, border-color 0.25s;
  cursor: default;
  will-change: transform, opacity;
  z-index: 5;
}
.cm-step-current {
  border-left-color: var(--accent);
  box-shadow: 0 2px 16px rgba(0,0,0,0.4);
  cursor: pointer;
  z-index: 10;
}
.cm-step-num {
  font-weight: 700;
  color: var(--text-muted);
  min-width: 24px;
  flex-shrink: 0;
  font-size: 0.82rem;
  padding-top: 3px;
  transition: color 0.25s;
}
.cm-step-current .cm-step-num { color: var(--accent); }
.cm-step-text {
  flex: 1;
  color: var(--text-muted);
  font-size: 0.93rem;
  line-height: 1.55;
  transition: color 0.25s, font-size 0.25s;
}
.cm-step-current .cm-step-text {
  color: var(--text);
  font-size: 1.24rem;
  line-height: 1.72;
}
.cm-step-text :global(strong) { color: inherit; font-weight: 700; }

/* Time badge inside step text */
.cm-step-text :global(.cm-time-badge) {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  background: rgba(88,166,255,0.12);
  border: 1px solid rgba(88,166,255,0.35);
  color: #58a6ff;
  font-family: var(--font-mono);
  font-size: 0.8em;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 10px;
  cursor: pointer;
  vertical-align: middle;
  transition: background 0.15s, border-color 0.15s;
  line-height: 1.6;
}
.cm-step-text :global(.cm-time-badge:hover) {
  background: rgba(88,166,255,0.22);
  border-color: rgba(88,166,255,0.6);
}

/* Inline scaled ingredient amount */
.cm-step-text :global(.cm-step-ing) {
  display: inline-flex;
  align-items: baseline;
  gap: 1px;
  background: rgba(230,168,23,0.12);
  border: 1px solid rgba(230,168,23,0.3);
  color: var(--accent);
  font-weight: 700;
  padding: 0 6px;
  border-radius: 8px;
  font-size: 0.9em;
  vertical-align: middle;
}
.cm-step-text :global(.cm-step-ing small) {
  font-size: 0.78em;
  opacity: 0.8;
  font-weight: 500;
}
.cm-step-text :global(.cm-step-ing-missing) {
  color: var(--red);
  font-size: 0.8em;
}

/* ── Timer ───────────────────────────────────────────────────────── */
.cm-timer-panel {
  width: 240px;
  flex-shrink: 0;
  background: var(--bg-surface);
  border-left: 1px solid var(--border);
  display: flex;
  flex-direction: column;
}
.cm-timer-header {
  padding: 14px 16px 10px;
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--text-muted);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.cm-timer-body {
  flex: 1;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
  display: none;
}
.cm-timer-open { display: flex !important; }
/* Timer instance card */
.cm-timer-inst {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border);
}
.cm-timer-inst:last-of-type { border-bottom: none; }
.cm-timer-inst-expired { background: rgba(248,81,73,0.04); border-radius: var(--radius); }

.cm-timer-inst-top {
  display: flex;
  align-items: center;
  gap: 8px;
}
.cm-timer-remove {
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text-muted);
  width: 24px; height: 24px;
  border-radius: var(--radius);
  cursor: pointer;
  font-size: 0.7rem;
  flex-shrink: 0;
  transition: border-color 0.15s, color 0.15s;
  display: flex; align-items: center; justify-content: center;
}
.cm-timer-remove:hover { border-color: var(--red); color: var(--red); }

.cm-add-timer-btn {
  width: 100%;
  background: transparent;
  border: 1px dashed var(--border);
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 0.8rem;
  padding: 7px 0;
  border-radius: var(--radius);
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s;
  margin-top: 4px;
}
.cm-add-timer-btn:hover { border-color: var(--accent); color: var(--accent); }

.cm-timer-display {
  flex: 1;
  font-size: 2.2rem;
  font-weight: 700;
  text-align: center;
  color: var(--text);
  font-variant-numeric: tabular-nums;
  padding: 6px 0;
  transition: color 0.3s;
}
.cm-timer-expired { color: var(--red) !important; }
@keyframes cm-flash-timer {
  0%,100% { color: var(--red); }
  50%      { color: #fff; opacity: 0.7; }
}
.cm-timer-flashing { animation: cm-flash-timer 0.45s ease infinite; }
.cm-timer-presets {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 6px;
}
.cm-preset-btn {
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 0.85rem;
  padding: 6px 0;
  border-radius: var(--radius);
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s;
  min-height: 36px;
}
.cm-preset-btn:hover { border-color: var(--accent); color: var(--accent); }
.cm-timer-custom {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.8rem;
  color: var(--text-muted);
}
.cm-custom-input {
  flex: 1;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 0.9rem;
  padding: 6px 10px;
  border-radius: var(--radius);
  min-height: 36px;
  -moz-appearance: textfield;
}
.cm-custom-input::-webkit-inner-spin-button,
.cm-custom-input::-webkit-outer-spin-button { -webkit-appearance: none; }
.cm-custom-input:focus { outline: none; border-color: var(--accent); }
.cm-timer-controls { display: flex; gap: 8px; }
.cm-timer-btn {
  flex: 1;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 0.85rem;
  padding: 7px 0;
  border-radius: var(--radius);
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s;
  min-height: 36px;
}
.cm-timer-btn:disabled { opacity: 0.3; cursor: default; }
.cm-btn-start { border-color: var(--accent); color: var(--accent); }
.cm-btn-start:hover:not(:disabled) { background: rgba(230,168,23,0.15); }
.cm-btn-reset:hover { border-color: var(--text-muted); color: var(--text); }

/* ── Mobile ──────────────────────────────────────────────────────── */
@media (max-width: 768px) {
  .cm-header { padding: 10px 14px; min-height: 48px; }
  .cm-dish-name { font-size: 0.9rem; }
  .cm-cook-layout { flex-direction: column; }
  .cm-steps-panel { flex: 1; min-height: 260px; }
  .cm-steps-panel::before { left: 12px; right: 12px; }
  .cm-step { left: 16px; right: 16px; }
  .cm-step-current .cm-step-text { font-size: 1.05rem; }
  .cm-timer-panel {
    width: 100%;
    border-left: none;
    border-top: 1px solid var(--border);
    flex-shrink: 0;
  }
  .cm-timer-header {
    cursor: pointer;
    padding: 10px 16px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    user-select: none;
  }
  .cm-timer-header::after {
    content: '▲';
    font-size: 0.7rem;
    color: var(--text-muted);
  }
  .cm-timer-body { max-height: 280px; }
  .cm-footer {
    padding: 10px 14px;
    padding-bottom: calc(10px + env(safe-area-inset-bottom, 0px));
  }
  .cm-nav-btn { min-width: 80px; font-size: 0.85rem; padding: 8px 12px; }
  .cm-prep-body { padding: 16px 14px; }
  .cm-ing-label { padding: 12px 14px; min-height: 52px; }
}
</style>
