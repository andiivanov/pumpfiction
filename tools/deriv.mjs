// Derivatives data beyond Binance OI: open interest by exchange, and from Gate's hourly contract stats —
// OI history, liquidations, top-trader and account long/short, taker flow. Every source is optional: a failure leaves a gap, never a zero.
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function jget(url, opt) { for (let i = 0; i < 3; i++) { try { const r = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' }, ...(opt || {}) }); if (r.status === 404 || r.status === 400) return null; if (r.ok) return await r.json(); } catch (e) { } await sleep(600 * (i + 1)); } return null; }
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; try { await fn(items[k], k); } catch (e) { } } })); }
const num = v => { const x = +v; return isFinite(x) ? x : null; };

// tokens: [{ k, p }] (symbol and current price). cg: optional function(path) for CoinGecko with the project's key.
export async function fetchDeriv(tokens, { cg, binance } = {}) {
  const out = Object.fromEntries(tokens.map(t => [t.k, { x: {}, src: {} }])), P = Object.fromEntries(tokens.map(t => [t.k, t.p])), ok = {};
  for (const t of tokens) if (binance && binance[t.k] > 0) out[t.k].x.Binance = Math.round(binance[t.k]);
  // --- bulk tickers ---
  const [bg, mxT, mxD] = await Promise.all([
    jget('https://api.bitget.com/api/v2/mix/market/tickers?productType=usdt-futures'),
    jget('https://contract.mexc.com/api/v1/contract/ticker'),
    jget('https://contract.mexc.com/api/v1/contract/detail'),
  ]);
  ok.bitget = !!(bg && bg.data); ok.mexc = !!(mxT && mxT.data && mxD && mxD.data);
  if (ok.bitget) { const m = new Map(bg.data.map(x => [x.symbol, x])); for (const t of tokens) { const x = m.get(t.k + 'USDT'); if (!x) continue; const px = num(x.markPrice) || num(x.lastPr) || t.p, h = num(x.holdingAmount); if (h > 0 && px > 0) out[t.k].x.Bitget = Math.round(h * px); if (num(x.fundingRate) != null) out[t.k].fBitget = +(num(x.fundingRate) * 100).toFixed(4); } }
  if (ok.mexc) { const cs = new Map(mxD.data.map(x => [x.symbol, num(x.contractSize)])), m = new Map(mxT.data.map(x => [x.symbol, x])); for (const t of tokens) { const x = m.get(t.k + '_USDT'), c = cs.get(t.k + '_USDT'); if (!x || !(c > 0)) continue; const px = num(x.fairPrice) || num(x.lastPrice) || t.p, h = num(x.holdVol); if (h > 0 && px > 0) out[t.k].x.MEXC = Math.round(h * c * px); } }
  if (cg) for (const [name, id] of [['Bybit', 'bybit'], ['OKX', 'okex_swap']]) { try { const r = await cg(`/derivatives/exchanges/${id}?include_tickers=unexpired`); const m = new Map(((r && r.tickers) || []).map(x => [String(x.symbol).toUpperCase().replace(/[-_]/g, '').replace(/SWAP$/, ''), x])); ok[name.toLowerCase()] = m.size > 0; for (const t of tokens) { const x = m.get(t.k + 'USDT'); if (x && +x.open_interest_usd > 0) out[t.k].x[name] = Math.round(+x.open_interest_usd); } } catch (e) { ok[name.toLowerCase()] = false; } }
  // --- per token: Gate hourly stats (48h), Bitget account ratio, Aster OI ---
  let gN = 0, aN = 0;
  await pool(tokens, 6, async t => {
    const o = out[t.k];
    const g = await jget(`https://api.gateio.ws/api/v4/futures/usdt/contract_stats?contract=${t.k}_USDT&interval=1h&limit=49`);
    if (Array.isArray(g) && g.length) { gN++; const L = g.filter(x => x && x.time).sort((a, b) => a.time - b.time), last = L[L.length - 1], at = h => { const ts = last.time - h * 3600; let b = null; for (const x of L) if (Math.abs(x.time - ts) <= 1800) b = x; return b; };
      const oiTok = x => num(x.open_interest), ch = h => { const a = at(h); return a && oiTok(a) > 0 && oiTok(last) > 0 ? +(100 * (oiTok(last) / oiTok(a) - 1)).toFixed(1) : null; };
      const d24 = L.filter(x => x.time > last.time - 24 * 3600), sum = f => Math.round(d24.reduce((s, x) => s + (num(x[f]) || 0), 0));
      if (num(last.open_interest_usd) > 0) o.x.Gate = Math.round(num(last.open_interest_usd));
      const tk = d24.reduce((s, x) => [s[0] + (num(x.long_taker_size) || 0), s[1] + (num(x.short_taker_size) || 0)], [0, 0]);
      o.gate = { ts: last.time, n: L.length, dOI1: ch(1), dOI4: ch(4), dOI24: ch(24), liqL: sum('long_liq_usd'), liqS: sum('short_liq_usd'), liqL1: Math.round(num(last.long_liq_usd) || 0), liqS1: Math.round(num(last.short_liq_usd) || 0),
        topLS: num(last.top_lsr_size) != null ? +num(last.top_lsr_size).toFixed(2) : null, topAcc: num(last.top_lsr_account) != null ? +num(last.top_lsr_account).toFixed(2) : null, accLS: num(last.lsr_account) != null ? +num(last.lsr_account).toFixed(2) : null,
        taker: tk[1] > 0 ? +(tk[0] / tk[1]).toFixed(2) : null, users: [num(last.long_users), num(last.short_users)], f: num(last.last_funding_rate) != null ? +(num(last.last_funding_rate) * 100).toFixed(4) : null,
        h: L.slice(-25).map(x => Math.round(num(x.open_interest_usd) || 0)) }; }
    const b = await jget(`https://api.bitget.com/api/v2/mix/market/account-long-short?symbol=${t.k}USDT&period=1h`);
    if (b && Array.isArray(b.data) && b.data.length) { const x = b.data[b.data.length - 1]; if (num(x.longShortAccountRatio) != null) o.bitgetLS = +num(x.longShortAccountRatio).toFixed(2); }
    const a = await jget(`https://fapi.asterdex.com/fapi/v1/openInterest?symbol=${t.k}USDT`);
    if (a && num(a.openInterest) > 0 && t.p > 0) { aN++; o.x.Aster = Math.round(num(a.openInterest) * t.p); }
  });
  ok.gate = gN > 0; ok.aster = aN > 0;
  for (const t of tokens) { const o = out[t.k]; o.tot = Object.values(o.x).reduce((s, v) => s + v, 0) || null; o.nx = Object.keys(o.x).length; }
  return { by: out, ok, gN, aN };
}
