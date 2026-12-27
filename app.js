/* ==========================================================================
   KOMPAS — Core Application Logic (Offline-first, Zero-Guilt Action Compass)
   ========================================================================== */

(() => {
  'use strict';

  const STORAGE_KEY = 'kompas.v1.state';
  const CIRCUMFERENCE = 2 * Math.PI * 96; // 603.19
  const MINUTE_OPTIONS = [10, 15, 20, 25, 30, 45, 60];

  const CATEGORIES = {
    vacib: { label: 'Vacib', tagClass: 'tag-vacib', fillClass: 'fill-vacib' },
    inkisaf: { label: 'İnkişaf', tagClass: 'tag-inkisaf', fillClass: 'fill-inkisaf' },
    hobbi: { label: 'Hobbi', tagClass: 'tag-hobbi', fillClass: 'fill-hobbi' },
    kicik: { label: 'Kiçik iş', tagClass: 'tag-kicik', fillClass: 'fill-kicik' }
  };

  const ENERGY_LEVELS = {
    low: { label: 'Yorğunam', rank: 1 },
    medium: { label: 'Normal', rank: 2 },
    high: { label: 'Yaxşıyam', rank: 3 }
  };

  const DEMO_ITEMS = [
    {
      title: 'Günün əsas tapşırığı',
      category: 'vacib',
      energy: 'medium',
      minutes: 25,
      microStep: 'Sadəcə faylı aç və 1 kiçik hissəni gözdən keçir (5 dəq).',
      note: 'Böyük görünəndə ilk 5 dəqiqəni seç.'
    },
    {
      title: 'Yeni bacarıq məşqi',
      category: 'inkisaf',
      energy: 'medium',
      minutes: 15,
      microStep: '1 qısa video və ya 3 məşq sualı et.',
      note: ''
    },
    {
      title: 'Oxumaq və ya izləmək',
      category: 'hobbi',
      energy: 'low',
      minutes: 25,
      microStep: 'Kitabdan cəmi 5 səhifə oxu və ya 1 bölüm aç.',
      note: 'Özünə ayırdığın vaxt da vaxtdır.'
    },
    {
      title: 'Xırda təxirə salınan iş',
      category: 'kicik',
      energy: 'low',
      minutes: 10,
      microStep: 'Sadəcə 1 mesaj yaz və ya 1 seçimi siyahıya at.',
      note: ''
    }
  ];

  /* ---------------- State ---------------- */
  let state = loadState();

  const ui = {
    activeView: 'kompas',
    selectedTime: 15,
    selectedEnergy: 'medium',
    selectedCat: 'all',
    planMode: 'single', // 'single' | 'block'
    anbarFilter: 'all',
    anbarSearch: '',
    dumpCat: 'hobbi',

    // Two-step safe confirmations
    deleteArmedForId: null,
    deleteArmTimer: null,
    clearVaultArmed: false,
    clearVaultTimer: null,

    // Current suggestion
    currentCardId: null,
    seenInRoll: [],
    rerollCount: 0,
    currentBlock: [], // [{ cardId, minutes }]

    // Active focus session (wall-clock accurate across locked phone screens)
    focus: {
      active: false,
      cardId: null,
      blockQueue: null, // array of { cardId, minutes } or null
      blockIndex: 0,
      targetSeconds: 300,
      remainingSeconds: 300,
      elapsedSeconds: 0,
      lastTickAt: null,
      paused: false,
      wasPausedBeforeModal: false,
      checkpointReached: false,
      timerId: null,
      wakeLock: null
    }
  };

  /* ---------------- Persistence ---------------- */
  function defaultState() {
    return {
      version: 1,
      theme: 'light',
      soundEnabled: true,
      items: [],
      logs: [] // { id, cardId, title, category, minutes, timestamp, dateKey }
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        ...defaultState(),
        ...parsed,
        items: Array.isArray(parsed.items) ? parsed.items : [],
        logs: Array.isArray(parsed.logs) ? parsed.logs : []
      };
    } catch {
      return defaultState();
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      showToast('Yaddaşa yazmaq mümkün olmadı.');
    }
  }

  /* ---------------- Helpers ---------------- */
  function uid() {
    return 'k_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function snapMinutesOption(val) {
    const n = Number(val) || 15;
    let best = MINUTE_OPTIONS[0];
    let minDiff = Math.abs(n - best);
    for (const opt of MINUTE_OPTIONS) {
      const diff = Math.abs(n - opt);
      if (diff < minDiff) {
        minDiff = diff;
        best = opt;
      }
    }
    return best;
  }

  function dateKeyOf(d = new Date()) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function formatAzDate(d = new Date()) {
    const days = ['Bazar', 'Bazar ertəsi', 'Çərşənbə axşamı', 'Çərşənbə', 'Cümə axşamı', 'Cümə', 'Şənbə'];
    const months = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avqust', 'sentyabr', 'oktyabr', 'noyabr', 'dekabr'];
    return `${days[d.getDay()]}, ${d.getDate()} ${months[d.getMonth()]}`;
  }

  function greetingForHour(hour) {
    if (hour < 6) return 'SAKİT GECƏ';
    if (hour < 12) return 'SABAHIN XEYİR';
    if (hour < 18) return 'GÜNÜN ORTASI';
    return 'AXŞAM SAKİTLİYİ';
  }

  function activeItems() {
    return state.items.filter((it) => !it.archived);
  }

  function getItem(id) {
    return state.items.find((it) => it.id === id);
  }

  function effectiveStep(item) {
    if (item.microStep && item.microStep.trim()) return item.microStep.trim();
    return 'Sadəcə aç və 3 dəqiqə gözdən keçir — başlamaq kifayətdir.';
  }

  function formatMMSS(totalSec) {
    const s = Math.max(0, Math.ceil(totalSec));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  /* ---------------- Soft Web Audio Chime (no context leak) ---------------- */
  function playGentleChime() {
    if (!state.soundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const notes = [523.25, 659.25, 783.99]; // C5 - E5 - G5 soft chord
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.14);
        gain.gain.setValueAtTime(0.0001, now + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.09, now + idx * 0.14 + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 1.1);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 1.15);
      });
      setTimeout(() => {
        if (ctx && typeof ctx.close === 'function') {
          ctx.close().catch(() => {});
        }
      }, 1600);
    } catch {
      // Ignore audio errors on restricted devices
    }
  }

  /* ---------------- Screen Wake Lock (optional mobile enhancement) ---------------- */
  async function acquireWakeLock() {
    if (!('wakeLock' in navigator) || ui.focus.paused || !ui.focus.active) return;
    try {
      if (ui.focus.wakeLock) return;
      ui.focus.wakeLock = await navigator.wakeLock.request('screen');
      ui.focus.wakeLock.addEventListener('release', () => {
        ui.focus.wakeLock = null;
      });
    } catch {
      // Silently ignore if disallowed or unsupported
    }
  }

  function releaseWakeLock() {
    if (ui.focus.wakeLock) {
      ui.focus.wakeLock.release().catch(() => {});
      ui.focus.wakeLock = null;
    }
  }

  /* ---------------- Compass Picker Algorithm ---------------- */
  function scoreItem(item, targetTime, targetEnergy) {
    let score = 50;
    const itemRank = ENERGY_LEVELS[item.energy]?.rank || 2;
    const userRank = ENERGY_LEVELS[targetEnergy]?.rank || 2;

    // Energy compatibility
    if (itemRank === userRank) score += 24;
    else if (itemRank < userRank) score += 12;
    else if (itemRank - userRank === 1) score -= 28;
    else score -= 54;

    // Strict time fit priority
    const itemMin = Number(item.minutes) || 15;
    if (itemMin <= targetTime) score += 30;
    else if (itemMin <= targetTime + 10) score -= 8;
    else score -= 34;

    // Gentle rotation: items not touched recently get a boost so nothing is forgotten
    if (!item.lastTouchedAt) {
      score += 14;
    } else {
      const daysSince = (Date.now() - item.lastTouchedAt) / (1000 * 60 * 60 * 24);
      score += Math.min(20, daysSince * 4);
    }

    score += Math.random() * 11;
    return score;
  }

  function pickSingleCard(excludeIds = [], notifyFallback = false) {
    let pool = activeItems();
    if (pool.length === 0) return { item: null, poolSize: 0 };

    if (ui.selectedCat !== 'all') {
      const catPool = pool.filter((it) => it.category === ui.selectedCat);
      if (catPool.length > 0) {
        pool = catPool;
      } else if (notifyFallback) {
        const catLabel = CATEGORIES[ui.selectedCat]?.label || 'Seçilmiş';
        showToast(`"${catLabel}" sahəsində aktiv kart yoxdur — digərlərindən seçildi.`);
      }
    }

    // Prefer items whose duration fits targetTime when available
    const timeFitting = pool.filter((it) => (Number(it.minutes) || 15) <= ui.selectedTime);
    if (timeFitting.length > 0) {
      pool = timeFitting;
    }

    // If tired, prefer non-high-energy if available
    if (ui.selectedEnergy === 'low') {
      const gentle = pool.filter((it) => it.energy !== 'high');
      if (gentle.length > 0) pool = gentle;
    }

    const poolSize = pool.length;
    let candidates = pool.filter((it) => !excludeIds.includes(it.id));
    if (candidates.length === 0) {
      ui.seenInRoll = [];
      candidates = pool;
    }

    candidates.sort((a, b) => scoreItem(b, ui.selectedTime, ui.selectedEnergy) - scoreItem(a, ui.selectedTime, ui.selectedEnergy));
    return { item: candidates[0], poolSize };
  }

  function slotDurationForItem(item, totalBudget, isLastHobbi = false) {
    const raw = Number(item.minutes) || 20;
    if (item.category === 'kicik') return Math.min(raw, 15);
    if (totalBudget >= 120) {
      if (isLastHobbi) return Math.min(Math.max(raw, 25), 45);
      return Math.min(raw, 30);
    }
    return Math.min(raw, 25);
  }

  function buildMiniBlock() {
    const allActive = activeItems();
    if (allActive.length === 0) return [];

    let pool = allActive;
    if (ui.selectedCat !== 'all') {
      const catPool = allActive.filter((it) => it.category === ui.selectedCat);
      if (catPool.length >= 2) {
        pool = catPool;
      } else if (catPool.length === 1) {
        showToast('Bu sahədə yalnız 1 kart var — balans üçün digər sahələrdən də əlavə edildi.');
      } else {
        showToast('Bu sahədə aktiv kart yoxdur — qarışıq balans quruldu.');
      }
    }

    const totalBudget = ui.selectedTime; // 60 or 120
    const slotCount = totalBudget >= 120 ? Math.min(3, pool.length) : Math.min(2, pool.length);

    let desiredCats;
    if (ui.selectedCat !== 'all' && pool !== allActive) {
      desiredCats = Array(slotCount).fill(ui.selectedCat);
    } else if (slotCount === 3) {
      desiredCats = ui.selectedEnergy === 'low'
        ? ['kicik', 'hobbi', 'inkisaf']
        : ['vacib', 'inkisaf', 'hobbi'];
    } else {
      desiredCats = ui.selectedEnergy === 'low'
        ? ['kicik', 'hobbi']
        : ['vacib', 'hobbi'];
    }

    const usedIds = new Set();
    const chosen = [];

    for (let i = 0; i < slotCount; i++) {
      const wantCat = desiredCats[i];
      let candidates = pool.filter((it) => !usedIds.has(it.id) && it.category === wantCat);
      if (candidates.length === 0) {
        candidates = pool.filter((it) => !usedIds.has(it.id));
      }
      if (candidates.length === 0) break;

      if (ui.selectedEnergy === 'low') {
        const gentle = candidates.filter((it) => it.energy !== 'high');
        if (gentle.length > 0) candidates = gentle;
      }

      const slotTime = Math.round(totalBudget / slotCount);
      candidates.sort((a, b) => scoreItem(b, slotTime, ui.selectedEnergy) - scoreItem(a, slotTime, ui.selectedEnergy));
      const pick = candidates[0];
      usedIds.add(pick.id);
      chosen.push(pick);
    }

    return chosen.map((item, idx) => {
      const isLastHobbi = idx === chosen.length - 1 && item.category === 'hobbi';
      return {
        cardId: item.id,
        minutes: slotDurationForItem(item, totalBudget, isLastHobbi)
      };
    });
  }

  /* ---------------- DOM References ---------------- */
  const $ = (id) => document.getElementById(id);

  /* ---------------- Rendering ---------------- */
  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
    $('themeIcon').textContent = state.theme === 'dark' ? '☀' : '☾';
    const meta = $('metaThemeColor');
    if (meta) meta.setAttribute('content', state.theme === 'dark' ? '#0A261B' : '#F7F4D5');
  }

  function renderMasthead() {
    const now = new Date();
    $('mastheadDate').textContent = formatAzDate(now);
    $('greetingEyebrow').textContent = greetingForHour(now.getHours());
  }

  function syncVisibleResultsWithVault() {
    if (!$('singleResultCard').hidden) {
      const current = ui.currentCardId ? getItem(ui.currentCardId) : null;
      if (!current || current.archived) {
        $('singleResultCard').hidden = true;
        ui.currentCardId = null;
      } else {
        showSingleResult(current);
        return;
      }
    }
    if (!$('blockResultCard').hidden) {
      const validSlots = ui.currentBlock.filter((s) => {
        const it = getItem(s.cardId);
        return it && !it.archived;
      });
      if (validSlots.length === 0) {
        $('blockResultCard').hidden = true;
        ui.currentBlock = [];
      } else {
        showBlockResult(validSlots);
        return;
      }
    }
  }

  function renderHomeState() {
    const items = activeItems();
    const hasItems = items.length > 0;

    $('homeEmptyState').hidden = hasItems;
    $('navAnbarCount').textContent = String(items.length);

    if (!hasItems) {
      $('singleResultCard').hidden = true;
      $('blockResultCard').hidden = true;
    }

    const showingResult = !$('singleResultCard').hidden || !$('blockResultCard').hidden;
    $('compassControls').hidden = !hasItems || showingResult;

    const isLong = ui.selectedTime >= 60 && items.length >= 2;
    $('planModeSwitch').hidden = !isLong;
    if (!isLong) {
      ui.planMode = 'single';
    }
    syncModeUI();

    if (!hasItems) {
      $('vaultWhisper').textContent = '';
    } else if (showingResult) {
      const shownCount = !$('blockResultCard').hidden ? ui.currentBlock.length : 1;
      const rest = Math.max(0, items.length - shownCount);
      $('vaultWhisper').textContent = rest > 0
        ? `Qalan ${rest} iş Anbarda güvəndədir — indi yalnız bu an.`
        : 'Bütün diqqətin yalnız bu addımdadır.';
    } else {
      $('vaultWhisper').textContent = `Anbarda ${items.length} iş səni gözləyir — hamısını birdən düşünməyə ehtiyac yoxdur.`;
    }
  }

  function syncModeUI() {
    const isBlock = ui.planMode === 'block';
    $('modeHint').textContent = isBlock ? 'Mini-Blok (2–3 iş)' : 'Tək fokus';
    $('spinBtnLabel').textContent = isBlock ? 'Balanslı Mini-Blok qur' : 'Mənə yön göstər';
    document.querySelectorAll('#planModeSwitch .mini-seg').forEach((btn) => {
      btn.classList.toggle('is-selected', btn.dataset.planmode === ui.planMode);
    });
  }

  function spinCompassIcon() {
    const svg = $('brandCompass');
    svg.classList.remove('is-spinning');
    void svg.offsetWidth;
    svg.classList.add('is-spinning');
  }

  function showSingleResult(item) {
    if (!item) return;
    ui.currentCardId = item.id;
    const cat = CATEGORIES[item.category] || CATEGORIES.hobbi;
    const en = ENERGY_LEVELS[item.energy] || ENERGY_LEVELS.medium;

    const tag = $('resCatTag');
    tag.textContent = cat.label;
    tag.className = `ink-tag ${cat.tagClass}`;

    $('resMeta').textContent = `${en.label} · ~${item.minutes || 15} dəq`;
    $('resTitle').textContent = item.title;

    const noteEl = $('resNote');
    if (item.note && item.note.trim()) {
      noteEl.textContent = item.note.trim();
      noteEl.hidden = false;
    } else {
      noteEl.hidden = true;
    }

    $('resMicroStep').textContent = effectiveStep(item);
    $('resBookmarkBadge').hidden = !item.hasBookmark;

    const nudgeEl = $('rerollNudge');
    if (ui.rerollCount >= 2) {
      nudgeEl.textContent = 'İstədiyin qədər dəyişə bilərsən, amma bəzən ən asanı elə qarşındakına 5 dəq şans verməkdir.';
      nudgeEl.hidden = false;
    } else {
      nudgeEl.hidden = true;
    }

    $('blockResultCard').hidden = true;
    $('singleResultCard').hidden = false;
    $('compassControls').hidden = true;
    renderHomeState();
  }

  function showBlockResult(slots) {
    ui.currentBlock = slots;
    const totalMin = slots.reduce((acc, s) => acc + s.minutes, 0);
    $('blockSummaryMeta').textContent = `${slots.length} iş · ~${totalMin} dəq`;

    const list = $('blockSlotsList');
    list.innerHTML = '';

    slots.forEach((slot, idx) => {
      const item = getItem(slot.cardId);
      if (!item) return;
      const cat = CATEGORIES[item.category] || CATEGORIES.hobbi;

      const li = document.createElement('li');
      li.className = 'block-slot';
      li.innerHTML = `
        <div class="block-slot-main">
          <div class="block-slot-meta">
            <span class="ink-tag ${cat.tagClass}">${cat.label}</span>
            <span>${idx + 1}-ci addım · ${slot.minutes} dəq</span>
          </div>
          <h3 class="block-slot-title"></h3>
          <p class="block-slot-step"></p>
        </div>
        <button class="slot-swap-btn" type="button" data-swap-idx="${idx}">Dəyiş</button>
      `;
      li.querySelector('.block-slot-title').textContent = item.title;
      li.querySelector('.block-slot-step').textContent = effectiveStep(item);
      list.appendChild(li);
    });

    $('singleResultCard').hidden = true;
    $('blockResultCard').hidden = false;
    $('compassControls').hidden = true;
    renderHomeState();
  }

  function resetToControls() {
    $('singleResultCard').hidden = true;
    $('blockResultCard').hidden = true;
    ui.rerollCount = 0;
    ui.seenInRoll = [];
    renderHomeState();
  }

  function renderAnbar() {
    const listEl = $('anbarList');
    const q = ui.anbarSearch.trim().toLowerCase();
    const isArchive = ui.anbarFilter === 'archived';

    const filtered = state.items.filter((item) => {
      if (isArchive) {
        if (!item.archived) return false;
      } else {
        if (item.archived) return false;
        if (ui.anbarFilter !== 'all' && item.category !== ui.anbarFilter) return false;
      }
      if (q) {
        const hay = `${item.title} ${item.microStep || ''} ${item.note || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    $('navAnbarCount').textContent = String(activeItems().length);
    listEl.innerHTML = '';

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'anbar-empty';
      empty.textContent = isArchive
        ? 'Arxivdə hələ tamamlanmış iş yoxdur.'
        : 'Burada hələ kart yoxdur. Yuxarıdakı "+ Tez at" ilə 3 saniyəyə əlavə edə bilərsən.';
      listEl.appendChild(empty);
      return;
    }

    filtered.forEach((item) => {
      const cat = CATEGORIES[item.category] || CATEGORIES.hobbi;
      const en = ENERGY_LEVELS[item.energy] || ENERGY_LEVELS.medium;
      const row = document.createElement('div');
      row.className = 'anbar-item';

      row.innerHTML = `
        <div class="anbar-item-body" data-edit-id="${item.id}">
          <div class="anbar-item-top">
            <span class="ink-tag ${cat.tagClass}">${cat.label}</span>
            <span class="anbar-item-meta">${en.label} · ${item.minutes || 15} dəq</span>
          </div>
          <h3 class="anbar-item-title"></h3>
          <p class="anbar-item-step"></p>
        </div>
        <div class="anbar-item-actions">
          ${item.archived
            ? `<button class="anbar-go-btn" type="button" data-restore-id="${item.id}">Qaytar</button>`
            : `<button class="anbar-go-btn" type="button" data-start-id="${item.id}">Başla</button>`
          }
        </div>
      `;
      row.querySelector('.anbar-item-title').textContent = item.title;
      row.querySelector('.anbar-item-step').textContent = effectiveStep(item);
      listEl.appendChild(row);
    });
  }

  function renderBalans() {
    const todayKey = dateKeyOf();
    const todayLogs = state.logs.filter((l) => l.dateKey === todayKey);
    const todayMins = todayLogs.reduce((sum, l) => sum + (l.minutes || 0), 0);

    $('todayTotalStat').textContent = `${todayMins} dəq`;
    const winsEl = $('todayWinsList');
    winsEl.innerHTML = '';

    if (todayLogs.length === 0) {
      winsEl.innerHTML = '<p class="wins-empty">Bu gün hələ ilk 5 dəqiqəni açmamısan — heç bir təzyiq yoxdur, hazır olanda Kompas buradadır.</p>';
    } else {
      todayLogs.slice().reverse().forEach((log) => {
        const div = document.createElement('div');
        div.className = 'win-row';
        const timeStr = new Date(log.timestamp).toLocaleTimeString('az-AZ', { hour: '2-digit', minute: '2-digit' });
        div.innerHTML = `
          <span class="win-row-title"></span>
          <div class="win-row-right">
            <span class="win-row-meta">${log.minutes} dəq · ${timeStr}</span>
            <button class="win-remove-btn" type="button" data-remove-log="${log.id}" aria-label="Qeydi sil" title="Sil">✕</button>
          </div>
        `;
        div.querySelector('.win-row-title').textContent = log.title;
        winsEl.appendChild(div);
      });
    }

    // Last 7 days balance
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const weekLogs = state.logs.filter((l) => l.timestamp >= cutoff);
    $('weekTotalStat').textContent = `${weekLogs.length} sessiya`;

    const counts = { vacib: 0, inkisaf: 0, hobbi: 0, kicik: 0 };
    const minsByCat = { vacib: 0, inkisaf: 0, hobbi: 0, kicik: 0 };
    weekLogs.forEach((l) => {
      const c = CATEGORIES[l.category] ? l.category : 'hobbi';
      counts[c] += 1;
      minsByCat[c] += l.minutes || 0;
    });

    const maxMins = Math.max(15, ...Object.values(minsByCat));
    const barsEl = $('weeklyBalanceBars');
    barsEl.innerHTML = '';

    Object.entries(CATEGORIES).forEach(([key, meta]) => {
      const m = minsByCat[key];
      const cnt = counts[key];
      const pct = Math.min(100, Math.round((m / maxMins) * 100));
      const row = document.createElement('div');
      row.className = 'bal-row';
      row.innerHTML = `
        <div class="bal-row-top">
          <span class="bal-row-name">${meta.label}</span>
          <span class="bal-row-val">${cnt} toxunuş · ${m} dəq</span>
        </div>
        <div class="bal-track">
          <div class="bal-fill ${meta.fillClass}" style="width: ${m > 0 ? Math.max(8, pct) : 0}%"></div>
        </div>
      `;
      barsEl.appendChild(row);
    });
  }

  /* ---------------- Focus Session Engine (Wall-Clock Accurate) ---------------- */
  function startFocusForCard(cardId, blockQueue = null, blockIndex = 0) {
    const item = getItem(cardId);
    if (!item) return;

    stopTimerLoop();

    const slotMins = blockQueue ? blockQueue[blockIndex].minutes : 5;
    const f = ui.focus;
    f.active = true;
    f.cardId = cardId;
    f.blockQueue = blockQueue;
    f.blockIndex = blockIndex;
    f.targetSeconds = slotMins * 60;
    f.remainingSeconds = slotMins * 60;
    f.elapsedSeconds = 0;
    f.lastTickAt = Date.now();
    f.paused = false;
    f.checkpointReached = false;

    const cat = CATEGORIES[item.category] || CATEGORIES.hobbi;
    const tag = $('focusCatTag');
    tag.textContent = cat.label;
    tag.className = `ink-tag ${cat.tagClass}`;
    $('focusTitle').textContent = item.title;
    $('focusMicroStep').textContent = effectiveStep(item);

    const blockPill = $('focusBlockPill');
    if (blockQueue && blockQueue.length > 1) {
      blockPill.textContent = `${blockIndex + 1} / ${blockQueue.length}`;
      blockPill.hidden = false;
    } else {
      blockPill.hidden = true;
    }

    $('checkpointBanner').hidden = true;
    $('timerToggleBtn').textContent = 'Fasilə';
    $('soundToggleBtn').textContent = state.soundEnabled ? '🔔' : '🔕';
    syncQuickDurationPills(slotMins);
    updateTimerDisplay();

    $('focusOverlay').hidden = false;
    document.body.style.overflow = 'hidden';

    acquireWakeLock();
    startTimerLoop();
  }

  function syncQuickDurationPills(activeMins) {
    document.querySelectorAll('#timerQuickPills .mini-pill').forEach((btn) => {
      btn.classList.toggle('is-selected', Number(btn.dataset.mins) === activeMins);
    });
  }

  function advanceTimerFromWallClock() {
    const f = ui.focus;
    if (!f.active || f.paused || !f.lastTickAt) return;
    const now = Date.now();
    const deltaSec = (now - f.lastTickAt) / 1000;
    if (deltaSec < 0.2) return;
    f.lastTickAt = now;
    f.elapsedSeconds += deltaSec;

    if (f.remainingSeconds > 0) {
      f.remainingSeconds = Math.max(0, f.remainingSeconds - deltaSec);
      updateTimerDisplay();
      if (f.remainingSeconds <= 0 && !f.checkpointReached) {
        f.checkpointReached = true;
        playGentleChime();
        $('checkpointBanner').hidden = false;
        $('timerSub').textContent = 'Mərhələ tamamlandı';
      }
    }
  }

  function startTimerLoop() {
    stopTimerLoop();
    ui.focus.lastTickAt = Date.now();
    ui.focus.timerId = setInterval(advanceTimerFromWallClock, 500);
  }

  function stopTimerLoop() {
    if (ui.focus.timerId) {
      clearInterval(ui.focus.timerId);
      ui.focus.timerId = null;
    }
  }

  function setPhaseDurationMinutes(mins) {
    const f = ui.focus;
    f.targetSeconds = mins * 60;
    f.remainingSeconds = mins * 60;
    f.checkpointReached = false;
    f.lastTickAt = Date.now();
    $('checkpointBanner').hidden = true;
    syncQuickDurationPills(mins);
    updateTimerDisplay();
  }

  function updateTimerDisplay() {
    const f = ui.focus;
    $('timerDigits').textContent = formatMMSS(f.remainingSeconds);
    const ratio = f.targetSeconds > 0 ? f.remainingSeconds / f.targetSeconds : 0;
    const offset = CIRCUMFERENCE * (1 - Math.max(0, Math.min(1, ratio)));
    $('dialProgress').style.strokeDashoffset = String(offset);

    if (f.paused) {
      $('timerSub').textContent = 'Fasilədədir — hazır olanda davam et';
    } else if (!f.checkpointReached) {
      const m = Math.round(f.targetSeconds / 60);
      $('timerSub').textContent = m === 5 ? '5 dəqiqəlik yumşaq başlanğıc' : `${m} dəqiqəlik sakit fokus`;
    }
  }

  function closeFocusOverlay() {
    stopTimerLoop();
    releaseWakeLock();
    ui.focus.active = false;
    $('focusOverlay').hidden = true;
    document.body.style.overflow = '';
  }

  function openBookmarkCompletion() {
    advanceTimerFromWallClock();
    ui.focus.wasPausedBeforeModal = ui.focus.paused;
    stopTimerLoop();
    const item = getItem(ui.focus.cardId);
    if (!item) {
      closeFocusOverlay();
      return;
    }

    const minsSpent = Math.max(1, Math.round(ui.focus.elapsedSeconds / 60));
    $('bookmarkSummary').textContent = `"${item.title}" üçün ${minsSpent} dəqiqə bugünkü qələbələrə yazılır.`;
    $('nextStepInput').value = '';
    $('archiveAfterDone').checked = false;
    $('bookmarkModal').hidden = false;
  }

  function cancelBookmarkAndResumeFocus() {
    $('bookmarkModal').hidden = true;
    if (!ui.focus.active) return;
    ui.focus.paused = ui.focus.wasPausedBeforeModal;
    ui.focus.lastTickAt = Date.now();
    startTimerLoop();
    updateTimerDisplay();
  }

  function commitSessionAndBookmark() {
    const item = getItem(ui.focus.cardId);
    if (item) {
      const minsSpent = Math.max(1, Math.round(ui.focus.elapsedSeconds / 60));
      state.logs.push({
        id: uid(),
        cardId: item.id,
        title: item.title,
        category: item.category,
        minutes: minsSpent,
        timestamp: Date.now(),
        dateKey: dateKeyOf()
      });

      item.lastTouchedAt = Date.now();
      const newStep = $('nextStepInput').value.trim();
      if (newStep) {
        item.microStep = newStep;
        item.hasBookmark = true;
      }
      if ($('archiveAfterDone').checked) {
        item.archived = true;
      }
      saveState();
    }

    $('bookmarkModal').hidden = true;

    // Advance to next valid non-archived slot in Mini-Blok if any
    const f = ui.focus;
    if (f.blockQueue) {
      let nextIdx = f.blockIndex + 1;
      while (nextIdx < f.blockQueue.length) {
        const nextCard = getItem(f.blockQueue[nextIdx].cardId);
        if (nextCard && !nextCard.archived) {
          showToast('Qeyd olundu! Növbəti addıma keçirik.');
          startFocusForCard(nextCard.id, f.blockQueue, nextIdx);
          return;
        }
        nextIdx += 1;
      }
    }

    closeFocusOverlay();
    resetToControls();
    renderAll();
    showToast('Bugünkü qələbələrə yazıldı ✓');
  }

  /* ---------------- Modals: Quick Dump & Full Editor ---------------- */
  function openDumpModal() {
    $('dumpTitleInput').value = '';
    $('dumpStepInput').value = '';
    $('dumpModal').hidden = false;
    setTimeout(() => $('dumpTitleInput').focus(), 80);
  }

  function saveQuickDump() {
    const title = $('dumpTitleInput').value.trim();
    if (!title) {
      $('dumpTitleInput').focus();
      return;
    }
    const step = $('dumpStepInput').value.trim();
    const cat = ui.dumpCat;
    const defaultEnergy = cat === 'hobbi' || cat === 'kicik' ? 'low' : 'medium';
    const defaultMins = cat === 'kicik' ? 10 : 20;

    state.items.unshift({
      id: uid(),
      title,
      category: cat,
      energy: defaultEnergy,
      minutes: defaultMins,
      microStep: step,
      note: '',
      hasBookmark: false,
      archived: false,
      createdAt: Date.now(),
      lastTouchedAt: null
    });

    saveState();
    $('dumpModal').hidden = true;
    renderAll();
    showToast('Anbara atıldı — artıq itməyəcək.');
  }

  function disarmDeleteBtn() {
    ui.deleteArmedForId = null;
    clearTimeout(ui.deleteArmTimer);
    const btn = $('deleteCardBtn');
    btn.textContent = 'Sil';
    btn.classList.remove('is-armed');
  }

  function openEditModal(cardId = null) {
    const isNew = !cardId;
    const item = cardId ? getItem(cardId) : null;

    disarmDeleteBtn();
    $('editHeading').textContent = isNew ? 'Yeni kart' : 'Kartı redaktə et';
    $('editCardId').value = item ? item.id : '';
    $('editTitle').value = item ? item.title : '';
    $('editStep').value = item ? (item.microStep || '') : '';
    $('editCat').value = item && CATEGORIES[item.category] ? item.category : 'vacib';
    $('editEnergy').value = item && ENERGY_LEVELS[item.energy] ? item.energy : 'medium';
    $('editMinutes').value = String(item ? snapMinutesOption(item.minutes) : 15);
    $('editNote').value = item ? (item.note || '') : '';
    $('deleteCardBtn').hidden = isNew;

    $('editModal').hidden = false;
    setTimeout(() => $('editTitle').focus(), 80);
  }

  function saveCardForm(e) {
    e.preventDefault();
    const id = $('editCardId').value;
    const title = $('editTitle').value.trim();
    if (!title) return;

    const payload = {
      title,
      microStep: $('editStep').value.trim(),
      category: $('editCat').value,
      energy: $('editEnergy').value,
      minutes: Number($('editMinutes').value) || 15,
      note: $('editNote').value.trim()
    };

    if (id) {
      const existing = getItem(id);
      if (existing) {
        if (existing.microStep !== payload.microStep) {
          existing.hasBookmark = false;
        }
        Object.assign(existing, payload);
      }
    } else {
      state.items.unshift({
        id: uid(),
        ...payload,
        hasBookmark: false,
        archived: false,
        createdAt: Date.now(),
        lastTouchedAt: null
      });
    }

    saveState();
    $('editModal').hidden = true;
    syncVisibleResultsWithVault();
    renderAll();
    showToast(id ? 'Kart yeniləndi.' : 'Yeni kart əlavə edildi.');
  }

  /* ---------------- Import / Export / Samples / Safe Clear ---------------- */
  function exportBackup() {
    const data = JSON.stringify(state, null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kompas-yedek-${dateKeyOf()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('Ehtiyat nüsxə endirildi.');
  }

  function handleJsonImport(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const incoming = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.items) ? parsed.items : null);
        if (!incoming) {
          showToast('JSON formatı uyğun deyil.');
          return;
        }

        const existingTitles = new Set(state.items.map((it) => it.title.trim().toLowerCase()));
        let added = 0;
        incoming.forEach((raw) => {
          if (!raw || !raw.title) return;
          const cleanTitle = String(raw.title).trim();
          if (existingTitles.has(cleanTitle.toLowerCase())) return;
          existingTitles.add(cleanTitle.toLowerCase());
          state.items.push({
            id: raw.id || uid(),
            title: cleanTitle,
            category: CATEGORIES[raw.category] ? raw.category : 'hobbi',
            energy: ENERGY_LEVELS[raw.energy] ? raw.energy : 'medium',
            minutes: snapMinutesOption(raw.minutes),
            microStep: raw.microStep ? String(raw.microStep) : '',
            note: raw.note ? String(raw.note) : '',
            hasBookmark: Boolean(raw.hasBookmark),
            archived: Boolean(raw.archived),
            createdAt: raw.createdAt || Date.now(),
            lastTouchedAt: raw.lastTouchedAt || null
          });
          added += 1;
        });

        if (Array.isArray(parsed.logs) && parsed.logs.length > 0) {
          const logIds = new Set(state.logs.map((l) => l.id));
          parsed.logs.forEach((l) => {
            if (l && l.id && !logIds.has(l.id)) state.logs.push(l);
          });
        }

        saveState();
        resetToControls();
        renderAll();
        showToast(added > 0 ? `${added} kart uğurla yükləndi ✓` : 'Bütün kartlar artıq Anbardadır.');
      } catch {
        showToast('Faylı oxumaq mümkün olmadı.');
      }
    };
    reader.readAsText(file);
  }

  function addDemoItems() {
    const existing = new Set(state.items.map((it) => it.title.toLowerCase()));
    let count = 0;
    DEMO_ITEMS.forEach((d) => {
      if (existing.has(d.title.toLowerCase())) return;
      state.items.push({
        id: uid(),
        ...d,
        hasBookmark: false,
        archived: false,
        createdAt: Date.now(),
        lastTouchedAt: null
      });
      count += 1;
    });
    saveState();
    renderAll();
    showToast(count > 0 ? `${count} nümunə kart əlavə edildi.` : 'Nümunə kartlar artıq mövcuddur.');
  }

  function disarmClearVault() {
    ui.clearVaultArmed = false;
    clearTimeout(ui.clearVaultTimer);
    const btn = $('clearVaultBtn');
    btn.textContent = 'Anbarı təmizlə';
    btn.classList.remove('is-armed');
  }

  /* ---------------- Toast ---------------- */
  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2800);
  }

  /* ---------------- Navigation ---------------- */
  function switchView(viewName) {
    ui.activeView = viewName;
    disarmClearVault();
    document.querySelectorAll('.view').forEach((sec) => {
      sec.classList.toggle('is-active', sec.id === `view-${viewName}`);
    });
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.view === viewName);
    });
    if (viewName === 'anbar') renderAnbar();
    if (viewName === 'balans') renderBalans();
    if (viewName === 'kompas') {
      syncVisibleResultsWithVault();
      renderHomeState();
    }
  }

  function renderAll() {
    renderMasthead();
    renderHomeState();
    renderAnbar();
    renderBalans();
  }

  /* ---------------- Event Wiring ---------------- */
  function bindEvents() {
    // Theme toggle
    $('themeToggle').addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      saveState();
      applyTheme();
    });

    // Bottom navigation
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    // Time selector
    document.querySelectorAll('[data-time]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.selectedTime = Number(btn.dataset.time);
        document.querySelectorAll('[data-time]').forEach((b) => b.classList.toggle('is-selected', b === btn));
        ui.planMode = ui.selectedTime >= 60 && activeItems().length >= 2 ? 'block' : 'single';
        renderHomeState();
      });
    });

    // Energy selector
    document.querySelectorAll('[data-energy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.selectedEnergy = btn.dataset.energy;
        document.querySelectorAll('[data-energy]').forEach((b) => b.classList.toggle('is-selected', b === btn));
      });
    });

    // Category filter on home
    document.querySelectorAll('[data-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.selectedCat = btn.dataset.cat;
        document.querySelectorAll('[data-cat]').forEach((b) => b.classList.toggle('is-selected', b === btn));
      });
    });

    // Plan mode switch (single vs block)
    document.querySelectorAll('#planModeSwitch .mini-seg').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.planMode = btn.dataset.planmode;
        syncModeUI();
      });
    });

    // Primary Compass CTA
    $('spinBtn').addEventListener('click', () => {
      spinCompassIcon();
      if (ui.planMode === 'block' && ui.selectedTime >= 60 && activeItems().length >= 2) {
        const slots = buildMiniBlock();
        if (slots.length > 0) showBlockResult(slots);
      } else {
        ui.rerollCount = 0;
        ui.seenInRoll = [];
        const { item } = pickSingleCard([], true);
        if (item) {
          ui.seenInRoll.push(item.id);
          showSingleResult(item);
        }
      }
    });

    // Single result actions
    $('startSingleBtn').addEventListener('click', () => {
      if (ui.currentCardId) startFocusForCard(ui.currentCardId, null, 0);
    });

    $('rerollSingleBtn').addEventListener('click', () => {
      spinCompassIcon();
      const { item, poolSize } = pickSingleCard(ui.seenInRoll, false);
      if (poolSize <= 1) {
        showToast('Bu seçimə uyğun başqa kart yoxdur.');
        return;
      }
      ui.rerollCount += 1;
      if (item) {
        ui.seenInRoll.push(item.id);
        showSingleResult(item);
      }
    });

    $('backToControlsBtn').addEventListener('click', resetToControls);
    $('backFromBlockBtn').addEventListener('click', resetToControls);

    // Block result actions
    $('rebuildBlockBtn').addEventListener('click', () => {
      spinCompassIcon();
      const slots = buildMiniBlock();
      if (slots.length > 0) showBlockResult(slots);
    });

    $('startBlockBtn').addEventListener('click', () => {
      if (ui.currentBlock.length > 0) {
        startFocusForCard(ui.currentBlock[0].cardId, ui.currentBlock, 0);
      }
    });

    $('blockSlotsList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-swap-idx]');
      if (!btn) return;
      const idx = Number(btn.dataset.swapIdx);
      const exclude = ui.currentBlock.map((s) => s.cardId);
      let pool = activeItems().filter((it) => !exclude.includes(it.id));
      if (ui.selectedCat !== 'all') {
        const catMatches = pool.filter((it) => it.category === ui.selectedCat);
        if (catMatches.length > 0) pool = catMatches;
      }
      if (pool.length === 0) {
        showToast('Anbarda başqa boş kart qalmadı.');
        return;
      }
      const next = pool[Math.floor(Math.random() * pool.length)];
      const isLastHobbi = idx === ui.currentBlock.length - 1 && next.category === 'hobbi';
      ui.currentBlock[idx] = {
        cardId: next.id,
        minutes: slotDurationForItem(next, ui.selectedTime, isLastHobbi)
      };
      showBlockResult(ui.currentBlock);
    });

    // Empty state shortcuts
    $('emptyQuickAddBtn').addEventListener('click', openDumpModal);
    $('emptyImportBtn').addEventListener('click', () => $('jsonFileInput').click());
    $('emptyDemoBtn').addEventListener('click', addDemoItems);

    // Anbar search & filters
    $('anbarSearch').addEventListener('input', (e) => {
      ui.anbarSearch = e.target.value;
      renderAnbar();
    });

    $('anbarFilterChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-anbar-cat]');
      if (!btn) return;
      ui.anbarFilter = btn.dataset.anbarCat;
      document.querySelectorAll('#anbarFilterChips .filter-chip').forEach((b) => {
        b.classList.toggle('is-selected', b === btn);
      });
      renderAnbar();
    });

    $('addFullCardBtn').addEventListener('click', () => openEditModal(null));

    $('anbarList').addEventListener('click', (e) => {
      const startBtn = e.target.closest('[data-start-id]');
      if (startBtn) {
        startFocusForCard(startBtn.dataset.startId, null, 0);
        return;
      }
      const restoreBtn = e.target.closest('[data-restore-id]');
      if (restoreBtn) {
        const it = getItem(restoreBtn.dataset.restoreId);
        if (it) {
          it.archived = false;
          saveState();
          renderAll();
          showToast('Anbara qaytarıldı.');
        }
        return;
      }
      const editBody = e.target.closest('[data-edit-id]');
      if (editBody) {
        openEditModal(editBody.dataset.editId);
      }
    });

    // Balans win deletion & safe vault reset
    $('todayWinsList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove-log]');
      if (!btn) return;
      const logId = btn.dataset.removeLog;
      state.logs = state.logs.filter((l) => l.id !== logId);
      saveState();
      renderBalans();
      showToast('Qeyd silindi.');
    });

    $('clearVaultBtn').addEventListener('click', () => {
      if (!ui.clearVaultArmed) {
        ui.clearVaultArmed = true;
        const btn = $('clearVaultBtn');
        btn.textContent = 'Təsdiqlə: Hamısını sil';
        btn.classList.add('is-armed');
        ui.clearVaultTimer = setTimeout(disarmClearVault, 3500);
        return;
      }
      disarmClearVault();
      state.items = [];
      saveState();
      resetToControls();
      renderAll();
      showToast('Anbar təmizləndi.');
    });

    // Focus overlay controls
    $('focusExitBtn').addEventListener('click', closeFocusOverlay);

    $('soundToggleBtn').addEventListener('click', () => {
      state.soundEnabled = !state.soundEnabled;
      saveState();
      $('soundToggleBtn').textContent = state.soundEnabled ? '🔔' : '🔕';
      showToast(state.soundEnabled ? 'Yumşaq zəng açıqdır.' : 'Səssiz rejim.');
    });

    $('timerToggleBtn').addEventListener('click', () => {
      if (!ui.focus.paused) {
        advanceTimerFromWallClock();
        ui.focus.paused = true;
        releaseWakeLock();
      } else {
        ui.focus.paused = false;
        ui.focus.lastTickAt = Date.now();
        acquireWakeLock();
      }
      $('timerToggleBtn').textContent = ui.focus.paused ? 'Davam et' : 'Fasilə';
      updateTimerDisplay();
    });

    $('timerQuickPills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mins]');
      if (!btn) return;
      setPhaseDurationMinutes(Number(btn.dataset.mins));
    });

    $('extend10Btn').addEventListener('click', () => setPhaseDurationMinutes(10));
    $('extend15Btn').addEventListener('click', () => setPhaseDurationMinutes(15));

    $('checkpointDoneBtn').addEventListener('click', openBookmarkCompletion);
    $('finishSessionBtn').addEventListener('click', openBookmarkCompletion);
    $('cancelBookmarkBtn').addEventListener('click', cancelBookmarkAndResumeFocus);
    $('saveBookmarkBtn').addEventListener('click', commitSessionAndBookmark);

    // Sync wall-clock timer immediately when waking phone screen / returning to tab
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && ui.focus.active && !ui.focus.paused) {
        advanceTimerFromWallClock();
        acquireWakeLock();
      }
    });

    // Quick Dump button & modal
    $('openDumpBtn').addEventListener('click', openDumpModal);
    $('dumpCatChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-dump-cat]');
      if (!btn) return;
      ui.dumpCat = btn.dataset.dumpCat;
      document.querySelectorAll('#dumpCatChips .filter-chip').forEach((b) => {
        b.classList.toggle('is-selected', b === btn);
      });
    });
    $('saveDumpBtn').addEventListener('click', saveQuickDump);
    $('dumpTitleInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') saveQuickDump();
    });

    // Full card editor + 2-tap safe delete
    $('cardForm').addEventListener('submit', saveCardForm);
    $('deleteCardBtn').addEventListener('click', () => {
      const id = $('editCardId').value;
      if (!id) return;
      if (ui.deleteArmedForId !== id) {
        ui.deleteArmedForId = id;
        const btn = $('deleteCardBtn');
        btn.textContent = 'Əminsən? Sil';
        btn.classList.add('is-armed');
        clearTimeout(ui.deleteArmTimer);
        ui.deleteArmTimer = setTimeout(disarmDeleteBtn, 3500);
        return;
      }
      disarmDeleteBtn();
      state.items = state.items.filter((it) => it.id !== id);
      saveState();
      $('editModal').hidden = true;
      syncVisibleResultsWithVault();
      renderAll();
      showToast('Kart silindi.');
    });

    // Close modal buttons, backdrop click & Escape key
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        disarmDeleteBtn();
        $(btn.dataset.closeModal).hidden = true;
      });
    });

    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target !== bd) return;
        if (bd.id === 'bookmarkModal') {
          cancelBookmarkAndResumeFocus();
        } else {
          disarmDeleteBtn();
          bd.hidden = true;
        }
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('bookmarkModal').hidden) {
        cancelBookmarkAndResumeFocus();
      } else if (!$('editModal').hidden) {
        disarmDeleteBtn();
        $('editModal').hidden = true;
      } else if (!$('dumpModal').hidden) {
        $('dumpModal').hidden = true;
      }
    });

    // Backup & import
    $('exportJsonBtn').addEventListener('click', exportBackup);
    $('importJsonBtn').addEventListener('click', () => $('jsonFileInput').click());
    $('loadSampleBtn').addEventListener('click', addDemoItems);
    $('jsonFileInput').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) handleJsonImport(file);
      e.target.value = '';
    });
  }

  /* ---------------- Service Worker ---------------- */
  function registerSW() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').then((reg) => {
        reg.update().catch(() => {});
      }).catch((err) => {
        console.warn('Service Worker qeydiyyat xəbərdarlığı:', err);
      });
    }
  }

  /* ---------------- Boot ---------------- */
  applyTheme();
  bindEvents();
  renderAll();
  registerSW();
})();
