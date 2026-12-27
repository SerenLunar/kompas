/* ==========================================================================
   KOMPAS — Core Application Logic ("Qu gölü" Edition, Offline-first PWA)
   ========================================================================== */

(() => {
  'use strict';

  const STORAGE_KEY = 'kompas.v1.state';
  const BROKEN_KEY = 'kompas.v1.zedelenmis';
  const OUTSIDE_KEY = 'kompas.v1.kenarYedek';
  const SNOOZE_KEY = 'kompas.v1.yedekSonra';
  const CIRCUMFERENCE = 2 * Math.PI * 96; // 603.19
  const MINUTE_OPTIONS = [10, 15, 20, 25, 30, 45, 60];

  const CATEGORIES = {
    vacib: { label: 'Vacib', stampClass: 'damga-vacib', barLight: '#3A3560', barDark: '#EFE3EE' },
    inkisaf: { label: 'İnkişaf', stampClass: 'damga-inkisaf', barLight: '#5F6A97', barDark: '#9FAAD9' },
    hobbi: { label: 'Hobbi', stampClass: 'damga-hobbi', barLight: '#9A8EC4', barDark: '#CFC8E4' },
    kicik: { label: 'Kiçik iş', stampClass: 'damga-kicik', barLight: '#8E9F85', barDark: '#A9B8A0' }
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

    deleteArmedForId: null,
    deleteArmTimer: null,
    clearVaultArmed: false,
    clearVaultTimer: null,

    currentCardId: null,
    seenInRoll: [],
    rerollCount: 0,
    currentBlock: [], // [{ cardId, minutes }]

    focus: {
      active: false,
      cardId: null,
      blockQueue: null,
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
      logs: []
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
      // Zədələnmiş yazını silmirik: üstünə yazılmazdan əvvəl kənara qoyulur.
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) localStorage.setItem(BROKEN_KEY, raw);
      } catch { /* yaddaş əlçatan deyil */ }
      return defaultState();
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      showToast('Yaddaşa yazmaq mümkün olmadı.');
    }
    scheduleDailySnapshot();
  }

  /* ---------------- Yedək: avtomatik nüsxələr (IndexedDB) ----------------
     gun-YYYY-MM-DD : günün son halı (14 gün)
     evvel-<vaxt>   : silmə və bərpadan dərhal əvvəlki hal (son 10)          */
  const copyOf = (v) => JSON.parse(JSON.stringify(v));

  function snapDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('kompas-yedek', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('nusxe', { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function snapRun(mode, work) {
    const db = await snapDB();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('nusxe', mode);
        const req = work(tx.objectStore('nusxe'));
        tx.oncomplete = () => resolve(req ? req.result : undefined);
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }

  async function listSnapshots() {
    try {
      const all = await snapRun('readonly', (s) => s.getAll());
      return all.sort((a, b) => b.ts - a.ts);
    } catch {
      return [];
    }
  }

  async function putSnapshot(id, reason, items, logs) {
    if (!items.length && !logs.length) return;
    const snap = { id, reason, ts: Date.now(), items: copyOf(items), logs: copyOf(logs) };
    try {
      await snapRun('readwrite', (s) => s.put(snap));
      const all = await listSnapshots();
      const old = [
        ...all.filter((x) => x.id.startsWith('gun-')).slice(14),
        ...all.filter((x) => x.id.startsWith('evvel-')).slice(10)
      ];
      if (old.length) await snapRun('readwrite', (s) => { old.forEach((x) => s.delete(x.id)); });
    } catch (err) {
      console.warn('Kompas yedək nüsxəsi yazılmadı:', err);
    }
  }

  function snapshotBefore(reason) {
    return putSnapshot(`evvel-${Date.now()}`, reason, state.items, state.logs);
  }

  let dailyTimer = null;
  function scheduleDailySnapshot() {
    clearTimeout(dailyTimer);
    dailyTimer = setTimeout(writeDailySnapshot, 1200);
  }

  async function writeDailySnapshot() {
    // Boş Anbar günün nüsxəsini əvəz etmir; silmələrin öz "əvvəl" nüsxəsi var.
    if (state.items.length === 0) return;
    await putSnapshot(`gun-${dateKeyOf()}`, 'Günün nüsxəsi', state.items, state.logs);
  }

  // Silinənləri geri qoyur, bu arada edilən yeni dəyişiklikləri saxlayır.
  function mergeBack(before, now) {
    const current = new Map(now.map((x) => [x.id, x]));
    const known = new Set(before.map((x) => x.id));
    return [...before.map((x) => current.get(x.id) || x), ...now.filter((x) => !known.has(x.id))];
  }

  function refreshAfterDataChange() {
    saveState();
    resetToControls();
    renderAll();
  }

  function deleteWithUndo(message, change) {
    const items = copyOf(state.items);
    const logs = copyOf(state.logs);
    snapshotBefore('Silmədən əvvəl');
    change();
    showToast(message, 'Geri al', () => {
      state.items = mergeBack(items, state.items);
      state.logs = mergeBack(logs, state.logs);
      refreshAfterDataChange();
      showToast('Geri qaytarıldı ✓');
    });
  }

  async function restoreSnapshot(id) {
    const snap = (await listSnapshots()).find((x) => x.id === id);
    if (!snap) {
      showToast('Bu nüsxə tapılmadı.');
      return;
    }
    const items = copyOf(state.items);
    const logs = copyOf(state.logs);
    await snapshotBefore('Bərpadan əvvəl');
    state.items = copyOf(snap.items);
    state.logs = copyOf(snap.logs);
    refreshAfterDataChange();
    showToast(`${snap.items.length} kart qaytarıldı ✓`, 'Geri al', () => {
      state.items = items;
      state.logs = logs;
      refreshAfterDataChange();
    });
  }

  function snapWhen(ts) {
    const d = new Date(ts);
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return dateKeyOf(d) === dateKeyOf() ? `Bu gün, ${hm}` : `${formatAzDate(d).split(', ')[1]}, ${hm}`;
  }

  async function renderBackups() {
    const all = await listSnapshots();
    const listEl = $('snapList');
    listEl.innerHTML = '';
    all.slice(0, 8).forEach((s) => {
      const row = document.createElement('div');
      row.className = 'nusxe-setir';
      const text = document.createElement('div');
      const when = document.createElement('b');
      when.textContent = snapWhen(s.ts);
      const info = document.createElement('p');
      info.className = 'qeyd';
      info.textContent = `${s.reason} · ${s.items.length} kart`;
      text.append(when, info);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'kicik-duyme';
      btn.dataset.snapId = s.id;
      btn.textContent = 'Qaytar';
      row.append(text, btn);
      listEl.append(row);
    });
    $('snapEmpty').hidden = all.length > 0;

    const last = Number(readFlag(OUTSIDE_KEY));
    $('outsideStatus').textContent = last
      ? `Son kənar yedək: ${snapWhen(last)}`
      : 'Hələ telefondan kənar yedək yoxdur.';

    const best = all.find((s) => s.items.length > 0);
    const offer = $('emptyRestoreBtn');
    offer.hidden = !best || state.items.length > 0;
    if (best) {
      offer.dataset.snapId = best.id;
      offer.textContent = `Son nüsxəni qaytar (${best.items.length} kart)`;
    }
  }

  /* ---------------- Yedək: telefondan kənara ---------------- */
  function readFlag(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }
  function writeFlag(key) {
    try { localStorage.setItem(key, String(Date.now())); } catch { /* yaddaş əlçatan deyil */ }
  }

  function markOutside() {
    writeFlag(OUTSIDE_KEY);
    renderReminder();
    renderBackups();
  }

  async function shareBackup() {
    // Android paylaşma pəncərəsi .json qəbul etmədiyi üçün eyni məzmun .txt kimi gedir.
    const file = new File([JSON.stringify(state, null, 2)], `kompas-yedek-${dateKeyOf()}.txt`, { type: 'text/plain' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'Kompas yedəyi' });
        markOutside();
        showToast('Yedək ötürüldü ✓');
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    exportBackup();
  }

  function renderReminder() {
    const DAY = 86400000;
    const last = Number(readFlag(OUTSIDE_KEY));
    const snoozed = Number(readFlag(SNOOZE_KEY));
    const oldest = state.items.reduce((m, it) => Math.min(m, it.createdAt || Date.now()), Date.now());
    const due = last ? Date.now() - last > 7 * DAY : Date.now() - oldest > DAY;
    const show = state.items.length > 0 && due && Date.now() - snoozed > 3 * DAY && !$('compassControls').hidden;
    $('backupReminder').hidden = !show;
    $('backupReminderText').textContent = last
      ? `Son kənar yedəkdən ${Math.floor((Date.now() - last) / DAY)} gün keçib.`
      : 'Kartların hələ yalnız bu telefondadır.';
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
    if (hour < 6) return 'Sakit gecə';
    if (hour < 12) return 'Sabahın xeyir';
    if (hour < 18) return 'Günün ortası';
    return 'Alaqaranlıq saatı';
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

  function setPressedGroup(selector, matchFn) {
    document.querySelectorAll(selector).forEach((btn) => {
      btn.setAttribute('aria-pressed', matchFn(btn) ? 'true' : 'false');
    });
  }

  /* ---------------- Soft Web Audio Chime ---------------- */
  function playGentleChime() {
    if (!state.soundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const notes = [523.25, 659.25, 783.99];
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
      // Ignore audio restrictions
    }
  }

  /* ---------------- Screen Wake Lock ---------------- */
  async function acquireWakeLock() {
    if (!('wakeLock' in navigator) || ui.focus.paused || !ui.focus.active) return;
    try {
      if (ui.focus.wakeLock) return;
      ui.focus.wakeLock = await navigator.wakeLock.request('screen');
      ui.focus.wakeLock.addEventListener('release', () => {
        ui.focus.wakeLock = null;
      });
    } catch {
      // Ignore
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

    if (itemRank === userRank) score += 24;
    else if (itemRank < userRank) score += 12;
    else if (itemRank - userRank === 1) score -= 28;
    else score -= 54;

    const itemMin = Number(item.minutes) || 15;
    if (itemMin <= targetTime) score += 30;
    else if (itemMin <= targetTime + 10) score -= 8;
    else score -= 34;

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

    const timeFitting = pool.filter((it) => (Number(it.minutes) || 15) <= ui.selectedTime);
    if (timeFitting.length > 0) {
      pool = timeFitting;
    }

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

    const totalBudget = ui.selectedTime;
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
  const ICON_MOON = '<svg class="nazik-ikon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z"/></svg>';
  const ICON_SUN = '<svg class="nazik-ikon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4.2"/><line x1="12" y1="2.5" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="21.5"/><line x1="2.5" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="21.5" y2="12"/><line x1="5.3" y1="5.3" x2="7.1" y2="7.1"/><line x1="16.9" y1="16.9" x2="18.7" y2="18.7"/><line x1="18.7" y1="5.3" x2="16.9" y2="7.1"/><line x1="7.1" y1="16.9" x2="5.3" y2="18.7"/></svg>';

  function syncSoundIcon() {
    const onEl = $('soundIconOn');
    const offEl = $('soundIconOff');
    if (onEl && offEl) {
      onEl.toggleAttribute('hidden', !state.soundEnabled);
      offEl.toggleAttribute('hidden', state.soundEnabled);
    }
  }

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
    $('themeIcon').innerHTML = state.theme === 'dark' ? ICON_SUN : ICON_MOON;
    const meta = $('metaThemeColor');
    if (meta) meta.setAttribute('content', state.theme === 'dark' ? '#3A3560' : '#CFC8E4');
    if (ui.activeView === 'balans') renderBalans();
  }

  function renderMasthead() {
    const now = new Date();
    $('mastheadDate').textContent = formatAzDate(now);
    const heroIntro = document.querySelector('.hero-giris');

    if (ui.activeView === 'kompas') {
      $('greetingEyebrow').textContent = greetingForHour(now.getHours());
      $('homeHeadline').textContent = 'İndi nə edək?';
      $('heroSubtitle').textContent = 'Yalnız ilk kiçik addım.';
      heroIntro.classList.remove('is-compact');
    } else if (ui.activeView === 'anbar') {
      $('greetingEyebrow').textContent = 'Ağlındakı hər şey güvəndə';
      $('homeHeadline').textContent = 'Anbar';
      heroIntro.classList.add('is-compact');
    } else {
      $('greetingEyebrow').textContent = 'Öz tempinlə';
      $('homeHeadline').textContent = 'Balans';
      heroIntro.classList.add('is-compact');
    }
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
    renderReminder();
  }

  function syncModeUI() {
    const isBlock = ui.planMode === 'block';
    $('modeHint').textContent = isBlock ? 'Mini-Blok (2–3 iş)' : 'Tək fokus';
    $('spinBtnLabel').textContent = isBlock ? 'Balanslı Mini-Blok qur' : 'Mənə yön göstər';
    setPressedGroup('#planModeSwitch button', (btn) => btn.dataset.planmode === ui.planMode);
  }

  function spinCompassIcon() {
    const el = $('brandCompass');
    el.classList.remove('is-spinning');
    void el.offsetWidth;
    el.classList.add('is-spinning');
  }

  function showSingleResult(item) {
    if (!item) return;
    ui.currentCardId = item.id;
    const cat = CATEGORIES[item.category] || CATEGORIES.hobbi;
    const en = ENERGY_LEVELS[item.energy] || ENERGY_LEVELS.medium;

    $('resCatTag').textContent = cat.label;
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
      li.className = 'blok-setir';
      li.innerHTML = `
        <div class="blok-setir-esas">
          <div class="blok-setir-ust">
            <span class="sahe-damga ${cat.stampClass}">${cat.label}</span>
            <span class="say">${idx + 1}-ci addım · ${slot.minutes} dəq</span>
          </div>
          <h3 class="blok-setir-basliq"></h3>
          <p class="blok-setir-addim"></p>
        </div>
        <button class="mini-duyme" type="button" data-swap-idx="${idx}">Dəyiş</button>
      `;
      li.querySelector('.blok-setir-basliq').textContent = item.title;
      li.querySelector('.blok-setir-addim').textContent = effectiveStep(item);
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
      empty.className = 'anbar-bos';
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
      row.className = 'anbar-setir';

      row.innerHTML = `
        <div class="anbar-setir-govde" data-edit-id="${item.id}">
          <div class="anbar-setir-ust">
            <span class="sahe-damga ${cat.stampClass}">${cat.label}</span>
            <span class="anbar-setir-muddet">${en.label} · ${item.minutes || 15} dəq</span>
          </div>
          <h3 class="anbar-setir-basliq"></h3>
          <p class="anbar-setir-addim"></p>
        </div>
        <div>
          ${item.archived
            ? `<button class="kicik-duyme" type="button" data-restore-id="${item.id}">Qaytar</button>`
            : `<button class="esas kicik-duyme" type="button" data-start-id="${item.id}">Başla</button>`
          }
        </div>
      `;
      row.querySelector('.anbar-setir-basliq').textContent = item.title;
      row.querySelector('.anbar-setir-addim').textContent = effectiveStep(item);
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
      winsEl.innerHTML = '<p class="qeyd">Bu gün hələ ilk 5 dəqiqəni açmamısan — heç bir təzyiq yoxdur, hazır olanda Kompas buradadır.</p>';
    } else {
      todayLogs.slice().reverse().forEach((log) => {
        const div = document.createElement('div');
        div.className = 'qelebe-setir';
        const timeStr = new Date(log.timestamp).toLocaleTimeString('az-AZ', { hour: '2-digit', minute: '2-digit' });
        div.innerHTML = `
          <span class="qelebe-ad"></span>
          <div class="qelebe-sag">
            <span class="say qelebe-vaxt">${log.minutes} dəq · ${timeStr}</span>
            <button class="qelebe-sil" type="button" data-remove-log="${log.id}" aria-label="Qeydi sil" title="Sil">✕</button>
          </div>
        `;
        div.querySelector('.qelebe-ad').textContent = log.title;
        winsEl.appendChild(div);
      });
    }

    // Last 7 days balance using authentic dil.css .sutun pointed watercolor bars!
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const weekLogs = state.logs.filter((l) => l.timestamp >= cutoff);
    $('weekTotalStat').textContent = `${weekLogs.length} sessiya`;

    const minsByCat = { vacib: 0, inkisaf: 0, hobbi: 0, kicik: 0 };
    weekLogs.forEach((l) => {
      const c = CATEGORIES[l.category] ? l.category : 'hobbi';
      minsByCat[c] += l.minutes || 0;
    });

    const maxMins = Math.max(15, ...Object.values(minsByCat));
    const barsEl = $('weeklyBalanceBars');
    barsEl.innerHTML = '';

    const isDark = state.theme === 'dark';
    Object.entries(CATEGORIES).forEach(([key, meta]) => {
      const m = minsByCat[key];
      const pct = m > 0 ? Math.max(14, Math.min(100, Math.round((m / maxMins) * 100))) : 4;
      const barColor = isDark ? meta.barDark : meta.barLight;
      const row = document.createElement('div');
      row.className = 'sutun';
      row.innerHTML = `
        <b>${meta.label}</b>
        <i style="--n:${pct}%;--reng:${barColor};opacity:${m > 0 ? 1 : 0.25}"></i>
        <span class="say">${m} dəq</span>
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
    $('focusCatTag').textContent = cat.label;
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
    syncSoundIcon();
    syncQuickDurationPills(slotMins);
    updateTimerDisplay();

    $('focusOverlay').hidden = false;
    document.body.style.overflow = 'hidden';

    acquireWakeLock();
    startTimerLoop();
  }

  function syncQuickDurationPills(activeMins) {
    setPressedGroup('#timerQuickPills button', (btn) => Number(btn.dataset.mins) === activeMins);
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
    markOutside();
    showToast('Fayl endirildi. Drive-a da qoy.');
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
  function showToast(msg, actionLabel = '', action = null) {
    const el = $('toast');
    el.textContent = msg;
    if (action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bildiris-duyme';
      btn.textContent = actionLabel;
      btn.addEventListener('click', () => { el.hidden = true; action(); });
      el.append(btn);
    }
    el.classList.toggle('emelli', Boolean(action));
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, action ? 8000 : 2800);
  }

  /* ---------------- Navigation ---------------- */
  function switchView(viewName) {
    ui.activeView = viewName;
    disarmClearVault();
    document.querySelectorAll('.view').forEach((sec) => {
      sec.classList.toggle('is-active', sec.id === `view-${viewName}`);
    });
    document.querySelectorAll('.nav-duyme').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.view === viewName);
    });
    renderMasthead();
    if (viewName === 'anbar') renderAnbar();
    if (viewName === 'balans') {
      renderBalans();
      renderBackups();
    }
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
    renderBackups();
  }

  /* ---------------- Event Wiring ---------------- */
  function bindEvents() {
    $('themeToggle').addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      saveState();
      applyTheme();
    });

    document.querySelectorAll('.nav-duyme').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    document.querySelectorAll('[data-time]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.selectedTime = Number(btn.dataset.time);
        setPressedGroup('[data-time]', (b) => b === btn);
        ui.planMode = ui.selectedTime >= 60 && activeItems().length >= 2 ? 'block' : 'single';
        renderHomeState();
      });
    });

    document.querySelectorAll('[data-energy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.selectedEnergy = btn.dataset.energy;
        setPressedGroup('[data-energy]', (b) => b === btn);
      });
    });

    document.querySelectorAll('[data-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.selectedCat = btn.dataset.cat;
        setPressedGroup('[data-cat]', (b) => b === btn);
      });
    });

    document.querySelectorAll('#planModeSwitch button').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.planMode = btn.dataset.planmode;
        syncModeUI();
      });
    });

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

    $('emptyQuickAddBtn').addEventListener('click', openDumpModal);
    $('emptyImportBtn').addEventListener('click', () => $('jsonFileInput').click());
    $('emptyDemoBtn').addEventListener('click', addDemoItems);

    $('anbarSearch').addEventListener('input', (e) => {
      ui.anbarSearch = e.target.value;
      renderAnbar();
    });

    $('anbarFilterChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-anbar-cat]');
      if (!btn) return;
      ui.anbarFilter = btn.dataset.anbarCat;
      setPressedGroup('#anbarFilterChips button', (b) => b === btn);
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

    $('todayWinsList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove-log]');
      if (!btn) return;
      const logId = btn.dataset.removeLog;
      deleteWithUndo('Qeyd silindi.', () => {
        state.logs = state.logs.filter((l) => l.id !== logId);
        saveState();
        renderBalans();
      });
    });

    $('clearVaultBtn').addEventListener('click', () => {
      if (!ui.clearVaultArmed) {
        ui.clearVaultArmed = true;
        const btn = $('clearVaultBtn');
        btn.textContent = 'Təsdiqlə: Sil';
        btn.classList.add('is-armed');
        ui.clearVaultTimer = setTimeout(disarmClearVault, 3500);
        return;
      }
      disarmClearVault();
      deleteWithUndo('Anbar təmizləndi.', () => {
        state.items = [];
        refreshAfterDataChange();
      });
    });

    $('focusExitBtn').addEventListener('click', closeFocusOverlay);

    $('soundToggleBtn').addEventListener('click', () => {
      state.soundEnabled = !state.soundEnabled;
      saveState();
      syncSoundIcon();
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

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && ui.focus.active && !ui.focus.paused) {
        advanceTimerFromWallClock();
        acquireWakeLock();
      }
    });

    $('openDumpBtn').addEventListener('click', openDumpModal);
    $('dumpCatChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-dump-cat]');
      if (!btn) return;
      ui.dumpCat = btn.dataset.dumpCat;
      setPressedGroup('#dumpCatChips button', (b) => b === btn);
    });
    $('saveDumpBtn').addEventListener('click', saveQuickDump);
    $('dumpTitleInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') saveQuickDump();
    });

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
      deleteWithUndo('Kart silindi.', () => {
        state.items = state.items.filter((it) => it.id !== id);
        saveState();
        $('editModal').hidden = true;
        syncVisibleResultsWithVault();
        renderAll();
      });
    });

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        disarmDeleteBtn();
        $(btn.dataset.closeModal).hidden = true;
      });
    });

    document.querySelectorAll('.pencereler-arxa').forEach((bd) => {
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

    $('exportJsonBtn').addEventListener('click', exportBackup);
    $('shareBackupBtn').addEventListener('click', shareBackup);
    $('reminderShareBtn').addEventListener('click', shareBackup);
    $('reminderLaterBtn').addEventListener('click', () => {
      writeFlag(SNOOZE_KEY);
      renderReminder();
    });
    $('emptyRestoreBtn').addEventListener('click', (e) => restoreSnapshot(e.currentTarget.dataset.snapId));
    $('snapList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-snap-id]');
      if (btn) restoreSnapshot(btn.dataset.snapId);
    });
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
  if (state.items.length > 0) {
    writeDailySnapshot();
    // Brauzerdən yer çatmayanda bu datanı silməməyi xahiş edirik.
    navigator.storage?.persist?.().catch(() => {});
  }
})();
