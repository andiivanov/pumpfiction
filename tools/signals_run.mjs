import { callLevels, callOutcome } from './signals.mjs';
import { fetchDeriv } from './deriv.mjs';
import { sync as tgSync, wants as tgWants, card as tgCard, digest as tgDigest, newToken as tgNew } from './tgbot.mjs';
// Pump Fiction signals runner: market snapshot -> history -> scores -> events -> forward test -> telegram -> files.
import fs from 'node:fs/promises';
import { validateConfig, clusterVersion, at, scores, detectEvents, ret, excursions, firstAfter, stats, capGroup } from './signals.mjs';

const H = 3600, sleep = ms => new Promise(r => setTimeout(r, ms));
const EMPTY = () => ({ hist: { v: 1, t: [], src: [], k: {} }, events: { v: 1, list: [], state: {}, seenTx: [] }, meta: { ids: {} } });
export const FIELDS = ['B', 'p', 'mc', 'S', 'oi', 'F', 'Fi', 'R', 'fi', 'fo', 'acc', 'dist', 'oip', 'sq'];

export async function loadSig(read) {
  const S = EMPTY();
  try { S.hist = await read('sig/hist.json'); } catch (e) { }
  try { S.events = await read('sig/events.json'); } catch (e) { }
  try { S.meta = await read('sig/meta.json'); } catch (e) { }
  try { S.scores = await read('sig/scores.json'); S.quality = await read('sig/quality.json'); } catch (e) { }
  S.hist.k ??= {}; S.hist.src ??= []; S.events.state ??= {}; S.events.seenTx ??= []; S.meta.ids ??= {};
  return S;
}
// One-off data corrections kept in tools/fixes.json. Every fix is idempotent and is re-applied on each run,
// so it does not matter whether the state came from the repo or from the live site.
//   t / B   : cluster balance at journal timestamps, recomputed from Transfer logs of the current cluster
//   insert  : extra balance points (tokens not listed keep the previous value)
//   fields  : values for other history series (e.g. oi) at given timestamps, only where the value is missing
//   flow    : daily [in, out, internal, custody-in] flows per token and day number (0 = no flows that day)
//   events  : corrected fields of already published events (the original values go to .was)
export function applyFixes(S, fixes) {
  let n = 0;
  for (const fx of fixes || []) {
    const Hh = S.sig && S.sig.hist, J = S.journal, T = S.core.tokens;
    for (const [k, vals] of Object.entries(fx.B || {})) fx.t.forEach((ts, j) => {
      if (vals[j] == null) return;
      if (Hh && Hh.k[k]) { const i = Hh.t.indexOf(ts); if (i >= 0 && Hh.src[i] === 'j' && Hh.k[k].B[i] !== vals[j]) { Hh.k[k].B[i] = vals[j]; n++; } }
      if (J && J.k && J.k[k]) { const i = J.t.indexOf(ts); if (i >= 0 && J.k[k].b[i] != null && J.k[k].b[i] !== vals[j]) { J.k[k].b[i] = vals[j]; n++; } }
    });
    if (fx.insert && Hh) for (let j = 0; j < fx.insert.t.length; j++) {            // extra balance points between existing ones
      const ts = fx.insert.t[j]; if (Hh.t.includes(ts)) continue;
      const i = Hh.t.findIndex(x => x > ts); if (i <= 0) continue;
      Hh.t.splice(i, 0, ts); Hh.src.splice(i, 0, 'j'); n++;
      for (const [k, a] of Object.entries(Hh.k)) for (const f of Object.keys(a)) {
        if (!Array.isArray(a[f])) continue;
        a[f].splice(i, 0, f === 'B' ? (fx.insert.B[k] ? fx.insert.B[k][j] : a.B[i - 1]) : null);
      }
    }
    for (const [f, d] of Object.entries(fx.fields || {})) if (Hh) d.t.forEach((ts, j) => {   // fill gaps in other series
      const i = Hh.t.indexOf(ts); if (i < 0) return;
      for (const [k, vals] of Object.entries(d.v)) { const a = Hh.k[k]; if (a && Array.isArray(a[f]) && vals[j] != null && (a[f][i] == null || (d.force && a[f][i] !== vals[j]))) { a[f][i] = vals[j]; n++; } }
    });
    for (const [k, days] of Object.entries(fx.flow || {})) for (const [d, v] of Object.entries(days)) {
      const F = T[k] && T[k].flow; if (!F || !Array.isArray(F.r)) continue; const i = +d - F.d0; if (i < 0 || i >= F.r.length) continue;
      const cur = F.r[i] || 0, same = Array.isArray(cur) && Array.isArray(v) ? cur.length === v.length && cur.every((x, q) => Math.abs(x - v[q]) <= Math.max(0.01, 1e-6 * Math.abs(v[q]))) : JSON.stringify(cur) === JSON.stringify(v || 0); // the stored file rounds amounts
      if (!same) { F.r[i] = v ? v.slice() : 0; n++; }
    }
    for (const [k, d] of Object.entries(fx.flowPrepend || {})) {            // days before the platform started tracking the token
      const F = T[k] && T[k].flow; if (!F || !Array.isArray(F.r) || !(F.d0 > d.d0)) continue;
      F.r = d.r.slice(0, F.d0 - d.d0).concat(F.r); F.d0 = d.d0; n++;
    }
    for (const [id, c] of Object.entries(fx.events || {})) {
      const e = S.sig && S.sig.events.list.find(x => x.id === id); if (!e || e.fix === fx.id) continue;
      e.was = { score: e.score, prio: e.prio, reason: e.reason }; Object.assign(e, c, { fix: fx.id }); n++;
    }
  }
  return n;
}
export async function writeSig(sig, w) {
  if (!sig || !sig.scores) return;
  await w('sig/hist.json', sig.hist); await w('sig/events.json', sig.events); await w('sig/meta.json', sig.meta);
  await w('sig/scores.json', sig.scores); await w('sig/quality.json', sig.quality);
}

