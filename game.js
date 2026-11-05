/* ============================================================
   КРОТОБОЙ — игра
   Кроты вылезают из норок. Попадание курсором = грустное лицо
   и возврат в норку. Промах/уход крота сбрасывает комбо.
   ============================================================ */

(() => {
  'use strict';

  const CFG = {
    duration: 45,        // секунд на раунд
    basePoints: 100,     // очки за крота
    comboStep: 20,       // прибавка за каждое попадание в серии
    comboMax: 10,        // предел прибавки
    goldChance: 0.1,     // шанс золотого крота
    goldMult: 3,         // множитель за золотого
    sadTime: 340,        // сколько видно грустное лицо
    diveTime: 300,       // хвост анимации ухода
    holes: 9,
  };

  const STORE = { best: 'krotoboy.best.v1', sound: 'krotoboy.sound.v1' };
  const fmt = new Intl.NumberFormat('ru-RU');

  const $ = (sel, root = document) => root.querySelector(sel);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const rand = (a, b) => a + Math.random() * (b - a);
  const randInt = (a, b) => Math.floor(rand(a, b + 1));
  const pick = (arr) => arr[randInt(0, arr.length - 1)];

  const field = $('#field');
  const overlay = $('#overlay');
  const modal = $('#modal');

  const els = {
    score: $('#scoreValue'),
    combo: $('#comboValue'),
    comboCell: $('#comboCell'),
    time: $('#timeValue'),
    timeFill: $('#timeFill'),
    hud: $('.hud'),
    best: $('#bestValue'),
    sound: $('#soundBtn'),
    soundIcon: $('#soundIcon'),
  };

  const state = {
    phase: 'ready',      // ready | playing | over
    score: 0,
    combo: 0,
    bestCombo: 0,
    hits: 0,
    misses: 0,
    escaped: 0,
    timeLeft: CFG.duration,
    endsAt: 0,
    best: 0,
    sound: true,
  };

  const holes = [];
  let rafId = 0;
  let spawnTimer = 0;
  let hiddenAt = 0;

  /* ---------------- хранилище ---------------- */

  function readStore(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : v;
    } catch (err) {
      return fallback;
    }
  }

  function writeStore(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (err) {
      /* приватный режим / выключено — не критично */
    }
  }

  /* ---------------- звук (WebAudio, без файлов) ---------------- */

  const audio = (() => {
    let ctx = null;

    function ensure() {
      if (!state.sound) return null;
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        try {
          ctx = new AC();
        } catch (err) {
          return null;
        }
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return ctx;
    }

    function tone({ freq = 440, to = 0, dur = 0.12, type = 'sine', vol = 0.12, delay = 0 }) {
      const ac = ensure();
      if (!ac) return;
      const t0 = ac.currentTime + delay;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(30, to), t0 + dur);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain).connect(ac.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.06);
    }

    function thud({ dur = 0.12, vol = 0.14, delay = 0, cutoff = 1200 }) {
      const ac = ensure();
      if (!ac) return;
      const len = Math.max(1, Math.floor(ac.sampleRate * dur));
      const buf = ac.createBuffer(1, len, ac.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i += 1) {
        const k = 1 - i / len;
        data[i] = (Math.random() * 2 - 1) * k * k;
      }
      const src = ac.createBufferSource();
      src.buffer = buf;
      const filter = ac.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = cutoff;
      const gain = ac.createGain();
      gain.gain.value = vol;
      src.connect(filter).connect(gain).connect(ac.destination);
      src.start(ac.currentTime + delay);
    }

    return {
      unlock() { ensure(); },
      pop() { tone({ freq: 210, to: 520, dur: 0.13, type: 'triangle', vol: 0.07 }); },
      hit() {
        tone({ freq: 330, to: 95, dur: 0.15, type: 'square', vol: 0.1 });
        tone({ freq: 700, to: 1080, dur: 0.09, type: 'sine', vol: 0.05, delay: 0.02 });
        thud({ dur: 0.1, vol: 0.13, cutoff: 1500 });
      },
      miss() { tone({ freq: 170, to: 110, dur: 0.14, type: 'sawtooth', vol: 0.05 }); },
      escape() { tone({ freq: 520, to: 240, dur: 0.17, type: 'sine', vol: 0.045 }); },
      gold() {
        [880, 1108, 1318].forEach((f, i) => tone({ freq: f, dur: 0.18, type: 'triangle', vol: 0.09, delay: i * 0.07 }));
      },
      over() {
        [523, 415, 311].forEach((f, i) => tone({ freq: f, dur: 0.34, type: 'sine', vol: 0.1, delay: i * 0.16 }));
      },
    };
  })();

  /* ---------------- поле ---------------- */

  function buildHoles() {
    const tpl = $('#holeTemplate');
    field.innerHTML = '';
    holes.length = 0;

    for (let i = 0; i < CFG.holes; i += 1) {
      const el = tpl.content.firstElementChild.cloneNode(true);
      el.dataset.index = String(i);
      el.style.setProperty('--d', `${i * 45}ms`);
      el.setAttribute('aria-label', `Норка ${i + 1}`);
      field.appendChild(el);

      holes.push({
        el,
        mole: $('.mole', el),
        timer: 0,
        state: 'idle',   // idle | up | leaving
        gold: false,
      });
    }
  }

  function resetHoles() {
    holes.forEach((h) => {
      clearTimeout(h.timer);
      h.state = 'idle';
      h.gold = false;
      h.el.classList.remove('is-up', 'is-hit', 'is-gold', 'is-leaving', 'is-miss');
      h.el.setAttribute('aria-label', 'Пустая норка');
    });
  }

  function progress() {
    return clamp(1 - state.timeLeft / CFG.duration, 0, 1);
  }

  /* ---------------- кроты ---------------- */

  function popUp(hole) {
    if (state.phase !== 'playing' || hole.state !== 'idle') return;

    hole.state = 'up';
    hole.gold = progress() > 0.2 && Math.random() < CFG.goldChance;
    hole.el.classList.remove('is-hit', 'is-miss');
    hole.el.classList.toggle('is-gold', hole.gold);
    hole.el.classList.add('is-up');
    hole.el.setAttribute('aria-label', hole.gold ? 'Золотой крот!' : 'Крот! Бей!');
    audio.pop();

    const life = clamp(1520 - 780 * progress(), 720, 1520) * (hole.gold ? 0.85 : 1);
    hole.timer = window.setTimeout(() => escape(hole), life);
  }

  function escape(hole) {
    if (hole.state !== 'up') return;
    clearTimeout(hole.timer);
    hole.state = 'leaving';
    hole.el.classList.add('is-leaving');
    hole.el.classList.remove('is-up');
    hole.el.setAttribute('aria-label', 'Пустая норка');
    audio.escape();
    if (state.combo > 0) {
      state.combo = 0;
      updateHud();
    }
    state.escaped += 1;
    hole.timer = window.setTimeout(() => {
      hole.el.classList.remove('is-leaving', 'is-gold');
      hole.state = 'idle';
      hole.gold = false;
    }, 260);
  }

  function whack(hole) {
    if (state.phase !== 'playing') return;

    // клик по уже уходящему кроту не считается промахом — это тот же крот
    if (hole.state !== 'up') {
      if (hole.state === 'idle') miss(hole);
      return;
    }

    clearTimeout(hole.timer);
    hole.state = 'leaving';
    hole.el.classList.add('is-hit');
    hole.el.setAttribute('aria-label', 'Крот получил и грустит');
    // is-up снимаем не сразу: сначала видно грустное лицо, потом крот уезжает в норку

    const gain = CFG.basePoints + Math.min(state.combo, CFG.comboMax) * CFG.comboStep;
    const points = hole.gold ? gain * CFG.goldMult : gain;

    state.hits += 1;
    state.score += points;
    state.combo += 1;
    state.bestCombo = Math.max(state.bestCombo, state.combo);

    if (hole.gold) audio.gold();
    else audio.hit();

    flyPoints(hole, points, hole.gold);
    burst(hole, hole.gold ? 16 : 11, hole.gold);
    updateHud(true);

    // грустное лицо держится, затем крот уезжает в норку
    hole.timer = window.setTimeout(() => {
      hole.el.classList.remove('is-up');
      hole.el.classList.add('is-leaving');
      hole.timer = window.setTimeout(() => {
        hole.el.classList.remove('is-hit', 'is-leaving', 'is-gold');
        hole.state = 'idle';
        hole.gold = false;
      }, CFG.diveTime);
    }, CFG.sadTime);
  }

  function miss(hole) {
    state.misses += 1;
    if (state.combo > 0) state.combo = 0;
    audio.miss();
    hole.el.classList.add('is-miss');
    window.setTimeout(() => hole.el.classList.remove('is-miss'), 240);
    updateHud();
  }

  /* ---------------- эффекты ---------------- */

  function flyPoints(hole, points, gold) {
    const el = document.createElement('span');
    el.className = gold ? 'points points--gold' : 'points';
    el.textContent = `+${fmt.format(points)}`;
    hole.el.appendChild(el);
    window.setTimeout(() => el.remove(), 900);
  }

  function burst(hole, count, gold) {
    const palette = gold ? ['#f5c33b', '#ffe066', '#ffb703'] : ['#8b5e3c', '#a9744b', '#6d4526', '#c08a55'];
    for (let i = 0; i < count; i += 1) {
      const p = document.createElement('span');
      p.className = 'particle';
      const angle = rand(-Math.PI * 0.92, -Math.PI * 0.08);
      const dist = rand(44, 108);
      p.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
      p.style.setProperty('--dy', `${Math.sin(angle) * dist}px`);
      p.style.setProperty('--r', `${randInt(-200, 200)}deg`);
      p.style.left = `${rand(38, 62)}%`;
      p.style.top = `${rand(60, 76)}%`;
      p.style.width = `${rand(4, 9).toFixed(1)}px`;
      p.style.height = p.style.width;
      p.style.background = pick(palette);
      p.style.animationDelay = `${randInt(0, 60)}ms`;
      hole.el.appendChild(p);
      window.setTimeout(() => p.remove(), 820);
    }
  }

  /* ---------------- HUD ---------------- */

  function updateHud(animated) {
    els.score.textContent = fmt.format(state.score);
    els.combo.textContent = `×${state.combo}`;
    els.comboCell.classList.toggle('is-hot', state.combo >= 2);

    if (animated) {
      els.score.classList.remove('pulse-score');
      // перезапуск анимации
      void els.score.offsetWidth;
      els.score.classList.add('pulse-score');

      if (state.combo >= 2) {
        els.combo.classList.remove('pulse');
        void els.combo.offsetWidth;
        els.combo.classList.add('pulse');
      }
    }

    els.best.textContent = fmt.format(state.best);
  }

  function renderTime() {
    const left = state.timeLeft;
    els.time.textContent = String(Math.ceil(left));
    const ratio = clamp(left / CFG.duration, 0, 1);
    els.timeFill.style.transform = `scaleX(${ratio})`;
    els.timeFill.classList.toggle('is-warn', ratio <= 0.5 && ratio > 0.2);
    els.timeFill.classList.toggle('is-danger', ratio <= 0.2);
    els.hud.classList.toggle('is-danger', left <= 5 && state.phase === 'playing');
  }

  /* ---------------- модальные окна ---------------- */

  const ART = `
    <svg viewBox="0 0 120 120" width="84" height="84" aria-hidden="true">
      <ellipse cx="60" cy="72" rx="44" ry="42" fill="#a2663d"/>
      <ellipse cx="36" cy="40" rx="11" ry="12" fill="#85512f"/>
      <ellipse cx="84" cy="40" rx="11" ry="12" fill="#85512f"/>
      <ellipse cx="60" cy="86" rx="26" ry="20" fill="#f0c9a2"/>
      <circle cx="45" cy="66" r="9" fill="#fffdf6"/>
      <circle cx="75" cy="66" r="9" fill="#fffdf6"/>
      <circle cx="46" cy="68" r="4.4" fill="#2a1a12"/>
      <circle cx="74" cy="68" r="4.4" fill="#2a1a12"/>
      <ellipse cx="60" cy="82" rx="7" ry="5" fill="#e28397"/>
      <path d="M52 96q8 6 16 0" fill="none" stroke="#3a241a" stroke-width="3.4" stroke-linecap="round"/>
    </svg>`;

  function renderReady() {
    modal.innerHTML = `
      <div class="modal__art">${ART}</div>
      <p class="modal__kicker">Аркада на 45 секунд</p>
      <h1 class="modal__title" id="modalTitle">КРОТОБОЙ</h1>
      <p class="modal__text">Кроты вылезают из норок. Попади по ним курсором — крот загрустит и спрячется обратно в ямку. Не успел — уйдёт сам, и комбо сгорит.</p>
      <ul class="modal__rules">
        <li><b>+100</b> за крота, серия попаданий повышает очки</li>
        <li><b>×3</b> за редкого золотого крота</li>
        <li><b>Рекорд</b> сохраняется в браузере</li>
      </ul>
      <button class="btn" type="button" data-action="start">Играть</button>
      <p class="modal__hint">Совет: бей по кроту одним лёгким кликом — так быстрее</p>
    `;
  }

  function renderOver(isRecord) {
    const total = state.hits + state.misses;
    const accuracy = total ? Math.round((state.hits / total) * 100) : 0;
    modal.innerHTML = `
      <p class="modal__kicker">Время вышло</p>
      <h1 class="modal__title" id="modalTitle">${isRecord ? 'Новый рекорд!' : 'Кроты разбежались'}</h1>
      <div class="modal__score">${fmt.format(state.score)}</div>
      <div class="result">
        <div class="result__cell"><span>Попаданий</span><strong>${fmt.format(state.hits)}</strong></div>
        <div class="result__cell"><span>Точность</span><strong>${accuracy}%</strong></div>
        <div class="result__cell"><span>Макс. комбо</span><strong>×${state.bestCombo}</strong></div>
        <div class="result__cell"><span>Рекорд</span><strong>${fmt.format(state.best)}</strong></div>
      </div>
      <button class="btn" type="button" data-action="start">Ещё раз</button>
      ${isRecord ? '<p class="modal__hint">Рекорд обновлён и сохранён 🎉</p>' : '<p class="modal__hint">Собери серию из 5 попаданий — очки растут</p>'}
    `;
  }

  function showModal() {
    overlay.classList.remove('is-hidden');
    overlay.removeAttribute('aria-hidden');
    const btn = $('[data-action="start"]', modal);
    if (btn) btn.focus({ preventScroll: true });
  }

  function hideModal() {
    overlay.classList.add('is-hidden');
    overlay.setAttribute('aria-hidden', 'true');
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
  }

  /* ---------------- ход игры ---------------- */

  function loop() {
    if (state.phase !== 'playing') return;

    const left = Math.max(0, state.endsAt - performance.now());
    state.timeLeft = left / 1000;
    renderTime();

    if (left <= 0) {
      finish();
      return;
    }
    rafId = requestAnimationFrame(loop);
  }

  function scheduleSpawn() {
    clearTimeout(spawnTimer);
    if (state.phase !== 'playing') return;

    const p = progress();
    const delay = rand(520 - 250 * p, 900 - 380 * p);

    spawnTimer = window.setTimeout(() => {
      if (state.phase !== 'playing') return;

      const maxActive = p > 0.66 ? 3 : p > 0.33 ? 2 : 1;
      const active = holes.reduce((n, h) => n + (h.state === 'up' ? 1 : 0), 0);

      if (active < maxActive) {
        const free = holes.filter((h) => h.state === 'idle');
        if (free.length) popUp(pick(free));
      }
      scheduleSpawn();
    }, delay);
  }

  function startGame() {
    clearTimeout(spawnTimer);
    cancelAnimationFrame(rafId);
    resetHoles();

    state.phase = 'playing';
    state.score = 0;
    state.combo = 0;
    state.bestCombo = 0;
    state.hits = 0;
    state.misses = 0;
    state.escaped = 0;
    state.timeLeft = CFG.duration;
    state.endsAt = performance.now() + CFG.duration * 1000;

    hideModal();
    updateHud();
    renderTime();
    audio.unlock();

    rafId = requestAnimationFrame(loop);
    scheduleSpawn();
  }

  function finish() {
    state.phase = 'over';
    cancelAnimationFrame(rafId);
    clearTimeout(spawnTimer);
    resetHoles();
    state.timeLeft = 0;
    renderTime();

    const isRecord = state.score > state.best;
    if (isRecord) {
      state.best = state.score;
      writeStore(STORE.best, String(state.best));
    }
    updateHud();
    audio.over();
    renderOver(isRecord);
    showModal();
  }

  /* ---------------- ввод ---------------- */

  field.addEventListener('pointerdown', (event) => {
    const holeEl = event.target.closest ? event.target.closest('.hole') : null;
    if (!holeEl) return;
    event.preventDefault();
    if (state.phase !== 'playing') return;
    whack(holes[Number(holeEl.dataset.index)]);
  });

  field.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
    const holeEl = event.target.closest ? event.target.closest('.hole') : null;
    if (!holeEl) return;
    event.preventDefault();
    if (state.phase !== 'playing') return;
    whack(holes[Number(holeEl.dataset.index)]);
  });

  modal.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-action="start"]');
    if (btn) startGame();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    if (event.target && event.target.closest && event.target.closest('button') &&
        !event.target.closest('[data-action="start"]')) {
      return; // фокус на кнопке звука и т. п. — не стартуем игру
    }
    if (state.phase === 'playing' || overlay.classList.contains('is-hidden')) return;
    const btn = $('[data-action="start"]', modal);
    if (btn) {
      event.preventDefault();
      startGame();
    }
  });

  // документ в фоне: сдвигаем дедлайн, чтобы игрок не терял время
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hiddenAt = performance.now();
    } else if (hiddenAt && state.phase === 'playing') {
      state.endsAt += performance.now() - hiddenAt;
      hiddenAt = 0;
    }
  });

  els.sound.addEventListener('click', () => {
    state.sound = !state.sound;
    writeStore(STORE.sound, state.sound ? '1' : '0');
    syncSound();
    if (state.sound) {
      audio.unlock();
      audio.pop();
    }
  });

  function syncSound() {
    els.soundIcon.textContent = state.sound ? '🔊' : '🔇';
    els.sound.setAttribute('aria-pressed', String(state.sound));
    els.sound.setAttribute('aria-label', state.sound ? 'Выключить звук' : 'Включить звук');
  }

  /* ---------------- запуск ---------------- */

  function init() {
    state.best = Number(readStore(STORE.best, 0)) || 0;
    state.sound = readStore(STORE.sound, '1') !== '0';

    buildHoles();
    syncSound();
    updateHud();
    renderTime();
    renderReady();
    showModal();

    if (new URLSearchParams(window.location.search).has('autostart')) {
      startGame();
    }

    // небольшой API для отладки и автотестов
    window.__krotoboy = {
      state,
      holes,
      startGame,
      finish,
      whack,
      popUp,
      progress,
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
