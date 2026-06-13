/* =========================================================================
 * app.js — 状態管理・UI・永続化（localStorage）
 * ========================================================================= */

const STORE_KEY = 'oripa_state_v1';

const state = loadState();

function defaultState() {
  return {
    points: 3000,                 // 初期ポイント（=デモ用に付与）
    collection: {},               // prizeId -> { qty, status }  status: 'owned' | 'shipping'
    // 在庫はORIPA_LIST側を直接いじるので、保存して復元する
    stockOverrides: {},           // prizeId -> 残り在庫
    initialStock: {},             // oripaId -> 初期在庫合計（在庫ゲージ用）
    muted: false,                 // 効果音ミュート
    bgm: false,                   // BGM ON/OFF
    revealMode: 'auto',           // 'auto' | 'tap' | 'skip'
    newIds: [],                   // 直近の排出（所持カードのNEW表示用）
    pity: {},                     // oripaId -> SSRが出ていない連続回数（天井）
    history: [],                  // 排出履歴（新しい順）
    lastPull: null,               // { oripaId, n }（もう一度引く用）
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const s = raw ? JSON.parse(raw) : defaultState();
    // 保存済み在庫をORIPA_LISTへ反映
    if (s.stockOverrides) {
      for (const oripa of ORIPA_LIST) {
        for (const p of oripa.prizes) {
          if (s.stockOverrides[p.id] != null) p.stock = s.stockOverrides[p.id];
        }
      }
    }
    return Object.assign(defaultState(), s);
  } catch {
    return defaultState();
  }
}

function saveState() {
  const overrides = {};
  for (const oripa of ORIPA_LIST) for (const p of oripa.prizes) overrides[p.id] = p.stock;
  state.stockOverrides = overrides;
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
}

/* ---------- helpers ---------- */
const $ = sel => document.querySelector(sel);
const fmt = n => n.toLocaleString('ja-JP');
const prizeById = id => {
  for (const o of ORIPA_LIST) { const p = o.prizes.find(x => x.id === id); if (p) return p; }
  return null;
};
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 1800);
}

/* ---------- gacha actions ---------- */
const PITY_THRESHOLD = 50;   // この回数SSRが出なければ次は天井でSSR確定

function pull(oripaId, n) {
  const oripa = ORIPA_LIST.find(o => o.id === oripaId);
  const cost = oripa.price * n;
  if (state.points < cost) { toast('ポイントが足りません'); return; }

  const remaining = oripa.prizes.reduce((s, p) => s + p.stock, 0);
  if (remaining < n) { toast('在庫が不足しています'); return; }

  state.lastPull = { oripaId, n };
  const prevPoints = state.points;
  state.points -= cost;

  // 天井つき抽選（1枚ずつ。SSR連続未排出が閾値に達したら確定SSR）
  if (state.pity[oripaId] == null) state.pity[oripaId] = 0;
  const results = [];
  let pityHit = false;
  for (let i = 0; i < n; i++) {
    state.pity[oripaId]++;
    let got;
    if (state.pity[oripaId] >= PITY_THRESHOLD) {
      got = drawOnce(oripa.prizes, { minRank: RARITY.SSR.rank }) || drawOnce(oripa.prizes);
      if (got && got.rarity === 'SSR') pityHit = true;
    } else {
      got = drawOnce(oripa.prizes);
    }
    if (!got) break;                              // 在庫切れ
    if (got.rarity === 'SSR') state.pity[oripaId] = 0;
    results.push(got);
  }
  // 10連R以上1枚保証
  if (n >= 10 && results.length && !results.some(p => RARITY[p.rarity].rank >= RARITY.R.rank)) {
    const wi = results.reduce((w, p, idx, a) => RARITY[p.rarity].rank < RARITY[a[w].rarity].rank ? idx : w, 0);
    results[wi].stock += 1;
    const better = drawOnce(oripa.prizes, { minRank: RARITY.R.rank });
    if (better) results[wi] = better;
  }

  state.newIds = [];
  for (const p of results) {
    const entry = state.collection[p.id] || { qty: 0, status: 'owned' };
    entry.qty += 1;
    state.collection[p.id] = entry;
    if (!state.newIds.includes(p.id)) state.newIds.push(p.id);
  }
  // 履歴に記録（新しい順、最大50件）
  state.history.unshift({
    t: Date.now(), oripaId, oripaName: oripa.name, n: results.length, pity: pityHit,
    items: results.map(p => ({ id: p.id, name: p.name, rarity: p.rarity, point: p.point })),
  });
  state.history = state.history.slice(0, 50);

  saveState();
  countUp($('#points-value'), prevPoints, state.points);
  renderOripa();
  if (pityHit) toast('🎉 天井到達！ SSR確定');
  showResults(oripa, results);
}