export async function run(S, { net, mock, log, force, added }) {
  const cfg = validateConfig(JSON.parse(await fs.readFile(new URL('./config.json', import.meta.url), 'utf8')));
  const sig = S.sig ??= EMPTY(); const { core } = S, T = core.tokens, TK = Object.keys(T);
  const CL = [...Object.keys(core.groupAddr), ...Object.keys(core.extra || {})], cv = clusterVersion(CL);
  const now = Math.floor(Date.now() / 1000), runS = cfg.run_interval_h * H;
  const q = { sources: {}, assets: {}, notes: [] }; const src = (k, ok, why) => q.sources[k] = ok ? 'ok' : ('нет: ' + why);
  const J = async (url, tries = 3) => { let e; for (let i = 0; i < tries; i++) { try { const r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'pumpfiction-updater' } }); if (r.status === 429) { const ra = +r.headers.get('retry-after') || [10, 30, 90][i]; await sleep(ra * 1000); continue; } if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } catch (x) { e = x; await sleep([10, 30, 90][i] * 1000 * (mock ? 0 : 1)); } } throw e || new Error('failed'); };
  const cg = mock ? net.cg : (p => J('https://api.coingecko.com/api/v3' + p));

  // ---- group balance on Ethereum for tokens whose main contract lives there (token.eth) ----
  if (!mock) for (const k of TK) { const t = T[k]; if (!t.eth || !t.eth.ca) continue;
    try {
      const GA = { ...core.groupAddr, ...(core.extra || {}) }, by = {}; let sum = 0, ok = 0;
      const ecall = async data => { for (const u of ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://eth.llamarpc.com']) { try { const r = await (await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: t.eth.ca, data }, 'latest'] }), signal: AbortSignal.timeout(15000) })).json(); if (r.result && r.result !== '0x') return r.result; } catch (e) { } } return null; };
      for (const [a, n] of Object.entries(GA)) { const v = await ecall('0x70a08231' + a.slice(2).toLowerCase().padStart(64, '0')); if (v == null) continue; ok++; const x = Number(BigInt(v)) / 1e18; if (x > 0) { by[n] = Math.round(x); sum += x; } await sleep(120); }
      if (ok === Object.keys(GA).length) { t.eth.group = Math.round(sum); t.eth.by = by; t.eth.ts = now; } else log && log('eth balance', k, 'неполный ответ, оставлено прежнее');
    } catch (e) { log && log('eth balance', k, e.message); } }
  // ---- market snapshot ----
  const mk = {}; let tick = null;
  try { tick = await cg('/derivatives/exchanges/binance_futures?include_tickers=unexpired'); src('coingecko_binance_futures', true); } catch (e) { src('coingecko_binance_futures', false, e.message); }
  const bySym = new Map(((tick && tick.tickers) || []).filter(x => x.contract_type === 'perpetual').map(x => [x.symbol, x]));
  for (const r of (S.radar && S.radar.rows) || []) if (r.deep && r.id) sig.meta.ids[r.s] ??= r.id;
  for (const k of TK) { const x = bySym.get(k + 'USDT'); if (x && x.coin_id) sig.meta.ids[k] ??= x.coin_id; }
  for (const k of TK) if (T[k].cgid) sig.meta.ids[k] ??= T[k].cgid; // tokens without a Binance perp keep the id they were added with
  const ids = TK.map(k => sig.meta.ids[k]).filter(Boolean);
  try {
    const rows = await cg('/coins/markets?vs_currency=usd&per_page=250&price_change_percentage=24h,7d&ids=' + encodeURIComponent(ids.join(',')));
    const byId = new Map(rows.map(x => [x.id, x]));
    for (const k of TK) { const x = byId.get(sig.meta.ids[k]); if (x && x.current_price > 0) mk[k] = { p: x.current_price, p24: x.price_change_percentage_24h_in_currency ?? x.price_change_percentage_24h, p7: x.price_change_percentage_7d_in_currency, S: x.circulating_supply > 0 ? x.circulating_supply : null, pt: Math.floor(Date.parse(x.last_updated) / 1000) || null }; }
    src('coingecko_markets', true);
  } catch (e) { src('coingecko_markets', false, e.message); }
  for (const k of TK) { const x = bySym.get(k + 'USDT'); const m = mk[k] ??= {}; if (x) { m.oi = +x.open_interest_usd || null; m.ot = +x.last_traded || null; if (x.funding_rate != null && isFinite(+x.funding_rate)) m.Fcg = +x.funding_rate; } }
  // OKX positioning: funding with its interval and top-trader long/short ratio (Binance futures is closed for US runners)
  let okxOk = 0;
  try {
    const ins = mock ? { data: TK.map(k => ({ instId: k + '-USDT-SWAP' })) } : await J('https://www.okx.com/api/v5/public/instruments?instType=SWAP');
    const have = new Set(ins.data.map(x => x.instId));
    for (const k of TK) {
      const id = k + '-USDT-SWAP'; if (!have.has(id)) continue; const m = mk[k];
      try {
        const f = mock ? { data: [{ fundingRate: '0.0001', fundingTime: String((now + 3600) * 1000), nextFundingTime: String((now + 3600 + 28800) * 1000) }] } : await J('https://www.okx.com/api/v5/public/funding-rate?instId=' + id, 1);
        const d = f.data && f.data[0]; if (d) { m.F = 100 * +d.fundingRate; const iv = (+d.nextFundingTime - +d.fundingTime) / 3.6e6; m.Fi = iv > 0 && iv <= 24 ? iv : null; }
        const r = mock ? { data: [[String(now * 1000), '1.2']] } : await J('https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio-contract-top-trader?instId=' + id + '&period=1H&limit=1', 1);
        if (r.data && r.data[0]) { m.R = +r.data[0][1]; m.Rt = Math.floor(+r.data[0][0] / 1000); }
        okxOk++;
      } catch (e) { }
      if (!mock) await sleep(250);
    }
    src('okx', okxOk > 0, 'нет инструментов');
  } catch (e) { src('okx', false, e.message); }
  // tokens without OKX: Binance funding as CoinGecko reports it; the interval is not published there, 8h is assumed
  try { for (const k of TK) { const m = mk[k]; if (m && m.F == null && m.Fcg != null) { m.F = m.Fcg; m.Fi = 8; m.Fsrc = 'cg'; } }
  } catch (e) { }

  // ---- history point ----
  const Hh = sig.hist;
  if (!Hh.t.length && S.journal && S.journal.t && S.journal.t.length) {      // seed from the on-chain journal (derived automatically from transfers)
    for (let i = 0; i < S.journal.t.length; i++) { Hh.t.push(S.journal.t[i]); Hh.src.push('j'); }
    for (const k of TK) { const e = S.journal.k[k]; const a = Hh.k[k] = Object.fromEntries(FIELDS.map(f => [f, Array(Hh.t.length).fill(null)])); if (e) { a.B = e.b.slice(); a.p = e.p.slice(); } }
    q.notes.push('история балансов до запуска v1.0 взята из ончейн-журнала (дневные точки)');
  }
  const last = Hh.t.length ? Hh.t[Hh.t.length - 1] : 0;
  // ---- telegram bot: subscribers, watchlists, command replies (runs every update, even when scores are skipped) ----
  const tgTok = process.env.TELEGRAM_BOT_TOKEN; let BOT = null;
  if (tgTok && !mock && cfg.telegram.enabled) { try { BOT = await tgSync({ meta: sig.meta, tok: tgTok, tokens: TK, now, log }); } catch (e) { log && log('telegram:', e.message); } }
  // daily digest at the first run after digest_utc (default 07 UTC = 09:00 Kyiv), so subscribers hear from the bot even on quiet days
  if (BOT && sig.scores && sig.scores.assets) {
    const dayKey = new Date(now * 1000).toISOString().slice(0, 10), hr = new Date(now * 1000).getUTCHours();
    if (sig.meta.digest !== dayKey && (hr >= (cfg.telegram.digest_utc ?? 7) || process.env.DIGEST_NOW)) {
      let n = 0; for (const [chat, u] of Object.entries(BOT.st.subs)) if (!u.off) { try { if (await BOT.send(chat, tgDigest(u, sig.scores.assets, sig.events.list || [], now, cfg.telegram.threshold))) n++; } catch (e) { } }
      sig.meta.digest = dayKey; log && log('telegram: сводка отправлена', n);
    }
  }
  if (now - last < runS * 0.5 && !force) return { skipped: 'точка уже есть ' + Math.round((now - last) / 60) + ' мин назад' };
  Hh.t.push(now); Hh.src.push('r');
  // ---- derivatives beyond Binance: OI by exchange, Gate hourly stats (OI history, liquidations, long/short, takers) ----
  let DRV = {};
  if (!mock) { try { const r = await fetchDeriv(TK.filter(k => mk[k] && mk[k].p > 0).map(k => ({ k, p: mk[k].p })), { cg: net.cg, binance: Object.fromEntries(TK.map(k => [k, mk[k] && mk[k].oi])) }); DRV = r.by; src('derivatives', r.gN > 0, 'нет ответа Gate'); for (const k of TK) if (DRV[k]) T[k].drv = { ...DRV[k], ts: now }; log && log('derivatives:', JSON.stringify(r.ok), 'gate', r.gN); } catch (e) { src('derivatives', false, e.message); } }
  const onchainAge = now - core.snap.ts, onchainStale = onchainAge > cfg.stale.onchain_runs * runS;
  const M = {};
  for (const k of TK) {
    const a = Hh.k[k] ??= Object.fromEntries(FIELDS.map(f => [f, Array(Hh.t.length - 1).fill(null)]));
    for (const f of FIELDS) { a[f] ??= Array(Hh.t.length - 1).fill(null); while (a[f].length < Hh.t.length - 1) a[f].push(null); }
    const m = mk[k] || {}, t = T[k]; const Sx = m.S || t.circ || null; const B = t.supply && t.supply.group != null ? t.supply.group + ((t.eth && t.eth.group) || 0) : null;
    const rf = (S.runFlows || {})[k] || { in: 0, out: 0 };
    const row = { B, p: m.p ?? null, mc: m.p && Sx ? m.p * Sx : null, S: Sx, oi: m.oi ?? null, F: m.F ?? null, Fi: m.Fi ?? null, R: m.R ?? null, fi: S.runFlows ? rf.in : null, fo: S.runFlows ? rf.out : null };
    const n = Hh.t.length - 1, Tt = Hh.t.slice(0, n);
    // a gap in hourly history (e.g. an outage) must not wipe every 24h score: fall back to the nearest point within ±6h
    const at24 = (arr, target) => at(Tt, arr, target, cfg.windows.tol24_h * H) ?? at(Tt, arr, target, 6 * H);
    const b24 = at24(a.B, now - cfg.windows.b24_h * H), b7 = at(Tt, a.B, now - cfg.windows.b7d_h * H, cfg.windows.tol7d_h * H), o24 = at24(a.oi, now - 24 * H), p24 = at24(a.p, now - 24 * H);
    // external flows over the last 24h, only when run points cover the window
    let fi = 0, fo = 0, first = null;
    for (let i = 0; i < n; i++) if (Tt[i] > now - 24 * H && Hh.src[i] === 'r' && a.fi[i] != null) { fi += a.fi[i]; fo += a.fo[i]; first ??= Tt[i]; }
    const cover = first != null && first <= now - cfg.windows.flow_cover_h * H;
    fi += row.fi || 0; fo += row.fo || 0;
    const mm = { B, S: Sx, dB24: b24 && b24.v > 0 && B != null ? 100 * (B / b24.v - 1) : null, dB7d: b7 && b7.v > 0 && B != null ? 100 * (B / b7.v - 1) : null, newPos: !!(b24 && b24.v === 0 && B > 0),
      oi: row.oi, mc: row.mc, // OI change in tokens (contracts), not dollars: price moves alone do not count as new positions (v1.2)
      dOI24: o24 && o24.v > 0 && row.oi != null && row.p > 0 && p24 && p24.v > 0 ? 100 * ((row.oi / row.p) / (o24.v / p24.v) - 1) : null, dOI24usd: o24 && o24.v > 0 && row.oi != null ? 100 * (row.oi / o24.v - 1) : null, F: row.F, Fint: row.Fi, R: row.R, dP24: m.p24 ?? null, dP7: m.p7 ?? null,
      extNet24: cover && row.p ? (fi - fo) * row.p : null, extOut24: cover && row.p && fo > 0 ? '$' + Math.round(fo * row.p).toLocaleString('ru-RU') : null,
      routeIn: row.p && rf.rin > 0 ? '$' + Math.round(rf.rin * row.p).toLocaleString('ru-RU') : null, routeOut: row.p && rf.rout > 0 ? '$' + Math.round(rf.rout * row.p).toLocaleString('ru-RU') : null };
    // no Binance OI a day ago (token just added): the 24h OI change in contracts on Gate stands in, and is labelled as such
    const dv = DRV[k]; if (mm.dOI24 == null && row.oi != null && dv && dv.gate && dv.gate.dOI24 != null) { mm.dOI24 = dv.gate.dOI24; mm.dOIsrc = 'Gate'; }
    const sc = scores(mm, cfg); if (mm.dOIsrc) sc.f.dOIsrc = mm.dOIsrc;
    Object.assign(row, { acc: sc.acc, dist: sc.dist, oip: sc.oip, sq: sc.sq });
    for (const f of FIELDS) a[f].push(row[f] ?? null);
    const mAge = m.pt ? now - m.pt : null;
    M[k] = { drv: dv ? { tot: dv.tot, nx: dv.nx, liqL: dv.gate && dv.gate.liqL, liqS: dv.gate && dv.gate.liqS, topLS: dv.gate && dv.gate.topLS, d4: dv.gate && dv.gate.dOI4 } : null, mm, sc, row, mAge, stale: onchainStale ? 'ончейн-данные старше двух интервалов сбора' : (mAge == null ? 'нет времени котировки' : mAge > cfg.stale.market_min * 60 ? 'котировка старше ' + cfg.stale.market_min + ' мин' : null) };
    q.assets[k] = { price: row.p != null ? 'CoinGecko' : 'нет', priceAge: mAge, supply: m.S ? 'CoinGecko' : (t.circ ? 'снимок' : 'нет'), oi: row.oi != null ? 'Binance (CoinGecko)' : 'нет перпа Binance', funding: row.F != null ? (m.Fsrc === 'cg' ? 'Binance (CoinGecko), интервал принят 8ч' : row.Fi ? 'OKX' : 'OKX, нет интервала') : 'нет', topLS: row.R != null ? 'OKX' : 'нет на OKX', b24: b24 ? 'есть' : 'нет точки', b7d: b7 ? 'есть' : 'нет точки', oi24: o24 ? 'есть' : 'нет точки', flows24: cover ? 'есть' : 'копится' };
  }
  // prune
  const cut = now - cfg.keep_days * 86400; let drop = 0; while (drop < Hh.t.length && Hh.t[drop] < cut) drop++;
  if (drop) { Hh.t.splice(0, drop); Hh.src.splice(0, drop); for (const a of Object.values(Hh.k)) for (const f of FIELDS) a[f].splice(0, drop); }

  // ---- events ----
  const E = sig.events, made = [];
  { // older runs stored every large transfer separately: fold them into one event per token, run and direction
    const keep = [], idx = new Map();
    for (const e of E.list) {
      if (e.type !== 'large_transfer' || e.n) { keep.push(e); continue; }
      const dir = /^в кластер/.test(e.reason) ? 'in' : 'out', key = e.a + '|' + e.ts + '|' + dir, f = idx.get(key);
      const usd = +((e.reason.match(/\$([\d\s ]+)/) || [])[1] || '0').replace(/\D/g, '');
      if (!f) { e.n = 1; e.usd = usd; idx.set(key, e); keep.push(e); }
      else { f.n++; f.usd += usd; f.reason = `${dir === 'in' ? 'в кластер пришло' : 'из кластера ушло'} $${f.usd.toLocaleString('ru-RU')} за ${f.n} перевод${f.n % 10 >= 2 && f.n % 10 <= 4 && (f.n % 100 < 10 || f.n % 100 >= 20) ? 'а' : 'ов'}; перевод не доказывает сделку`; }
    }
    E.list = keep;
  }
  const groups = {}; for (const k of TK) { const g = capGroup(M[k].row.mc); if (g) (groups[g] ??= []).push(k); }
  // one-off recovery: 09–11.12 every long/short signal crashed the run after its trigger state was already saved
  // (ReferenceError in the call-level code), so those signals were never published. Rebuild them from the hourly history.
  if (!sig.meta.rec13) { sig.meta.rec13 = now; const T0 = 1796792000, KIND = { acc: ['balance_growth', 'long'], dist: ['distribution_warning', 'short'], oip: ['oi_expansion', 'neutral'], sq_long: ['squeeze_setup', 'short'], sq_short: ['squeeze_setup', 'long'] }; const recd = [];
    for (const [key, st] of Object.entries(E.state)) { const [k, kind] = key.split('|'); const K = KIND[kind]; if (!K || !T[k] || !(st.last >= T0) || st.last >= now) continue;
      if (E.list.some(e => e.a === k && e.type !== 'large_transfer' && Math.abs(e.ts - st.last) <= 2 * H && (e.type === K[0] || (kind === 'acc' && e.type === 'silent_accumulation')))) continue;
      const a = Hh.k[k]; if (!a) continue; const x = at(Hh.t, a.p, st.last, 2 * H); if (!x) continue; const i = Hh.t.indexOf(x.t ?? Hh.t.reduce((b, t) => Math.abs(t - st.last) < Math.abs(b - st.last) ? t : b, 0));
      const f = kind.startsWith('sq') ? 'sq' : kind, score = a[f] && i >= 0 ? a[f][i] : null; let dir = K[1];
      if (kind === 'oip' && i >= 0 && a.F && a.F[i] != null) { const F8 = a.F[i] * 8 / ((a.Fi && a.Fi[i]) || 8); if (Math.abs(F8) >= (cfg.sq.f_min ?? 0.02)) dir = F8 < 0 ? 'long' : 'short'; }
      const b0 = at(Hh.t, a.B, st.last - 24 * H, 3 * H), b1 = at(Hh.t, a.B, st.last, 2 * H), dB = b0 && b1 && b0.v > 0 ? 100 * (b1.v / b0.v - 1) : null;
      const e = { id: `${k}-${K[0]}-${st.last}`, a: k, type: K[0], dir, ...(kind.startsWith('sq') ? { side: kind.slice(3) } : {}), score, prio: score >= cfg.thr.high ? 'high' : 'watch', rec: 1,
        reason: (dB != null && (kind === 'acc' || kind === 'dist') ? `баланс кластера ${dB >= 0 ? '+' : '−'}${Math.abs(dB).toFixed(1).replace('.', ',')}% за 24ч; ` : '') + 'сигнал восстановлен по истории: 09–11.12 он сработал, но не был опубликован из-за ошибки расчета',
        sv: cfg.score_version, cv, ts: st.last, grp: capGroup(M[k].row.mc), peers: [], m: { p: x.v }, entry: { ts: st.last, p: x.v, res: '1h' }, out: {} };
      if (dir === 'long' || dir === 'short') e.call = safeCall(() => callLevels(dir, x.v, Hh.t, a.p || [], st.last));
      E.list.push(e); recd.push(`${k} ${K[0]} ${dir} ${new Date(st.last * 1000).toISOString().slice(5, 16)} @${x.v}`); }
    log && log('recovered signals:', recd.length, recd.join('; ')); }
  // call policy (21.12): fewer calls — no squeeze calls, distribution only from 90, one open call per token
  const CP = cfg.calls || {};
  const callWhy = (k, ev) => {
    if (CP.types && !CP.types.includes(ev.type)) return 'тип без кола';
    const min = (CP.min_score || {})[ev.type]; if (min != null && ev.score != null && ev.score < min) return `score ниже ${min}`;
    if (CP.one_per_token !== false) {
      if (made.some(x => x.a === k && x.call)) return 'по токену уже есть кол';
      const P = (Hh.k[k] || {}).p || [];
      for (const e of E.list) {
        if (e.a !== k || !e.call || !e.call.sl || e.call.res || now - e.ts > 168 * 3600) continue;
        const path = []; for (let i = 0; i < Hh.t.length; i++) if (Hh.t[i] > e.ts && P[i] != null) path.push(P[i]);
        if (!callOutcome(e.dir, e.call, path)) return 'по токену открыт кол от ' + new Date(e.ts * 1000).toISOString().slice(5, 10).split('-').reverse().join('.');
      }
    }
    return null;
  };
  for (const k of TK) {
    const { mm, sc, stale } = M[k]; if (stale) continue;
    for (const ev of detectEvents(k, sc, mm, E.state, now, cfg)) {
      const o = { a: k, ...ev, m: tgSnap(M[k]) };
      if (ev.dir === 'long' || ev.dir === 'short') { const why = callWhy(k, ev); if (why) o.nocall = why; else o.call = safeCall(() => callLevels(ev.dir, M[k].row.p, Hh.t, (Hh.k[k] || {}).p || [], now)); }
      made.push(o);
    }
  }
  // large transfers: one event per token and direction per run (several transfers of one operation are not separate signals)
  const seen = new Set(E.seenTx), agg = new Map();
  for (const x of S.runXfers || []) {
    const key = '56:' + x.tx + ':' + x.li; if (seen.has(key) || !M[x.k] || M[x.k].stale) continue;
    seen.add(key); E.seenTx.push(key);
    const g = agg.get(x.k + '|' + x.dir) || { k: x.k, dir: x.dir, v: 0, n: 0, cps: new Map(), tx: x.tx, li: x.li };
    g.v += x.v; g.n++; g.cps.set(x.cp, (g.cps.get(x.cp) || 0) + x.v); agg.set(x.k + '|' + x.dir, g);
  }
  for (const g of agg.values()) {
    const p = M[g.k].row.p, B = M[g.k].row.B, usd = p ? g.v * p : null, pct = B > 0 ? 100 * g.v / B : null;
    if (!((usd != null && usd >= cfg.events.large_usd) || (pct != null && pct >= cfg.events.large_pct))) continue;
    const top = [...g.cps.entries()].sort((a, b) => b[1] - a[1]), cp = top[0][0], w = S.W.wallets[cp], lab = w && w.l ? w.l : cp.slice(0, 8) + '…' + cp.slice(-4);
    const who = top.length > 1 ? `${top.length} адресов, больше всего ${g.dir === 'in' ? 'с' : 'на'} ${lab}` : `${g.dir === 'in' ? 'с' : 'на'} ${lab}`;
    made.push({ a: g.k, type: 'large_transfer', dir: 'neutral', score: null, tx: g.tx, li: g.li, n: g.n, reason: `${g.dir === 'in' ? 'в кластер пришло' : 'из кластера ушло'} ${usd != null ? '$' + Math.round(usd).toLocaleString('ru-RU') : ''}${pct != null ? ' (' + pct.toFixed(1).replace('.', ',') + '% баланса)' : ''}${g.n > 1 ? ' за ' + g.n + ' перевод' + (g.n % 10 === 1 && g.n % 100 !== 11 ? '' : g.n % 10 >= 2 && g.n % 10 <= 4 && (g.n % 100 < 10 || g.n % 100 >= 20) ? 'а' : 'ов') : ''} ${who}; перевод не доказывает сделку` });
  }
  if (E.seenTx.length > 5000) E.seenTx.splice(0, E.seenTx.length - 5000);
  for (const e of made) {
    const g = capGroup(M[e.a].row.mc);
    E.list.push({ id: `${e.a}-${e.type}-${now}${e.tx ? '-' + e.li : ''}`, ...e, sv: cfg.score_version, cv, ts: now, grp: g, peers: g ? groups[g].filter(x => x !== e.a) : [], m: { ...M[e.a].sc.f, acc: M[e.a].sc.acc, dist: M[e.a].sc.dist, oip: M[e.a].sc.oip, sq: M[e.a].sc.sq, p: M[e.a].row.p, mc: M[e.a].row.mc, oi: M[e.a].row.oi, dP24: M[e.a].mm.dP24 }, entry: null, out: {} });
  }

  // ---- forward test: entry = first quote after publication, exit = first quote after horizon, both within tolerance ----
  const tol = cfg.fwd.tol_min * 60, cache = new Map(); let calls = 0;
  const chart = async (id, days) => { const key = id + '|' + days; if (cache.has(key)) return cache.get(key); if (calls >= 60) return null; calls++; let r = null; try { const j = await cg(`/coins/${id}/market_chart?vs_currency=usd&days=${days}`); r = j.prices.map(([t, p]) => [Math.floor(t / 1000), p]); } catch (e) { } cache.set(key, r); if (!mock) await sleep(2500); return r; };
  const peerMove = (peers, t0, t1) => { const v = []; for (const k of peers) { const a = Hh.k[k]; if (!a) continue; const x0 = at(Hh.t, a.p, t0, H), x1 = at(Hh.t, a.p, t1, H); if (x0 && x1 && x0.v > 0) v.push(100 * (x1.v / x0.v - 1)); } v.sort((x, y) => x - y); return v.length ? (v.length % 2 ? v[v.length >> 1] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null; };
  for (const e of E.list) {
    if (e.type === 'large_transfer') continue;   // informational, not a trade signal
    const id = sig.meta.ids[e.a]; if (!id) { if (!e.entry) e.entry = { na: 'нет id CoinGecko' }; continue; }
    if (!e.entry && now - e.ts >= 5 * 60) {
      if (now - e.ts > 20 * H) e.entry = { na: 'котировки после сигнала не получены' };
      else { const c5 = await chart(id, 1); if (c5) { const x = firstAfter(c5, e.ts, tol); e.entry = x ? { ts: x.ts, p: x.p, res: '5m' } : (c5.length && c5[c5.length - 1][0] > e.ts + tol ? { na: 'нет котировки в пределах ' + cfg.fwd.tol_min + ' мин' } : null); } }
    }
    if (!e.entry || e.entry.na) continue;
    for (const h of cfg.fwd.h) {
      if (e.out[h] && e.out[h].na === 'горизонт пропущен' && !e.out[h].retried) delete e.out[h]; // one retry with hourly quotes
      if (e.out[h]) continue; const due = e.ts + h * H; if (now < due) continue;
      if (now - due > 20 * H) {
        // horizon passed while 5-minute quotes are gone (e.g. a horizon added later): use hourly quotes, 1h tolerance
        const hp = await chart(id, 30); const xh = hp && firstAfter(hp, due, H);
        if (!hp) continue; if (!xh) { e.out[h] = { na: 'горизонт пропущен', retried: 1 }; continue; }
        const pp = hp.filter(([t]) => t >= e.entry.ts && t <= xh.ts).map(([, p]) => p).concat([xh.p]); const ex = excursions(e.dir, e.entry.p, pp);
        const bA = await chart('bitcoin', 30), bs = bA && at(bA.map(z => z[0]), bA.map(z => z[1]), e.entry.ts, H), be = bA && firstAfter(bA, due, H);
        e.out[h] = { ts: xh.ts, p: xh.p, r: e.dir === 'neutral' ? 100 * (xh.p / e.entry.p - 1) : ret(e.dir, e.entry.p, xh.p), mfe: ex.mfe, mae: ex.mae, res: '1h', btc: bs && be ? 100 * (be.p / bs.v - 1) : null, grp: peerMove(e.peers || [], e.entry.ts, xh.ts) };
        continue;
      }
      const c5 = await chart(id, 1); if (!c5) continue;
      const x = firstAfter(c5, due, tol);
      if (!x) { if (c5.length && c5[c5.length - 1][0] > due + tol) e.out[h] = { na: 'нет котировки в пределах ' + cfg.fwd.tol_min + ' мин' }; continue; }
      const days = Math.min(90, Math.ceil((now - e.entry.ts) / 86400) + 1);
      const path = await chart(id, days); const pp = (path || []).filter(([t]) => t >= e.entry.ts && t <= x.ts).map(([, p]) => p).concat([x.p]);
      const ex = excursions(e.dir, e.entry.p, pp);
      const b5 = await chart('bitcoin', 1); const b0 = b5 && (path ? null : null);
      const bA = await chart('bitcoin', days), bs = bA && at(bA.map(z => z[0]), bA.map(z => z[1]), e.entry.ts, H), be = b5 && firstAfter(b5, due, tol);
      if (e.call && e.call.sl && !e.call.res) { const hit = callOutcome(e.dir, e.call, pp); if (hit) e.call.res = hit; else if (h === Math.max(...cfg.fwd.h)) e.call.res = 'open'; }
      e.out[h] = { ts: x.ts, p: x.p, r: e.dir === 'neutral' ? 100 * (x.p / e.entry.p - 1) : ret(e.dir, e.entry.p, x.p), mfe: ex.mfe, mae: ex.mae, res: days > 1 ? '5m / путь 1h' : '5m', btc: bs && be ? 100 * (be.p / bs.v - 1) : null, grp: peerMove(e.peers || [], e.entry.ts, x.ts) };
    }
  }
  const st = stats(E.list.filter(e => e.type !== 'large_transfer'), cfg);
  // market snapshot back into the token data, so the page starts from the same numbers the scores used
  // daily price series for the card chart: extend to today from the hourly history, so the page draws it at once
  for (const k of TK) { const t = core.tokens[k], r = M[k].row; if (!t || !(r.p > 0)) continue;
    if (!t.series || !t.series.px || !t.series.px.length) { const hp0 = (Hh.k[k] || {}).p || [], i0 = hp0.findIndex(v => v != null); if (i0 < 0) continue; t.series = { d0: new Date(Hh.t[i0] * 1000).toISOString().slice(0, 10), px: [+hp0[i0].toPrecision(6)], ev: [] }; }
    const S = t.series; if (!S.d0) continue;
    const d0 = Math.round(Date.parse(S.d0 + 'T00:00:00Z') / 86400e3), today = Math.floor(now / 86400), hp = (Hh.k[k] || {}).p || [];
    if (today - d0 > 400) continue;
    if (S.px.length > today - d0 + 1) S.px = S.px.slice(-(today - d0 + 1)); // intraday points of a just-listed token collapse to days
    for (let d = d0 + S.px.length; d <= today; d++) { const x = at(Hh.t, hp, (d + 1) * 86400, 12 * H); S.px.push(+(x ? x.v : r.p).toPrecision(6)); }
    S.px[today - d0] = +r.p.toPrecision(6);
    if (S.ev) S.ev = S.ev.filter(e => e[0] < S.px.length);
  }
  for (const k of TK) { const r = M[k].row, t = core.tokens[k]; if (!t || !(r.p > 0)) continue; t.price = r.p; if (r.mc > 0) t.mcap = r.mc; if (r.oi != null) t.oi = { ...(t.oi || {}), Binance: Math.round(r.oi) }; if (M[k].mm.dP24 != null) t.chg = { ...(t.chg || {}), d1: M[k].mm.dP24, d7: M[k].mm.dP7 ?? (t.chg || {}).d7 }; }

  // ---- telegram (off by default; token and chat id only from environment) ----
  let tg = 'выключен';
  // a token added to the platform is announced to every subscriber once
  if (cfg.telegram.enabled && BOT && added && added.length) { sig.meta.announced ??= []; let n = 0;
    for (const k of added) { if (sig.meta.announced.includes(k) || !M[k]) continue; sig.meta.announced.push(k);
      const txt = tgNew(k, T[k].name, tgSnap(M[k])); for (const [chat, u] of Object.entries(BOT.st.subs)) if (!u.off) { try { if (await BOT.send(chat, txt)) n++; } catch (e) { } } }
    BOT.save(); log && log('telegram: новые токены', added.join(', '), 'сообщений', n); }
  const TG = cfg.telegram;
  if (TG.enabled && BOT && made.length) {
    let sent = 0, ev = 0;
    for (const e of made) {
      if (!TG.types.includes(e.type)) continue; if ((e.dir === 'long' || e.dir === 'short') && !e.call) continue; if (TG.watchlist.length && !TG.watchlist.includes(e.a)) continue; if (e.score != null && e.score < TG.threshold) continue;
      const txt = tgCard(e, e.m || {}, now);
      ev++;
      for (const [chat, u] of Object.entries(BOT.st.subs)) if (tgWants(u, e.a)) { try { if (await BOT.send(chat, txt)) sent++; } catch (x) { } }
    }
    BOT.save(); tg = `событий ${ev}, сообщений ${sent}, подписчиков ${BOT.active}`;
  } else if (TG.enabled) tg = !BOT ? 'включен в конфиге, нет токена' : `подписчиков ${BOT.active}, новых событий нет`;

  // ---- outputs ----
  sig.scores = { sv: cfg.score_version, cv, ts: now, onchainTs: core.snap.ts, onchainStale, cfg, assets: Object.fromEntries(TK.map(k => [k, { ...M[k].sc, p: M[k].row.p, mc: M[k].row.mc, S: M[k].row.S, B: M[k].row.B, oi: M[k].row.oi, F: M[k].row.F, Fi: M[k].row.Fi, R: M[k].row.R, dP24: M[k].mm.dP24, dP7: M[k].mm.dP7, dB24: M[k].mm.dB24, dB7d: M[k].mm.dB7d, dOI24: M[k].mm.dOI24, extNet24: M[k].mm.extNet24, mAge: M[k].mAge, stale: M[k].stale }])), stats: st, telegram: tg };
  sig.quality = { ts: now, sv: cfg.score_version, cv, hist: { points: Hh.t.length, runs: Hh.src.filter(s => s === 'r').length, from: Hh.t[0] || null }, onchainAge, ...q };
  return { sv: cfg.score_version, events: made.length, total: E.list.length, okx: okxOk, charts: calls, telegram: tg, stale: TK.filter(k => M[k].stale).length };
}
const safeCall = f => { try { return f(); } catch (e) { return null; } }; // levels are an extra: they must never stop a signal
const tgSnap = X => { const r = X.row, m = X.mm; return { drv: X.drv || null, p: r.p, B: r.B, mc: r.mc, oi: r.oi, F: r.F, C: r.B != null && r.S > 0 ? 100 * r.B / r.S : null, dB24: m.dB24, dB7d: m.dB7d, dP24: m.dP24, dOI24: m.dOI24 }; };
export const tgText = (e, now) => `<b>${e.a}</b> · ${NAMES[e.type] || e.type}${e.prio === 'high' ? ' · высокий приоритет' : ''}\n${e.reason}\n${e.score != null ? 'score ' + Math.round(e.score) + ' · ' : ''}${new Date(now * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC\nhttps://pumpfiction.cc/signals/${e.a}`;
export const NAMES = { silent_accumulation: 'тихое накопление', balance_growth: 'рост баланса', distribution_warning: 'возможная разгрузка', oi_expansion: 'рост OI', squeeze_setup: 'сетап сквиза', large_transfer: 'крупный перевод', new_position: 'новая позиция' };
