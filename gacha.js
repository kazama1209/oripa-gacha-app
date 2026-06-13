/* =========================================================================
 * gacha.js — 抽選エンジン（UIから独立した純ロジック）
 * 在庫つき重み抽選 + 10連のR以上1枚保証。テストしやすいよう副作用を分離。
 * ========================================================================= */

/** 在庫のあるprizeだけを対象に、weightで1枚抽選する。引いたら在庫を1減らす。 */
function drawOnce(prizes, opts = {}) {
  const minRank = opts.minRank || 0;
  const pool = prizes.filter(p => p.stock > 0 && RARITY[p.rarity].rank >= minRank);
  if (pool.length === 0) return null; // 在庫枯渇

  const total = pool.reduce((s, p) => s + p.weight, 0);
  let r = randFloat() * total;
  for (const p of pool) {
    r -= p.weight;
    if (r <= 0) {
      p.stock -= 1;
      return p;
    }
  }
  // 浮動小数の端数対策で最後の要素を返す
  const last = pool[pool.length - 1];
  last.stock -= 1;
  return last;
}

/** n連を引く。guaranteeRがtrueなら、結果にR以上が無ければ1枚をR以上に振り直す。 */
function drawMany(prizes, n, opts = {}) {
  const results = [];
  for (let i = 0; i < n; i++) {
    const got = drawOnce(prizes, opts);
    if (got) results.push(got);
  }
  if (opts.guaranteeR && results.length > 0) {
    const hasRplus = results.some(p => RARITY[p.rarity].rank >= RARITY.R.rank);
    if (!hasRplus) {
      // 一番ランクの低い1枚を在庫に戻し、R以上で引き直す
      const worstIdx = results.reduce((wi, p, idx, arr) =>
        RARITY[p.rarity].rank < RARITY[arr[wi].rarity].rank ? idx : wi, 0);
      results[worstIdx].stock += 1;
      const better = drawOnce(prizes, { minRank: RARITY.R.rank }) || drawOnce(prizes);
      if (better) results[worstIdx] = better;
    }
  }
  return results;
}

/** 乱数。テストで差し替えられるよう薄くラップ。 */
function randFloat() {
  return Math.random();
}