/* 数値カウントアップ演出 */
function countUp(el, from, to, dur = 600) {
  const start = performance.now();
  function step(now) {
    const t = Math.min(1, (now - start) / dur);
    const ease = 1 - Math.pow(1 - t, 3);
    el.textContent = fmt(Math.round(from + (to - from) * ease));
    if (t < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

/* ---------- prize disposition (両方の導線をデモ) ---------- */
function convertToPoints(prizeId) {
  const entry = state.collection[prizeId];
  const p = prizeById(prizeId);
  if (!entry || entry.qty <= 0) return;
  entry.qty -= 1;
  state.points += p.point;
  if (entry.qty <= 0) delete state.collection[prizeId];
  saveState(); renderWallet(); renderCollection();
  toast(`+${fmt(p.point)}pt 還元しました`);
}

function requestShipping(prizeId) {
  const entry = state.collection[prizeId];
  if (!entry || entry.qty <= 0) return;
  entry.status = 'shipping';
  saveState(); renderCollection();
  toast('発送申請を受け付けました（デモ）');
}

/* ---------- wallet ---------- */
function charge(amount) { const prev = state.points; state.points += amount; saveState(); countUp($('#points-value'), prev, state.points); toast(`+${fmt(amount)}pt チャージ`); }

function renderWallet() { $('#points-value').textContent = fmt(state.points); }

/* ---------- oripa list ---------- */
function rarityPill(rarity) {
  const r = RARITY[rarity];
  return `<span class="pill" style="background:${r.color}">${r.label}</span>`;
}

/** トレカ風カードのHTMLを生成（結果・所持カードで共用） */
function tcgCard(p) {
  const r = RARITY[p.rarity];
  const cls = ['tcg', p.rarity.toLowerCase()];
  if (r.holo) cls.push('holo');

  const fx = `<div class="glare"></div>${r.holo ? '<div class="sparkles"></div>' : ''}`;

  if (p.image) {
    // 画像モード: 実カード画像 + レア度縁 + ホロ光沢 + レア度バッジ
    cls.push('has-img');
    return `<div class="${cls.join(' ')}" style="--r-color:${r.color}">
      <div class="tcg-img" style="background-image:url('${p.image}')"></div>
      ${fx}
      <span class="tcg-badge">${r.label}</span>
    </div>`;
  }
  // 枠描画モード
  return `<div class="${cls.join(' ')}" style="--r-color:${r.color}">
    ${fx}
    <div class="tcg-head">
      <div class="tcg-name">${p.name}</div>
      <div class="tcg-stat">${p.stat || ''}</div>
    </div>
    <div class="tcg-art">${p.art || '🎴'}</div>
    <div class="tcg-foot">
      ${p.type ? `<span class="tcg-type" style="background:${p.typeColor || '#9aa4b2'}">${p.type}</span>` : '<span></span>'}
      <span class="tcg-rar">${r.label}</span>
    </div>
  </div>`;
}

function ratesTable(oripa) {
  const total = oripa.prizes.reduce((s, p) => s + p.weight, 0);
  const rows = [...oripa.prizes]
    .sort((a, b) => RARITY[b.rarity].rank - RARITY[a.rarity].rank)
    .map(p => {
      const pct = ((p.weight / total) * 100).toFixed(2);
      return `<tr><td>${rarityPill(p.rarity)}</td><td>${p.name}</td>
        <td style="text-align:right">${pct}%</td><td style="text-align:right">残${p.stock}</td></tr>`;
    }).join('');
  return `<details class="rates"><summary>提供割合・在庫を見る</summary>
    <table>${rows}</table></details>`;
}

function renderOripa() {
  const grid = $('#oripa-grid');
  grid.innerHTML = ORIPA_LIST.map(o => {
    const remaining = o.prizes.reduce((s, p) => s + p.stock, 0);
    const initial = state.initialStock[o.id] || remaining || 1;
    const pct = Math.max(0, Math.min(100, Math.round(remaining / initial * 100)));
    const sold = remaining <= 0;

    // A-3: 目玉カード（高レア順に最大3枚）の画像をバナーに扇状表示
    const rots = ['-8deg', '0deg', '8deg'];
    const preview = [...o.prizes]
      .sort((a, b) => RARITY[b.rarity].rank - RARITY[a.rarity].rank)
      .filter(p => p.image).slice(0, 3)
      .map((p, i) => `<div class="pv" style="--rot:${rots[i] || '0deg'};background-image:url('${p.image}')"></div>`)
      .join('');

    return `<div class="oripa">
      <div class="oripa-banner" style="background:linear-gradient(135deg, ${o.accent}44, #0e1118)">
        <div class="banner-preview">${preview}</div>
        <span class="banner-emoji">${o.emoji}</span>
      </div>
      <div class="oripa-body">
        <div class="oripa-name">${o.name}</div>
        <div class="oripa-sub">${o.subtitle}</div>
        <div class="stock-gauge">
          <div class="bar"><div class="fill ${pct <= 25 ? 'low' : ''}" style="width:${pct}%"></div></div>
          <div class="label"><span>残り在庫</span><span>${remaining} / ${initial} 口</span></div>
        </div>
        <div class="pity">🔥 天井まであと <b>${Math.max(0, PITY_THRESHOLD - (state.pity[o.id] || 0))}</b> 回でSSR確定</div>
        <div class="oripa-actions">
          <button class="btn btn-primary" ${sold ? 'disabled' : ''} data-pull="${o.id}" data-n="1">1連 ${fmt(o.price)}pt</button>
          <button class="btn" ${sold || remaining < 10 ? 'disabled' : ''} data-pull="${o.id}" data-n="10">10連 ${fmt(o.price * 10)}pt</button>
        </div>
        ${ratesTable(o)}
      </div>
    </div>`;
  }).join('');

  grid.querySelectorAll('[data-pull]').forEach(btn => {
    btn.onclick = () => pull(btn.dataset.pull, Number(btn.dataset.n));
  });
}

/* ---------- 効果音 / BGM（WebAudioで合成。音源ファイル不要） ---------- */
let audioCtx = null;
function ensureAudio() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();   // iOS/Chromeのジェスチャ要件対策
  return audioCtx;
}
function beep(freq, dur = 0.12, type = 'triangle', gain = 0.16) {
  if (state.muted) return;
  try {
    const ctx = ensureAudio();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(gain, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
    o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + dur);
  } catch {}
}

/* BGM: ゆるいパッド + 不定期のきらめき音の環境ループ */
let bgmNodes = null;
function startBGM() {
  if (bgmNodes) return;
  try {
    const ctx = ensureAudio();
    const master = ctx.createGain(); master.gain.value = 0; master.connect(ctx.destination);
    master.gain.linearRampToValueAtTime(0.05, ctx.currentTime + 1.5);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 700; lp.connect(master);
    const oscs = [130.81, 196.0, 261.63].map(f => {     // C3 G3 C4 パッド
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
      const g = ctx.createGain(); g.gain.value = 0.3; o.connect(g); g.connect(lp); o.start(); return o;
    });
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.08;        // ゆっくり揺らす
    const lfoG = ctx.createGain(); lfoG.gain.value = 0.02; lfo.connect(lfoG); lfoG.connect(master.gain); lfo.start();
    const scale = [523.25, 587.33, 659.25, 783.99, 880.0];                  // Cメジャーペンタ
    const timer = setInterval(() => {
      if (!bgmNodes) return;
      const f = scale[Math.floor(Math.random() * scale.length)];
      const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = f;
      const g = ctx.createGain(); g.gain.value = 0; o.connect(g); g.connect(master);
      const t = ctx.currentTime;
      g.gain.linearRampToValueAtTime(0.03, t + 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
      o.start(t); o.stop(t + 1.5);
    }, 1600);
    bgmNodes = { master, oscs, lfo, timer };
  } catch {}
}
function stopBGM() {
  if (!bgmNodes) return;
  const { master, oscs, lfo, timer } = bgmNodes;
  clearInterval(timer);
  try {
    const t = audioCtx.currentTime;
    master.gain.linearRampToValueAtTime(0, t + 0.5);
    oscs.forEach(o => o.stop(t + 0.6)); lfo.stop(t + 0.6);
  } catch {}
  bgmNodes = null;
}
function toggleBGM() {
  state.bgm = !state.bgm; saveState(); updateBgmBtn();
  if (state.bgm) startBGM(); else stopBGM();
}
function updateBgmBtn() { $('#bgm-btn').textContent = state.bgm ? '🎵 BGM ON' : '🎵 BGM OFF'; }
// レア度ごとの“めくり音”
function revealSound(rarity) {
  if (rarity === 'SSR') { beep(880, .1); setTimeout(() => beep(1320, .18), 90); setTimeout(() => beep(1760, .28), 200); }
  else if (rarity === 'SR') { beep(660, .1); setTimeout(() => beep(990, .2), 90); }
  else if (rarity === 'R') { beep(520, .12); }
  else { beep(360, .08, 'sine', 0.1); }
}
// SSRファンファーレ（和音アルペジオ）
function fanfare() {
  const seq = [523, 659, 784, 1047, 1319]; // C E G C E
  seq.forEach((f, i) => setTimeout(() => beep(f, .3, 'triangle', .14), i * 110));
  setTimeout(() => { beep(1047, .5, 'sine', .1); beep(1568, .5, 'triangle', .08); }, seq.length * 110);
}

/* ---------- result overlay ---------- */
let revealTimers = [];
let currentResults = [];   // ズーム参照用に保持
let packOpening = false;

/* showResults = ①パック開封ステージから開始（skipモードは直接結果へ） */
function showResults(oripa, results) {
  clearTimers();
  // 山場演出: 低レア→高レア順に並べ替え（最後にめくるのが最高レア）
  currentResults = [...results].sort((a, b) => RARITY[a.rarity].rank - RARITY[b.rarity].rank);
  const hasSSR = currentResults.some(p => p.rarity === 'SSR');

  const best = currentResults[currentResults.length - 1];
  $('#result-title').innerHTML = `${oripa.name} を${results.length}連！　最高レア: ${rarityPill(best.rarity)}`;
  $('#summary').classList.add('hidden');
  $('#overlay').classList.add('show');

  if (state.revealMode === 'skip') {
    // パック・めくり演出を飛ばして即結果
    $('#pack-stage').style.display = 'none';
    buildCards(currentResults, true);
    if (hasSSR) { flash(); rays(); shake(); fanfare(); confettiBurst(); }
    showSummary(currentResults);
    return;
  }

  // パックを表示
  $('#reveal-stage').style.display = 'none';
  const ps = $('#pack-stage'); ps.style.display = 'flex';
  const pack = $('#pack');
  pack.className = 'pack' + (hasSSR ? ' hot' : '');
  pack.style.setProperty('--pk-accent', oripa.accent);
  const face = `<div class="pack-face"><div class="pack-tape"></div><span class="pack-emoji">${oripa.emoji}</span></div>`;
  pack.innerHTML =
    `<div class="pack-half top">${face}</div>` +
    `<div class="pack-half bottom">${face}</div>` +
    `<div class="pack-shine"></div>` +
    `<div class="pack-beam"></div>`;
  $('#pack-hint').textContent = hasSSR ? '⚡ 高レアの気配…！ タップで開封' : 'タップで開封';
  packOpening = false;
  pack.onclick = () => openPack(oripa, hasSSR);

  $('#overlay').classList.add('show');
}

/* ①パックを開ける → ②めくり演出へ */
function openPack(oripa, hasSSR) {
  if (packOpening) return;
  packOpening = true;
  ripSound();
  const pack = $('#pack');
  pack.onclick = null;
  pack.classList.add('opening');
  packShreds(oripa.accent);
  if (hasSSR) flash();
  setTimeout(() => { $('#pack-stage').style.display = 'none'; runReveal(currentResults); }, 600);
}

/* 破る音（ビリッ＋抜ける音） */
function ripSound() {
  beep(820, .05, 'sawtooth', .14);
  setTimeout(() => beep(440, .07, 'sawtooth', .12), 50);
  setTimeout(() => beep(240, .12, 'sawtooth', .1), 110);
  setTimeout(() => beep(620, .2, 'sine', .08), 180); // 中身が抜ける余韻
}

/* 紙片を飛び散らせる */
function packShreds(color) {
  const wrap = $('#confetti');
  const frag = document.createDocumentFragment();
  for (let i = 0; i < 18; i++) {
    const s = document.createElement('div');
    s.className = 'shred';
    const ang = randUnit() * Math.PI * 2;
    const dist = 120 + randUnit() * 180;
    s.style.setProperty('--tx', Math.cos(ang) * dist + 'px');
    s.style.setProperty('--ty', (Math.sin(ang) * dist - 40) + 'px'); // 少し上向き
    s.style.setProperty('--rot', (randUnit() * 720 - 360) + 'deg');
    s.style.setProperty('--pk', i % 3 === 0 ? '#fff3c4' : color);
    s.style.animationDelay = (randUnit() * 0.08) + 's';
    frag.appendChild(s);
    setTimeout(() => s.remove(), 900);
  }
  wrap.appendChild(frag);
}

/* カードDOMを構築（revealed=true なら最初から表向き） */
function buildCards(results, revealed) {
  const box = $('#result-grid');
  $('#reveal-stage').style.display = '';
  box.innerHTML = results.map((p, i) =>
    `<div class="flip-card ${revealed ? 'revealed' : ''} ${p.rarity === 'SSR' ? 'hot' : ''}" data-i="${i}">
       <div class="flip-inner">
         <div class="flip-face card-back">★</div>
         <div class="flip-face flip-front">${tcgCard(p)}</div>
       </div>
     </div>`).join('');
}

/* ②めくり演出（auto=自動カスケード / tap=タップでめくる） */
function runReveal(results) {
  buildCards(results, false);
  const cards = [...$('#result-grid').querySelectorAll('.flip-card')];

  if (state.revealMode === 'tap') {
    $('#pack-hint'); // タップモード: 各カードをクリックでめくる
    cards.forEach((el, i) => { el.style.cursor = 'pointer'; el.onclick = () => flipOne(el, i); });
    toast('カードをタップしてめくろう');
    return;
  }

  // auto: 順番に自動でめくる。めくる直前にオーラ予兆を出す
  cards.forEach((el, i) => {
    const rar = results[i].rarity;
    const base = 350 + i * 420;
    if (RARITY[rar].rank >= RARITY.R.rank) {
      const ta = setTimeout(() => el.querySelector('.card-back').classList.add('aura-' + rar.toLowerCase()), base - 250);
      revealTimers.push(ta);
    }
    const t = setTimeout(() => flipOne(el, i), base);
    revealTimers.push(t);
  });
}

/* 1枚めくる（共通）— ガコッと落下しながらめくれる */
function flipOne(el, i) {
  if (el.classList.contains('revealed')) return;
  el.classList.add('revealed', 'drop');
  el.onclick = null; el.style.cursor = '';
  const rar = currentResults[i].rarity;
  setTimeout(() => thud(rar), 360);                 // 着地の重い音
  const ts = setTimeout(() => {                       // 着地と同時にレア度音
    revealSound(rar);
    if (rar === 'SSR') { rays(); shake(); fanfare(); confettiBurst(); }
    else if (rar === 'SR') confettiBurst(40);
  }, 380);
  revealTimers.push(ts);
  if (allRevealed()) showSummary(currentResults);
}

/* 着地の「ドスッ」音（レア度で重み付け） */
function thud(rarity) {
  const g = rarity === 'SSR' ? .3 : .2;
  beep(150, .12, 'sine', g);
  beep(85, .16, 'triangle', g * .8);
}

function allRevealed() {
  return [...document.querySelectorAll('#result-grid .flip-card')].every(el => el.classList.contains('revealed'));
}

function revealAll() {
  clearTimers();
  const cards = [...document.querySelectorAll('#result-grid .flip-card:not(.revealed)')];
  let ssr = false;
  cards.forEach(el => {
    el.classList.add('revealed'); el.onclick = null; el.style.cursor = '';
    if (currentResults[+el.dataset.i]?.rarity === 'SSR') ssr = true;
  });
  if (ssr) { rays(); shake(); fanfare(); confettiBurst(); }
  showSummary(currentResults);
}
function clearTimers() { revealTimers.forEach(clearTimeout); revealTimers = []; }

/* ---- 演出ヘルパ ---- */
function flash() { const f = $('#flash'); f.classList.remove('go'); void f.offsetWidth; f.classList.add('go'); }
function rays() { const r = $('#rays'); r.classList.remove('go'); void r.offsetWidth; r.classList.add('go'); }
function shake() { const b = $('#overlay .result-box'); b.classList.remove('shake'); void b.offsetWidth; b.classList.add('shake'); }

/* ---- 結果サマリー ---- */
function showSummary(results) {
  const order = ['SSR', 'SR', 'R', 'N'];
  const counts = {}; let total = 0;
  results.forEach(p => { counts[p.rarity] = (counts[p.rarity] || 0) + 1; total += p.point; });
  const chips = order.filter(r => counts[r]).map(r =>
    `<span class="chip" style="background:${RARITY[r].color}">${r} ×${counts[r]}</span>`).join('');
  const el = $('#summary');
  el.innerHTML = `${chips}<span class="total">合計還元価値 <b id="sum-total">0</b>pt</span>`;
  el.classList.remove('hidden');
  countUp($('#sum-total'), 0, total, 700);
}

function closeResults() { clearTimers(); $('#overlay').classList.remove('show'); renderCollection(); }

/* ---------- ② 紙吹雪 ---------- */
function confettiBurst(count = 90) {
  const colors = ['#ffb800', '#fff3c4', '#ffd75e', '#ff8a3b', '#b06bff', '#3da5ff'];
  const wrap = $('#confetti');
  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    const c = document.createElement('i');
    const left = randPct();           // 0-100%
    const dur = 1.6 + randUnit() * 1.8;
    const delay = randUnit() * 0.3;
    c.style.left = left + '%';
    c.style.background = colors[i % colors.length];
    c.style.animationDuration = dur + 's';
    c.style.animationDelay = delay + 's';
    c.style.transform = `translateX(${(randUnit() - 0.5) * 80}px)`;
    frag.appendChild(c);
    setTimeout(() => c.remove(), (dur + delay) * 1000 + 200);
  }
  wrap.appendChild(frag);
}
function randPct() { return Math.floor(randUnit() * 100); }
function randUnit() { return Math.random(); }

/* ---------- ③ カードズーム ---------- */
function showZoom(p) {
  const z = $('#zoom');
  z.innerHTML = tcgCard(p) +
    `<div class="zoom-meta">${rarityPill(p.rarity)} ${p.name}<div class="sub">還元 ${fmt(p.point)}pt</div></div>`;
  z.classList.add('show');
}
function closeZoom() { $('#zoom').classList.remove('show'); }

/* ---------- collection ---------- */
function renderCollection() {
  const wrap = $('#coll-grid');
  const ids = Object.keys(state.collection).filter(id => state.collection[id].qty > 0);
  if (ids.length === 0) { wrap.innerHTML = `<div class="empty">まだカードを持っていません。ガチャを回してみよう！</div>`; return; }

  ids.sort((a, b) => RARITY[prizeById(b).rarity].rank - RARITY[prizeById(a).rarity].rank);
  wrap.innerHTML = ids.map(id => {
    const p = prizeById(id); const e = state.collection[id];
    const shipping = e.status === 'shipping';
    const isNew = state.newIds.includes(id);
    return `<div class="coll-item">
      <div class="coll-card-wrap" data-zoom="${id}">
        ${tcgCard(p)}
        ${isNew ? '<span class="new-badge">NEW</span>' : ''}
        <span class="qty-badge">×${e.qty}</span>
      </div>
      <div class="sub">${shipping ? '🚚 発送申請中' : `還元 ${fmt(p.point)}pt`}</div>
      <div class="coll-actions">
        <button class="btn btn-ghost" data-convert="${id}">ポイント還元</button>
        <button class="btn btn-ghost" data-ship="${id}" ${shipping ? 'disabled' : ''}>発送申請</button>
      </div>
    </div>`;
  }).join('');

  wrap.querySelectorAll('[data-convert]').forEach(b => b.onclick = () => convertToPoints(b.dataset.convert));
  wrap.querySelectorAll('[data-ship]').forEach(b => b.onclick = () => requestShipping(b.dataset.ship));
}

/* ---------- 排出履歴 ---------- */
function renderHistory() {
  const wrap = $('#history-list');
  if (!state.history.length) { wrap.innerHTML = `<div class="empty">まだ履歴がありません。ガチャを回すとここに記録されます。</div>`; return; }
  const order = ['SSR', 'SR', 'R', 'N'];
  wrap.innerHTML = state.history.map(h => {
    const counts = {}; h.items.forEach(p => counts[p.rarity] = (counts[p.rarity] || 0) + 1);
    const chips = order.filter(r => counts[r]).map(r =>
      `<span class="chip" style="background:${RARITY[r].color}">${r}×${counts[r]}</span>`).join('');
    const best = h.items.reduce((b, p) => RARITY[p.rarity].rank > RARITY[b.rarity].rank ? p : b, h.items[0]);
    const dt = new Date(h.t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    return `<div class="hist-row ${best.rarity === 'SSR' ? 'hl' : ''}">
      <div class="hist-head">
        <span class="hist-oripa">${h.oripaName} ${h.n}連 ${h.pity ? '<span class="pity-tag">天井</span>' : ''}</span>
        <span class="hist-time">${dt}</span>
      </div>
      <div class="hist-chips">${chips}</div>
      <div class="hist-best">最高: ${rarityPill(best.rarity)} ${best.name}</div>
    </div>`;
  }).join('');
}

/* ---------- tabs ---------- */
function switchTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  $('#view-gacha').style.display = name === 'gacha' ? '' : 'none';
  $('#view-collection').style.display = name === 'collection' ? '' : 'none';
  $('#view-history').style.display = name === 'history' ? '' : 'none';
  if (name === 'history') renderHistory();
  // 所持カードを開いたらNEW表示をクリア
  if (name === 'collection' && state.newIds.length) { state.newIds = []; saveState(); renderCollection(); }
}

/* ---------- reset (デモ用) ---------- */
function resetAll() {
  if (!confirm('全データ（ポイント・所持カード・在庫）を初期化します。よろしいですか？')) return;
  localStorage.removeItem(STORE_KEY);
  location.reload();
}

/* ---------- init ---------- */
function captureInitialStock() {
  for (const o of ORIPA_LIST) {
    const remaining = o.prizes.reduce((s, p) => s + p.stock, 0);
    if (state.initialStock[o.id] == null || remaining > state.initialStock[o.id]) {
      state.initialStock[o.id] = remaining;
    }
  }
}

function updateMuteBtn() { $('#mute-btn').textContent = state.muted ? '🔇 音OFF' : '🔊 音ON'; }

/* ③ 3Dホログラム傾き（zoom / collection の静止カード）。flip中の結果カードは除外 */
function setupTilt() {
  document.addEventListener('pointermove', e => {
    if (e.pointerType && e.pointerType !== 'mouse') return;  // タッチでは傾けない（タップ優先）
    const card = e.target.closest && e.target.closest('.tcg');
    if (!card || card.closest('.flip-front')) return;
    const rect = card.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width;
    const py = (e.clientY - rect.top) / rect.height;
    card.classList.add('tilt');
    card.style.setProperty('--ry', ((px - .5) * 18).toFixed(1) + 'deg');
    card.style.setProperty('--rx', ((.5 - py) * 18).toFixed(1) + 'deg');
    card.style.setProperty('--gx', (px * 100).toFixed(0) + '%');
    card.style.setProperty('--gy', (py * 100).toFixed(0) + '%');
  });
  document.addEventListener('pointerout', e => {
    const card = e.target.closest && e.target.closest('.tcg');
    if (card) { card.classList.remove('tilt'); card.style.removeProperty('--rx'); card.style.removeProperty('--ry'); }
  });
}

function init() {
  captureInitialStock(); saveState();
  document.querySelectorAll('[data-charge]').forEach(b => b.onclick = () => charge(Number(b.dataset.charge)));
  $('#reset-btn').onclick = resetAll;
  $('#result-close').onclick = closeResults;
  $('#reveal-all-btn').onclick = revealAll;
  $('#repeat-btn').onclick = () => {
    const lp = state.lastPull; if (!lp) return;
    closeResults();
    pull(lp.oripaId, lp.n);
  };
  $('#mute-btn').onclick = () => { state.muted = !state.muted; saveState(); updateMuteBtn(); if (!state.muted) beep(660, .08); };
  $('#bgm-btn').onclick = toggleBGM;
  document.querySelectorAll('.tab').forEach(t => t.onclick = () => switchTab(t.dataset.tab));

  // ③ カードズーム（イベント委譲）
  $('#result-grid').onclick = e => {
    const card = e.target.closest('.flip-card.revealed');
    if (card) showZoom(currentResults[+card.dataset.i]);
  };
  $('#coll-grid').onclick = e => {
    const w = e.target.closest('[data-zoom]');
    if (w) showZoom(prizeById(w.dataset.zoom));
  };
  $('#zoom').onclick = closeZoom;

  // 演出モード設定
  const modeSel = $('#reveal-mode');
  modeSel.value = state.revealMode;
  modeSel.onchange = () => { state.revealMode = modeSel.value; saveState(); };
  setupTilt();
  updateMuteBtn(); updateBgmBtn();
  renderWallet(); renderOripa(); renderCollection(); switchTab('gacha');
}
document.addEventListener('DOMContentLoaded', init);
