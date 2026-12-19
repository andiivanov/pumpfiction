// Pump Fiction: on-chain refresh. Reads the current data (live site or repo copy, whichever is newer),
// adds token transfers since the last snapshot, refreshes balances and writes the site into _site/.
import fs from 'node:fs/promises';
import path from 'node:path';
import { run as signalsRun, loadSig, writeSig, applyFixes, FIELDS } from './signals_run.mjs';

const SITE = process.env.SITE || 'https://pumpfiction.cc/';
const OUT = process.env.OUT || '_site';
const MOCK = process.env.MOCK === '1';
const ARCH = (process.env.ARCHIVE_RPCS || 'https://bsc.api.pocket.network,https://bsc.api.pocket.network').split(',');
// 19.12 probe: drpc (100-block cap), 1rpc (50-block cap) and bsc-dataseed (limit exceeded) never serve our eth_getLogs; publicnode and pocket do
const RPCS = (process.env.RPCS || 'https://bsc-rpc.publicnode.com,https://bsc.api.pocket.network,https://bsc-rpc.publicnode.com,https://bsc.api.pocket.network').split(',');
const TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const MULTI = '0xcA11bde05977b3631167028862bE2a173976CA11';
const SHARDS = '0123456789abcdef'.split('');
const KEEP_DAYS = 80, RECENT = 12, CP = 6;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function jfetch(url, opt = {}, ms = 30000) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms);
  try { const r = await fetch(url, { ...opt, signal: c.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
let rpcI = 0;
async function rpc(method, params, tries = 6) {
  let err;
  for (let i = 0; i < tries; i++) {
    const url = RPCS[(rpcI + i) % RPCS.length];
    try {
      const r = await jfetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      if (r.error) throw new Error(JSON.stringify(r.error).slice(0, 160));
      if (i) rpcI = (rpcI + i) % RPCS.length;
      return r.result;
    } catch (e) { err = e; await sleep(400 * (i + 1)); }
  }
  throw new Error(method + ': ' + (err && err.message));
}
const hex = n => '0x' + n.toString(16);
const pad = n => n.toString(16).padStart(64, '0');
const fmtTs = ts => { const d = new Date(ts * 1000), z = n => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}-${z(d.getUTCMonth() + 1)}-${z(d.getUTCDate())} ${d.getUTCHours()}:${z(d.getUTCMinutes())}:${z(d.getUTCSeconds())}`; };
const r2 = v => Math.round(v * 100) / 100;

// ---------- chain access (replaced in MOCK mode) ----------
const chain = {
  async head() { const b = await rpc('eth_getBlockByNumber', ['latest', false]); return { n: parseInt(b.number, 16) - 20, ts: parseInt(b.timestamp, 16) }; },
  async blockTs(n) { const b = await rpc('eth_getBlockByNumber', [hex(n), false]); return parseInt(b.timestamp, 16); },
  async logs(addrs, a, b, depth = 0) {
    try { return await rpc('eth_getLogs', [{ fromBlock: hex(a), toBlock: hex(b), address: addrs, topics: [TOPIC] }], 3); }
    catch (e) {
      if (b > a && depth < 14) { const m = (a + b) >> 1; return (await this.logs(addrs, a, m, depth + 1)).concat(await this.logs(addrs, m + 1, b, depth + 1)); }
      throw e;
    }
  },
  async multicall(calls) { // calls: [{to, data}] -> array of hex words or null
    const out = [];
    for (let i = 0; i < calls.length; i += 300) {
      const part = calls.slice(i, i + 300), N = part.length;
      let d = '0x82ad56cb' + pad(32) + pad(N);
      for (let j = 0; j < N; j++) d += pad(N * 32 + j * 192);
      for (const c of part) { const cd = c.data.slice(2); d += c.to.slice(2).toLowerCase().padStart(64, '0') + pad(1) + pad(96) + pad(cd.length / 2) + cd.padEnd(128, '0'); }
      const res = await rpc('eth_call', [{ to: MULTI, data: d }, 'latest']);
      const x = res.slice(2), w = k => x.slice(k * 64, k * 64 + 64);
      for (let j = 0; j < N; j++) { const q = 2 + parseInt(w(2 + j), 16) / 32; out.push(parseInt(w(q), 16) && parseInt(w(q + 2), 16) >= 32 ? '0x' + w(q + 3) : null); }
    }
    return out;
  },
};

// ---------- state ----------
async function readRepo() {
  const j = async f => JSON.parse(await fs.readFile(f, 'utf8'));
  const core = await j('core.json'), W = await j('wallets.json'), det = {};
  for (const c of SHARDS) det[c] = await j(`d/${c}.json`);
  const radar = await j('radar.json').catch(() => ({ ts: 0, n: 0, dec: {}, rows: [] })), journal = await j('journal.json').catch(() => ({ t: [], k: {} }));
  return { core, W, det, radar, journal, sig: await loadSig(f => j(f)), src: 'repo' };
}
async function readSite() {
  const q = '?nc=' + Date.now();
  const core = await jfetch(SITE + 'core.json' + q);
  const W = await jfetch(SITE + 'wallets.json' + q, {}, 120000), det = {};
  for (const c of SHARDS) det[c] = await jfetch(SITE + `d/${c}.json` + q, {}, 60000);
  const radar = await jfetch(SITE + 'radar.json' + q).catch(() => ({ ts: 0, n: 0, dec: {}, rows: [] })), journal = await jfetch(SITE + 'journal.json' + q).catch(() => ({ t: [], k: {} }));
  return { core, W, det, radar, journal, sig: await loadSig(f => jfetch(SITE + f + q, {}, 60000)), src: 'site' };
}
function mergeJournal(a, b) {            // a: repo copy, b: live site copy
  const last = x => (x && x.t && x.t.length ? x.t[x.t.length - 1] : 0);
  if (!b || !b.t || !b.t.length) return a;
  if (!a || !a.t || !a.t.length) return b;
  if (b.t[0] <= last(a)) return last(b) >= last(a) ? b : a;        // overlapping histories: keep the newer one
  const na = a.t.length, nb = b.t.length, out = { t: a.t.concat(b.t), k: {} };
  for (const k of new Set([...Object.keys(a.k), ...Object.keys(b.k)])) {
    const x = a.k[k], y = b.k[k];
    out.k[k] = { b: (x ? x.b : Array(na).fill(null)).concat(y ? y.b : Array(nb).fill(null)), p: (x ? x.p : Array(na).fill(null)).concat(y ? y.p : Array(nb).fill(null)), s: (x ? x.s : ' '.repeat(na)) + (y ? y.s : ' '.repeat(nb)) };
  }
  return out;
}
async function loadState() {
  const repo = await readRepo();
  if (MOCK) return repo;
  let S = repo;
  // The live site is the state. If it cannot be read (a file missing after a broken deploy, network), stop: starting over
  // from the old state in the repo means re-scanning weeks of blocks, which never fits into one run (outage of 14.12).
  let err = null;
  for (let i = 0; i < 4 && S === repo; i++) {
    try {
      const head = await jfetch(SITE + 'core.json?nc=' + Date.now());
      if (head.snap && head.seed === repo.core.seed && head.snap.block > repo.core.snap.block) { S = await readSite(); log('state: live site, block', S.core.snap.block); }
      err = null; break;
    } catch (e) { err = e; log('site state unavailable:', e.message, '— retry', i + 1); await sleep(20000); }
  }
  if (err && !process.env.ALLOW_REPO_STATE) throw new Error('SITE STATE UNAVAILABLE: ' + err.message + ' — the run is stopped so the old repo state is not used; redeploy the last good build');
  if (S === repo) {
    log('state: repo, block', repo.core.snap.block);
    try { const q = '?nc=' + Date.now(); const live = await loadSig(f => jfetch(SITE + f + q, {}, 60000)); if ((live.hist.t.length || 0) > (S.sig.hist.t.length || 0)) S.sig = live; } catch (e) { log('signal history from site unavailable:', e.message); }
    try { const q = '?nc=' + Date.now(); S.journal = mergeJournal(repo.journal, await jfetch(SITE + 'journal.json' + q)); const r = await jfetch(SITE + 'radar.json' + q); if ((r.ts || 0) > (S.radar.ts || 0)) S.radar = r; } catch (e) { }
  } else S.journal = mergeJournal(repo.journal, S.journal);
  log('journal points:', S.journal.t.length);
  return S;
}

// ---------- update ----------
async function update(S) {
  const { core, W, det } = S, T = core.tokens, TK = Object.keys(T);
  const ca2k = {}; TK.forEach(k => ca2k[T[k].ca.toLowerCase()] = k);
  const GN = { ...core.groupAddr, ...(core.extra || {}) };                 // address -> display name
  const CORE = new Set(Object.keys(core.groupAddr));
  const CUST = Object.keys(core.groupAddr).find(a => core.groupAddr[a] === 'Кастоди');
  const track = {}; TK.forEach(k => track[k] = new Set());
  for (const [a, w] of Object.entries(W.wallets)) for (const k of Object.keys(w.toks || {})) track[k].add(a);
  const head = await chain.head();
  const from = core.snap.block + 1, to = head.n;
  if (to < from) { log('nothing new'); return { logs: 0, kept: 0, from, to }; }
  log(`blocks ${from}..${to} (${to - from + 1})`);

  // block -> timestamp by piecewise-linear interpolation
  const pts = [[core.snap.block, core.snap.ts]];
  for (let b = from + 20000; b < to; b += 20000) pts.push([b, await chain.blockTs(b)]);
  pts.push([to, await chain.blockTs(to)]);
  const tsOf = bn => { let i = 1; while (i < pts.length - 1 && pts[i][0] < bn) i++; const [b0, t0] = pts[i - 1], [b1, t1] = pts[i]; return Math.round(t0 + (bn - b0) * (t1 - t0) / Math.max(1, b1 - b0)); };

  // logs
  const groups = []; const cas = TK.map(k => T[k].ca); for (let i = 0; i < cas.length; i += 10) groups.push(cas.slice(i, i + 10));
  const kept = []; let total = 0;
  const ranges = []; for (let a = from; a <= to; a += 2000) ranges.push([a, Math.min(to, a + 1999)]);
  let ri = 0;
  const worker = async () => {
    while (ri < ranges.length) {
      const [a, b] = ranges[ri++];
      for (const g of groups) {
        const ls = await chain.logs(g, a, b);
        for (const l of ls) {
          total++;
          if (!l.topics || l.topics.length < 3) continue;
          const k = ca2k[l.address.toLowerCase()]; if (!k) continue;
          const f = '0x' + l.topics[1].slice(26), t = '0x' + l.topics[2].slice(26);
          if (!(track[k].has(f) || track[k].has(t) || GN[f] || GN[t])) continue;
          const v = Number(BigInt(l.data === '0x' ? '0x0' : l.data.slice(0, 66))) / 10 ** T[k].dec;
          if (v > 0) kept.push({ k, bn: parseInt(l.blockNumber, 16), li: parseInt(l.logIndex, 16), tx: l.transactionHash, f, t, v });
        }
      }
      if (ri % 10 === 0) log(`  ${ri}/${ranges.length} ranges, ${total} logs, ${kept.length} kept`);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  kept.sort((x, y) => x.bn - y.bn || x.li - y.li);
  log(`logs: ${total}, relevant: ${kept.length}`);

  // apply
  const gfIdx = new Map(core.groupFlows.map(g => [g.t + '|' + g.a + '|' + g.g, g]));
  const edIdx = new Map(W.edges.map(e => [e.t + '|' + e.a + '|' + e.b, e]));
  S.runFlows = {}; S.runXfers = [];
  const rec = (a, k) => { const sh = det[a[2]]; sh[a] ??= {}; sh[a][k] ??= { recent: [], cp: [] }; return sh[a][k]; };
  for (const x of kept) {
    const { k, f, t, v } = x, ts = tsOf(x.bn), tm = fmtTs(ts), day = Math.floor(ts / 86400), tok = T[k];
    // daily group flows (core addresses only)
    const cf = !!GN[f], ct = !!GN[t];
    if (cf !== ct) { const rf = (S.runFlows[k] ??= { in: 0, out: 0, rin: 0, rout: 0 }); const rt = S.ROUTE && S.ROUTE[ct ? f : t]; if (rt) { if (ct) rf.rin += v; else rf.rout += v; } else if (ct) rf.in += v; else rf.out += v; S.runXfers.push({ k, ts, bn: x.bn, tx: x.tx, li: x.li, dir: ct ? 'in' : 'out', cp: ct ? f : t, ca: ct ? t : f, v }); }
    if (cf || ct) {
      const F = tok.flow; while (F.d0 + F.r.length <= day) F.r.push(0);
      const i = day - F.d0; if (i >= 0) { if (!F.r[i]) F.r[i] = [0, 0, 0, 0]; const r = F.r[i]; if (cf && ct) r[2] += v; else if (ct) { r[0] += v; if (t === CUST) r[3] += v; } else r[1] += v; }
    }
    for (const [a, o, incoming] of [[f, t, false], [t, f, true]]) {
      const w = W.wallets[a]; const r = w && w.toks[k]; if (!r) continue;
      r.ntxTok = (r.ntxTok || 0) + 1; tok.nTx = (tok.nTx || 0) + 1;
      const d = rec(a, k);
      d.recent.unshift([tm.slice(0, 10), f, t, +v.toPrecision(10)]); if (d.recent.length > RECENT) d.recent.length = RECENT;
      let c = d.cp.find(z => z[0] === o);
      if (!c) { c = [o, 0, 0, (W.wallets[o] && W.wallets[o].l) || '', GN[o] || '']; d.cp.push(c); }
      c[1]++; c[2] = r2(c[2] + v); d.cp.sort((p, q) => q[2] - p[2]); if (d.cp.length > CP) d.cp.length = CP;
      // exchange with the group, from the wallet's side
      if (GN[o] && !GN[a]) {
        r.gf ??= {}; const g = r.gf[GN[o]] ??= { inn: 0, out: 0, n: 0, first: tm, last: tm };
        g.n++; if (incoming) g.inn = r2(g.inn + v); else g.out = r2(g.out + v); g.last = tm;
        const key = k + '|' + a + '|' + GN[o]; let gf = gfIdx.get(key);
        if (!gf) { gf = { t: k, a, g: GN[o], inn: 0, out: 0, n: 0, first: tm, last: tm }; gfIdx.set(key, gf); core.groupFlows.push(gf); }
        gf.n++; if (incoming) gf.inn = r2(gf.inn + v); else gf.out = r2(gf.out + v); gf.last = tm;
      }
      // holder-to-holder edges
      const ow = W.wallets[o], or = ow && ow.toks[k];
      if (or && or.cat !== 'cex' && or.cat !== 'dex') {
        const [p, q] = a < o ? [a, o] : [o, a], key = k + '|' + p + '|' + q; let e = edIdx.get(key);
        if (!e) { e = { t: k, a: p, b: q, n: 0, amt: 0, first: tm, last: tm }; edIdx.set(key, e); W.edges.push(e); }
        e.n++; e.amt = r2(e.amt + v / 2); e.last = tm;
      }
    }
  }

  // balances
  const pairs = []; for (const [a, w] of Object.entries(W.wallets)) for (const k of Object.keys(w.toks || {})) pairs.push([k, a]);
  const gp = []; for (const k of TK) for (const a of Object.keys(GN)) gp.push([k, a]);
  const all = pairs.concat(gp);
  const res = await chain.multicall(all.map(([k, a]) => ({ to: T[k].ca, data: '0x70a08231' + a.slice(2).padStart(64, '0') })));
  const val = (i) => res[i] == null ? null : Number(BigInt(res[i])) / 10 ** T[all[i][0]].dec;
  let nulls = 0; pairs.forEach(([k, a], i) => { const v = val(i); if (v == null) nulls++; else W.wallets[a].toks[k].amt = v; });
  const g16 = {}; gp.forEach(([k], j) => { const v = val(pairs.length + j); if (v == null) nulls++; else g16[k] = (g16[k] || 0) + v; });
  if (nulls > all.length * 0.02) throw new Error(`balances: ${nulls} of ${all.length} failed`);
  log(`balances: ${all.length}, failed ${nulls}`);

  // per-token recompute
  const byTok = {}; for (const [k, a] of pairs) (byTok[k] ??= []).push(a);
  for (const k of TK) {
    const tok = T[k], list = (byTok[k] || []).map(a => W.wallets[a]);
    const tot = list.reduce((s, w) => s + w.toks[k].amt, 0) || 1;
    list.sort((p, q) => q.toks[k].amt - p.toks[k].amt).forEach((w, i) => { w.toks[k].r = i + 1; w.toks[k].pct = w.toks[k].amt / tot * 100; });
    const cats = {}, sup = {};
    for (const w of list) { const r = w.toks[k]; cats[r.cat] = (cats[r.cat] || 0) + r.amt; const c = r.cat === 'dex' && /Alpha/.test(w.l || '') ? 'alpha' : r.cat; sup[c] = (sup[c] || 0) + r.amt; }
    for (const c in cats) cats[c] = cats[c] / tot * 100;
    sup.outside = Math.max(0, tok.bsc - tot);
    if (g16[k] != null) { sup.other = Math.max(0, (sup.other || 0) - (g16[k] - (sup.group || 0))); sup.group = g16[k]; }
    for (const c in sup) sup[c] = r2(sup[c]);
    if (tok.lite) { if (g16[k] != null) tok.supply = { group: r2(g16[k]) }; } else { tok.cats = cats; tok.supply = sup; }
    // flows window
    const F = tok.flow, today = Math.floor(head.ts / 86400);
    while (F.d0 + F.r.length <= today) F.r.push(0);
    const cut = F.r.length - KEEP_DAYS; if (cut > 0) { F.r.splice(0, cut); F.d0 += cut; }
    F.r = F.r.map(r => r ? r.map(r2) : 0);
  }
  core.snap = { block: to, ts: pts[pts.length - 1][1] };
  core.generated = new Date(core.snap.ts * 1000).toISOString().slice(0, 10);
  return { logs: total, kept: kept.length, from, to, nulls };
}



// ---------- lite tokens: cluster balance only (no holder breakdown) ----------
// Listed in tools/config.json "lite_tokens". A token is added once: Binance USDT perp + BNB Chain contract are resolved
// through CoinGecko, and the cluster balance history is backfilled from an archive node for the signal history window.
async function archCall(to, data, block) {
  let err;
  for (let i = 0; i < 6; i++) {
    try { const r = await jfetch(ARCH[i % ARCH.length], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, hex(block)] }) }, 45000); if (r.error) throw new Error(JSON.stringify(r.error).slice(0, 120)); return r.result; }
    catch (e) { err = e; await sleep(800 * (i + 1)); }
  }
  throw err;
}
async function archMulti(calls, block) {      // same encoding as chain.multicall, at a past block
  const out = [];
  for (let i = 0; i < calls.length; i += 300) {
    const part = calls.slice(i, i + 300), N = part.length;
    let d = '0x82ad56cb' + pad(32) + pad(N);
    for (let j = 0; j < N; j++) d += pad(N * 32 + j * 192);
    for (const c of part) { const cd = c.data.slice(2); d += c.to.slice(2).toLowerCase().padStart(64, '0') + pad(1) + pad(96) + pad(cd.length / 2) + cd.padEnd(128, '0'); }
    const x = (await archCall(MULTI, d, block)).slice(2), w = k => x.slice(k * 64, k * 64 + 64);
    for (let j = 0; j < N; j++) { const q = 2 + parseInt(w(2 + j), 16) / 32; out.push(parseInt(w(q), 16) && parseInt(w(q + 2), 16) >= 32 ? '0x' + w(q + 3) : null); }
  }
  return out;
}
async function addLite(S) {
  const cfg = JSON.parse(await fs.readFile(new URL('./config.json', import.meta.url), 'utf8'));
  const want = (cfg.lite_tokens || []).map(s => String(s).toUpperCase()).filter(s => !S.core.tokens[s]);
  if (!want.length) return null;
  const ex = await net.cg('/derivatives/exchanges/binance_futures?include_tickers=unexpired');
  const list = await net.cg('/coins/list?include_platform=true'); const byId = new Map(list.map(x => [x.id, x]));
  const found = [], miss = [];
  for (const s of want) {
    const tk = (ex.tickers || []).filter(t => t.contract_type === 'perpetual' && t.target === 'USDT' && String(t.base).toUpperCase() === s && t.coin_id);
    // tokens added by hand (config "lite_manual"): no Binance perp required, the main contract may live on Ethereum
    const man = (cfg.lite_manual || {})[s];
    if (man && /^0x[0-9a-fA-F]{40}$/.test(man.ca || '')) { found.push({ s, id: man.id, ca: man.ca.toLowerCase(), eth: man.eth ? man.eth.toLowerCase() : null, oi: tk.reduce((a, t) => a + (+t.open_interest_usd || 0), 0) }); continue; }
    const c = tk.length && byId.get(tk[0].coin_id), ca = c && c.platforms && c.platforms['binance-smart-chain'];
    if (!ca || !/^0x[0-9a-fA-F]{40}$/.test(ca)) { miss.push(s); continue; }
    found.push({ s, id: c.id, ca: ca.toLowerCase(), oi: tk.reduce((a, t) => a + (+t.open_interest_usd || 0), 0) });
  }
  if (!found.length) return { added: [], miss };
  const mk = new Map(); for (const x of await net.cg('/coins/markets?vs_currency=usd&per_page=250&price_change_percentage=24h,7d,30d&ids=' + found.map(f => f.id).join(','))) mk.set(x.id, x);
  const meta = await chain.multicall(found.flatMap(f => [{ to: f.ca, data: '0x313ce567' }, { to: f.ca, data: '0x18160ddd' }]));
  const GA = [...Object.keys(S.core.groupAddr), ...Object.keys(S.core.extra || {})];
  const head = await chain.head(), today = Math.floor(head.ts / 86400);
  const d0 = Math.min(...Object.values(S.core.tokens).map(t => t.flow.d0));
  const added = [];
  for (let i = 0; i < found.length; i++) {
    const f = found[i], m = mk.get(f.id), dec = meta[2 * i] == null ? null : Number(BigInt(meta[2 * i]));
    if (!m || !(m.current_price > 0) || dec == null) { miss.push(f.s); continue; }
    let series = null;
    try { await sleep(2500); const ch = await net.cg(`/coins/${f.id}/market_chart?vs_currency=usd&days=70&interval=daily`); const px = (ch.prices || []).map(p => +(+p[1]).toPrecision(6)); if (px.length) series = { d0: new Date(ch.prices[0][0]).toISOString().slice(0, 10), px }; } catch (e) { log('series', f.s, e.message); }
    S.core.tokens[f.s] = {
      lite: 1, cgid: f.id, ca: f.ca, name: m.name, dec, price: m.current_price, mcap: m.market_cap || null, fdv: m.fully_diluted_valuation || null, vol: m.total_volume || null,
      oi: { Binance: Math.round(f.oi) }, fund: null, bsc: meta[2 * i + 1] ? Number(BigInt(meta[2 * i + 1])) / 10 ** dec : null,
      circ: m.circulating_supply || null, max: m.max_supply || m.total_supply || m.circulating_supply || null, holdersN: null, supply: { group: 0 }, cats: {}, nTx: 0,
      chg: { d1: m.price_change_percentage_24h_in_currency ?? null, d7: m.price_change_percentage_7d_in_currency ?? null, d30: m.price_change_percentage_30d_in_currency ?? null },
      series, flow: { d0, r: Array(today - d0 + 1).fill(0) }, mk: { d7: m.price_change_percentage_7d_in_currency ?? null, d30: m.price_change_percentage_30d_in_currency ?? null }, added: head.ts,
      ...(f.eth ? { eth: { ca: f.eth, group: null, by: {} } } : {}),
    };
    added.push(f.s);
  }
  // current cluster balance
  const cur = await chain.multicall(added.flatMap(k => GA.map(a => ({ to: S.core.tokens[k].ca, data: '0x70a08231' + a.slice(2).padStart(64, '0') }))));
  added.forEach((k, i) => { let b = 0; GA.forEach((a, j) => { const v = cur[i * GA.length + j]; if (v != null) b += Number(BigInt(v)) / 10 ** S.core.tokens[k].dec; }); S.core.tokens[k].supply.group = r2(b); });
  // balance history for the signal window (archive node); without it the history simply starts now
  const Hh = S.sig && S.sig.hist; let pts = 0;
  if (Hh && Hh.t.length) {
    for (const k of added) Hh.k[k] = Object.fromEntries(FIELDS.map(f => [f, Array(Hh.t.length).fill(null)]));
    const from = head.ts - (cfg.lite_backfill_days || 9) * 86400;
    let ref = [head.n, head.ts], waits = 0;
    for (let i = Hh.t.length - 1; i >= 0; i--) {
      const ts = Hh.t[i]; if (ts < from) break;
      try {
        let b = ref[0] - Math.round((ref[1] - ts) / 0.45);
        for (let it = 0; it < 4; it++) { const bt = await chain.blockTs(b); const d = Math.round((ts - bt) / 0.45); if (Math.abs(d) < 5) break; b += d; }
        ref = [b, ts];
        const r = await archMulti(added.flatMap(k => GA.map(a => ({ to: S.core.tokens[k].ca, data: '0x70a08231' + a.slice(2).padStart(64, '0') }))), b);
        added.forEach((k, x) => { let s = 0, ok = true; GA.forEach((a, j) => { const v = r[x * GA.length + j]; if (v == null) ok = false; else s += Number(BigInt(v)) / 10 ** S.core.tokens[k].dec; }); if (ok) Hh.k[k].B[i] = r2(s); });
        pts++;
      } catch (e) { if (/429|rate|limit/i.test(e.message) && (waits = (waits || 0) + 1) <= 12) { await sleep(8000); i++; continue; } log('lite backfill stopped at', new Date(ts * 1000).toISOString(), e.message); break; }
    }
  }
  // daily net flow of the cluster for the chart, for the days before tracking: balances at the end of each day (archive node).
  // Net change of the whole cluster per day (internal moves cancel out); a rise on the custody wallet counts as a package.
  let fdays = 0;
  if (added.length) {
    try {
      const cust = GA.findIndex(a => /Кастоди/i.test(S.core.groupAddr[a] || '')), calls = added.flatMap(k => GA.map(a => ({ to: S.core.tokens[k].ca, data: '0x70a08231' + a.slice(2).padStart(64, '0') })));
      const dS = Math.min(...added.map(k => S.core.tokens[k].series ? Math.round(Date.parse(S.core.tokens[k].series.d0 + 'T00:00:00Z') / 864e5) : today)) - 1;
      let ref = [head.n, head.ts], prev = null; const rows = [];
      for (let d = today - 1; d >= dS; d--) {                      // newest first, so a failure leaves the recent days filled
        const ts = (d + 1) * 86400; let b = ref[0] - Math.round((ref[1] - ts) / 0.45);
        for (let it = 0; it < 8; it++) { const bt = await chain.blockTs(b); const dd = Math.round((ts - bt) / 0.45); if (Math.abs(dd) < 20) break; b += dd; }
        ref = [b, ts]; rows.push([d, await archMulti(calls, b)]);
      }
      rows.push([today, cur]); rows.sort((x, y) => x[0] - y[0]);
      added.forEach((k, x) => { const t = S.core.tokens[k], val = (r, j) => { const v = r[x * GA.length + j]; return v == null ? 0 : Number(BigInt(v)) / 10 ** t.dec; }, tot = r => GA.reduce((s, _, j) => s + val(r, j), 0);
        for (let i = 1; i < rows.length; i++) { const d = rows[i][0], idx = d - t.flow.d0; if (idx < 0 || idx >= t.flow.r.length) continue;
          const dd = tot(rows[i][1]) - tot(rows[i - 1][1]), dc = cust >= 0 ? val(rows[i][1], cust) - val(rows[i - 1][1], cust) : 0, inn = Math.max(dd, 0), out = Math.max(-dd, 0);
          if (inn > 0 || out > 0) { t.flow.r[idx] = [+inn.toPrecision(9), +out.toPrecision(9), 0, +Math.max(0, Math.min(dc, inn)).toPrecision(9)]; fdays++; } } });
    } catch (e) { log('lite flow backfill stopped:', e.message); }
  }
  log(`lite tokens added: ${added.join(', ')}; history points: ${pts}; flow days: ${fdays}; not found: ${miss.join(', ') || '—'}`);
  return { added, miss, pts };
}


// ---------- holder snapshots for lite tokens (tools/holders/<SYMBOL>.json from holders.mjs) ----------
async function importHolders(S) {
  const dir = new URL('./holders/', import.meta.url); let files = [];
  try { files = (await fs.readdir(dir)).filter(f => f.endsWith('.json')); } catch (e) { return null; }
  const { core, W, det } = S, GN = { ...core.groupAddr, ...(core.extra || {}) }, done = [];
  for (const f of files) {
    const H = JSON.parse(await fs.readFile(new URL(f, dir), 'utf8')), k = H.k, tok = core.tokens[k];
    if (!tok || !tok.lite || tok.ca.toLowerCase() !== H.ca.toLowerCase()) continue;
    for (const h of H.holders) {
      const w = W.wallets[h.a] ??= { a: h.a, l: h.l || '', g: GN[h.a] || '', p: { fund: '', fa: '', first: '', ntx: null, mc: null, isC: !!h.isC, ca: '' }, toks: {} };
      w.toks[k] = { r: h.r, amt: h.amt, pct: h.pct, cat: h.cat, ntxTok: h.ntx, gf: h.gf || {}, full200: false };
      if (h.recent.length || h.cp.length) { const sh = det[h.a[2]]; sh[h.a] ??= {}; sh[h.a][k] = { recent: h.recent, cp: h.cp }; }
      for (const [g, r] of Object.entries(h.gf || {})) core.groupFlows.push({ t: k, a: h.a, g, ...r });
    }
    W.edges.push(...H.edges);
    delete tok.lite; tok.holdersN = H.nonzero; tok.hold = { ts: H.ts, days: H.scanDays, cand: H.candidates }; tok.nTx = (tok.nTx || 0) + H.transfers;
    done.push(k);
  }
  if (!done.length) return null;
  // cross-token wallets
  const EXr = /Binance(?!: Alpha)|Gate|KuCoin|MEXC|Bitget|OKX|Bybit|Kraken|LBank|Cobo|Bitpanda|Ourbit|HTX|Huobi|Crypto\.com|Bitmart|BingX|Upbit|Aster|Token Hub|Deposit|Hot Wallet|Withdraw/i;
  const DXr = /Pancake|Uniswap|Router|Pool|Vault|1inch|Proxy|Alpha|Kyber|LI\.FI|Mayan|Transit|Bridge|Aggregat|Swap|Diamond|Executor|Presail/i;
  W.multi = Object.values(W.wallets).filter(w => Object.keys(w.toks).length >= 2 && !(w.l && (EXr.test(w.l) || DXr.test(w.l))))
    .map(w => ({ a: w.a, g: w.g, l: w.l, toks: Object.fromEntries(Object.entries(w.toks).map(([k, r]) => [k, [r.r, r.amt]])), ntx: w.p.ntx, mc: w.p.mc }))
    .sort((p, q) => Object.keys(q.toks).length - Object.keys(p.toks).length);
  core.nW = Object.keys(W.wallets).length;
  log('holders imported:', done.join(', '));
  return done;
}


// ---------- contract labels: DEX pools and Safe multisigs among unlabeled contract holders ----------
const FACT = { '0xca143ce32fe78f00f7019a1d6f2d0d8a72c1bdd3': 'PancakeSwap V2', '0x0bfbcf9fa4f9c56b0f40a671ad40e0805a091865': 'PancakeSwap V3',
  '0xdb1d10011ad0ff90774d0c6bb92e5c5c8b4461f7': 'Uniswap V3', '0x8909dc15e40173ff4699343b6eb8132c65e18ec6': 'Uniswap V2', '0x858e3312ed3a876947ea49d572a7c42de08af7ee': 'BiSwap',
  '0x0a376ee063184b444ed4dae4fa2eda1ed0e10efc': 'BakerySwap' };
const BASES = { '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c': 'WBNB', '0x55d398326f99059ff775485246999027b3197955': 'USDT', '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': 'USDC',
  '0xe9e7cea3dedca5984780bafc599bd69add087d56': 'BUSD', '0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d': 'USD1', '0x2170ed0880ac9a755fd29b2688956bd959f933f8': 'ETH', '0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c': 'BTCB' };
async function labelContracts(S) {
  const { W, core } = S, GN = { ...core.groupAddr, ...(core.extra || {}) };
  const todo = Object.values(W.wallets).filter(w => w.p && w.p.isC && !w.l && !w.g && !GN[w.a] && !w.p.kind).slice(0, 600);
  if (!todo.length) return 0;
  const sel = ['0xc45a0155', '0x0dfe1681', '0xd21220a7', '0xe75235b8'];
  const r = await chain.multicall(todo.flatMap(w => sel.map(d => ({ to: w.a, data: d }))));
  const sym = {}; for (const [k, t] of Object.entries(core.tokens)) sym[t.ca.toLowerCase()] = k; Object.assign(sym, BASES);
  const ad = v => v && '0x' + v.slice(-40);
  let n = 0;
  todo.forEach((w, i) => {
    const [f, t0, t1, th] = r.slice(i * 4, i * 4 + 4);
    if (f && t0 && t1) {
      const fa = ad(f), name = FACT[fa] || 'Пул DEX', a = sym[ad(t0)] || ad(t0).slice(0, 8), b = sym[ad(t1)] || ad(t1).slice(0, 8);
      w.l = `${name}: ${a}/${b}`; w.p.kind = 'pool'; for (const x of Object.values(w.toks)) if (x.cat === 'other') x.cat = 'dex'; n++;
    } else if (th && parseInt(th, 16) > 0 && parseInt(th, 16) < 50) { w.l = `Safe (мультисиг ${parseInt(th, 16)} подписи)`; w.p.kind = 'safe'; n++; }
    else w.p.kind = 'contract';
  });
  log(`contract labels: ${n} of ${todo.length}`);
  return n;
}


// ---------- large holders from the initial distribution (tools/holders/extra.json) ----------
// Mint recipients and the addresses they distributed to in the first two days after deployment, kept when they still
// hold at least 0.05% of the BNB Chain supply. They are mostly vesting, treasury and team wallets that never move
// and so are missing from the 3-day transfer scan.
async function importExtra(S) {
  let X; try { X = JSON.parse(await fs.readFile(new URL('./holders/extra.json', import.meta.url), 'utf8')); } catch (e) { return null; }
  const { core, W } = S, GN = { ...core.groupAddr, ...(core.extra || {}) }, done = [];
  for (const [k, e] of Object.entries(X.tokens || {})) {
    const tok = core.tokens[k]; if (!tok || tok.lite || !tok.hold || tok.hold.extra != null) continue;
    let n = 0;
    for (const [a, amt, isC] of e.keep) {
      const w = W.wallets[a] ??= { a, l: '', g: GN[a] || '', p: { fund: '', fa: '', first: '', ntx: null, mc: null, isC: !!isC, ca: '' }, toks: {} };
      if (w.toks[k]) continue;
      w.toks[k] = { r: 0, amt, pct: 0, cat: GN[a] ? 'group' : 'other', ntxTok: 0, gf: {}, full200: false, init: 1 }; n++;
    }
    tok.hold.extra = n; tok.hold.deploy = e.dep; done.push(k + ':' + n);
  }
  if (done.length) { core.nW = Object.keys(W.wallets).length; log('initial-distribution holders:', done.join(', ')); }
  return done;
}


// ---------- cluster additions and route wallets (tools/config.json "cluster_add", "route_wallets") ----------
// cluster_add: wallets proven to be the group's (round-trip routes), merged into core.extra once.
// route_wallets: pass-through wallets between exchanges and the group; labelled, kept out of the cluster,
// and their transfers are kept out of the external flow, so moving inventory is not read as buying or selling.
async function applyClusterConfig(S) {
  const cfg = JSON.parse(await fs.readFile(new URL('./config.json', import.meta.url), 'utf8'));
  const { core, W } = S, added = [];
  core.extra ??= {};
  for (const [a0, name] of Object.entries(cfg.cluster_add || {})) { const a = a0.toLowerCase(); if (core.groupAddr[a] || core.extra[a]) continue; core.extra[a] = name; added.push(name); const w = W.wallets[a]; if (w) w.g = name; }
  S.ROUTE = {};
  for (const [a0, label] of Object.entries(cfg.route_wallets || {})) { const a = a0.toLowerCase(); S.ROUTE[a] = label; const w = W.wallets[a] ??= { a, l: '', g: '', p: { fund: '', fa: '', first: '', ntx: null, mc: null, isC: false, ca: '' }, toks: {} }; if (!w.l || /^(Вход с биржи|Выход группы)/.test(w.l)) w.l = label; }
  if (added.length) log('cluster additions:', added.join(', '));
  return added;
}

// ---------- removed tokens (tools/config.json "remove_tokens") ----------
async function removeTokens(S) {
  const cfg = JSON.parse(await fs.readFile(new URL('./config.json', import.meta.url), 'utf8'));
  const del = (cfg.remove_tokens || []).filter(k => S.core.tokens[k]);
  if (!del.length) return null;
  const { core, W, det } = S, GN = { ...core.groupAddr, ...(core.extra || {}) }, D = new Set(del);
  for (const k of del) delete core.tokens[k];
  for (const [a, w] of Object.entries(W.wallets)) {
    for (const k of del) delete w.toks[k];
    if (!Object.keys(w.toks).length && !GN[a] && !w.g) { delete W.wallets[a]; const sh = det[a[2]]; if (sh) delete sh[a]; }
  }
  for (const sh of Object.values(det)) for (const r of Object.values(sh)) for (const k of del) delete r[k];
  W.edges = W.edges.filter(e => !D.has(e.t));
  if (W.multi) W.multi = W.multi.filter(m => W.wallets[m.a]).map(m => ({ ...m, toks: Object.fromEntries(Object.entries(m.toks).filter(([k]) => !D.has(k))) })).filter(m => Object.keys(m.toks).length >= 2);
  core.groupFlows = (core.groupFlows || []).filter(f => !D.has(f.t));
  core.nW = Object.keys(W.wallets).length;
  if (S.sig && S.sig.hist) for (const k of del) delete S.sig.hist.k[k];
  if (S.journal && S.journal.k) for (const k of del) delete S.journal.k[k];
  log('tokens removed:', del.join(', '));
  return del;
}

// ---------- radar: every Binance-perp token on BNB Chain the group holds ----------
const net = {
  async cg(pathq) {
    let err;
    for (let i = 0; i < 5; i++) {
      try { return await jfetch('https://api.coingecko.com/api/v3' + pathq, { headers: { accept: 'application/json', 'user-agent': 'pumpfiction-updater' } }, 90000); }
      catch (e) { err = e; await sleep(6000 * (i + 1)); }
    }
    throw new Error('coingecko ' + pathq.slice(0, 40) + ': ' + err.message);
  },
};
const JMAX = 400;
async function radar(S) {
  const { core } = S, GA = [...Object.keys(core.groupAddr), ...Object.keys(core.extra || {})];
  const ex = await net.cg('/derivatives/exchanges/binance_futures?include_tickers=unexpired');
  const list = await net.cg('/coins/list?include_platform=true');
  const byId = new Map(list.map(x => [x.id, x])), c2id = new Map();
  for (const x of list) { const c = x.platforms && x.platforms['binance-smart-chain']; if (c) c2id.set(c.toLowerCase(), x.id); }
  const U = new Map();
  for (const t of ex.tickers || []) {
    if (t.contract_type !== 'perpetual' || t.target !== 'USDT' || !t.coin_id) continue;
    const c = byId.get(t.coin_id), ca = c && c.platforms && c.platforms['binance-smart-chain'];
    if (!ca || !/^0x[0-9a-fA-F]{40}$/.test(ca)) continue;
    const u = U.get(t.coin_id) || { id: t.coin_id, s: String(c.symbol || t.base).toUpperCase(), b: t.symbol, ca: ca.toLowerCase(), oi: 0 };
    u.oi += +t.open_interest_usd || 0; U.set(t.coin_id, u);
  }
  const deep = new Map();
  for (const [k, t] of Object.entries(core.tokens)) {
    const ca = t.ca.toLowerCase(), id = c2id.get(ca); deep.set(ca, k);
    if (id) { const u = U.get(id) || { id, b: null, ca, oi: 0 }; u.s = k; u.ca = ca; U.set(id, u); }
  }
  const toks = [...U.values()], dec = S.radar.dec || {};
  const need = toks.filter(t => dec[t.ca] == null);
  if (need.length) { const r = await chain.multicall(need.map(t => ({ to: t.ca, data: '0x313ce567' }))); need.forEach((t, i) => { if (r[i] != null) dec[t.ca] = Number(BigInt(r[i])); }); }
  const live = toks.filter(t => dec[t.ca] != null);
  const res = await chain.multicall(live.flatMap(t => GA.map(a => ({ to: t.ca, data: '0x70a08231' + a.slice(2).padStart(64, '0') }))));
  live.forEach((t, i) => { let b = 0; GA.forEach((a, j) => { const v = res[i * GA.length + j]; if (v != null) b += Number(BigInt(v)) / 10 ** dec[t.ca]; }); t.bal = b; });
  const mk = new Map();
  for (let i = 0; i < live.length; i += 120) {
    const ids = live.slice(i, i + 120).map(t => t.id).join(',');
    for (const x of await net.cg('/coins/markets?vs_currency=usd&per_page=250&price_change_percentage=7d,30d&ids=' + encodeURIComponent(ids))) mk.set(x.id, x);
    await sleep(2500);
  }
  const g = (v, d = 4) => v == null || !isFinite(v) ? null : +(+v).toPrecision(d);
  const rows = [];
  for (const t of live) {
    const m = mk.get(t.id); if (!m || !(m.current_price > 0)) continue;
    const k = deep.get(t.ca), dt = k && core.tokens[k];
    const p = m.current_price, circ = dt ? dt.circ : (m.circulating_supply || 0), mx = dt ? dt.max : (m.max_supply || m.total_supply || 0);
    const bal = dt ? (dt.supply.group || 0) : t.bal;
    const row = { s: t.s, id: t.id, b: t.b, ca: t.ca, deep: k ? 1 : 0, name: m.name, bal: g(bal, 8), p: g(p, 6), circ: g(circ, 8), mx: g(mx, 8), d7: g(m.price_change_percentage_7d_in_currency), d30: g(m.price_change_percentage_30d_in_currency), oi: Math.round(t.oi) };
    if (k || bal * p >= 20000) rows.push(row);
  }
  const seen = new Set(); const out = [];
  for (const r of rows.sort((a, b) => b.deep - a.deep || b.bal * b.p - a.bal * a.p)) { if (seen.has(r.s)) continue; seen.add(r.s); out.push(r); }
  S.radar = { ts: core.snap.ts, n: toks.length, dec, rows: out };
  return out;
}
function journal(S, rows) {
  const J = S.journal, { core } = S, ts = core.snap.ts, n = J.t.length;
  if (n && ts - J.t[n - 1] < 3 * 3600) return 0;              // at most one point per 3 hours
  const at = ts - 14 * 86400; let i0 = -1; for (let i = 0; i < n; i++) if (J.t[i] >= at) { i0 = i; break; }
  if (i0 >= 0 && ts - J.t[i0] < 2 * 86400) i0 = -1;            // need at least two days of history
  J.t.push(ts); const done = new Set();
  for (const r of rows) {
    if (!(r.deep || r.bal * r.p >= 50000)) continue;
    const e = J.k[r.s] ??= { b: Array(n).fill(null), p: Array(n).fill(null), s: ' '.repeat(n) };
    let net = null;
    if (r.deep) { const F = core.tokens[r.s].flow, td = Math.floor(ts / 86400); let q = 0; for (let d = td - 13; d <= td; d++) { const x = F.r[d - F.d0]; if (x) q += x[0] - x[1]; } net = q * r.p; }
    else if (i0 >= 0 && e.b[i0] != null) net = (r.bal - e.b[i0]) * r.p;
    const sh = r.circ ? r.bal / r.circ * 100 : 0, fl = r.mx ? r.circ / r.mx * 100 : 100;
    const st = net != null && -net >= 250000 ? 's' : r.d30 != null && r.d30 >= 20 ? 'r' : sh >= 5 && fl <= 25 ? 'e' : 'n';
    e.b.push(r.bal); e.p.push(r.p); e.s += st; done.add(r.s);
  }
  for (const [k, e] of Object.entries(J.k)) if (!done.has(k)) { e.b.push(null); e.p.push(null); e.s += ' '; }
  const cut = J.t.length - JMAX;
  if (cut > 0) { J.t.splice(0, cut); for (const e of Object.values(J.k)) { e.b.splice(0, cut); e.p.splice(0, cut); e.s = e.s.slice(cut); } }
  for (const [k, e] of Object.entries(J.k)) if (!e.s.trim()) delete J.k[k];
  return done.size;
}

async function ensureDecimals(core) {
  const TK = Object.keys(core.tokens).filter(k => core.tokens[k].dec == null); if (!TK.length) return;
  const res = await chain.multicall(TK.map(k => ({ to: core.tokens[k].ca, data: '0x313ce567' })));
  TK.forEach((k, i) => { if (res[i] == null) throw new Error('decimals ' + k); core.tokens[k].dec = Number(BigInt(res[i])); });
}

async function writeSite(S) {
  const w = (f, o) => fs.writeFile(path.join(OUT, f), typeof o === 'string' ? o : JSON.stringify(o));
  await fs.rm(OUT, { recursive: true, force: true }); await fs.mkdir(path.join(OUT, 'd'), { recursive: true }); await fs.mkdir(path.join(OUT, 'sig'), { recursive: true });
  let html = await fs.readFile('index.html', 'utf8');
  html = html.replace(/const BUILD='\d*';/, `const BUILD='${Math.floor(Date.now() / 1000)}';`);
  await w('index.html', html); await w('404.html', html);
  for (const f of ['robots.txt', 'CNAME', '.nojekyll']) { try { await fs.copyFile(f, path.join(OUT, f)); } catch (e) { } }
  await w('core.json', S.core); await w('wallets.json', S.W); await w('radar.json', S.radar); await w('journal.json', S.journal); await writeSig(S.sig, w);
  for (const c of SHARDS) await w(`d/${c}.json`, S.det[c]);
}

function validate(S, n0) {
  const nW = Object.keys(S.W.wallets).length;
  if (nW !== n0.nW) throw new Error(`wallet count changed: ${n0.nW} -> ${nW}`);
  if (Object.keys(S.core.tokens).length !== n0.nT) throw new Error('token count changed');
  for (const [k, t] of Object.entries(S.core.tokens)) {
    if (!(t.supply.group >= 0) || !t.flow || !Array.isArray(t.flow.r)) throw new Error('bad token ' + k);
  }
}

// ---------- mock chain for offline tests ----------
function useMock(S) {
  const T = S.core.tokens, W = S.W.wallets, ks = Object.keys(T);
  const hold = k => Object.keys(W).filter(a => W[a].toks[k]);
  const cust = Object.keys(S.core.groupAddr).find(a => S.core.groupAddr[a] === 'Кастоди'), bot = Object.keys(S.core.groupAddr).find(a => S.core.groupAddr[a] === 'Бот');
  const b0 = S.core.snap.block;
  chain.head = async () => ({ n: b0 + 5000, ts: S.core.snap.ts + 2250 });
  chain.blockTs = async n => S.core.snap.ts + Math.round((n - b0) * 0.45);
  chain.logs = async (addrs, a, b) => {
    if (a !== b0 + 1) return [];
    const out = [];
    for (const k of ks) {
      if (!addrs.includes(T[k].ca)) continue; const h = hold(k), dec = T[k].dec, raw = v => '0x' + (BigInt(Math.round(v * 1000)) * 10n ** BigInt(dec - 3)).toString(16).padStart(64, '0');
      const L = (f, t, v, i) => out.push({ address: T[k].ca, topics: [TOPIC, '0x' + f.slice(2).padStart(64, '0'), '0x' + t.slice(2).padStart(64, '0')], data: raw(v), blockNumber: hex(b0 + 100 + i), logIndex: hex(i) });
      L(bot, h[5], 1000, 1); L(h[6], h[7], 250.5, 2); L('0x' + '1'.repeat(40), cust, 5000, 3); L(cust, bot, 77, 4); L('0x' + '2'.repeat(40), '0x' + '3'.repeat(40), 9, 5);
    }
    return out;
  };
  net.cg = async q => {
    const k0 = ks[0], k1 = ks[1];
    if (q.startsWith('/derivatives')) return { tickers: [{ contract_type: 'perpetual', target: 'USDT', coin_id: 'c0', symbol: k0 + 'USDT', base: k0, open_interest_usd: 5e6 }, { contract_type: 'perpetual', target: 'USDT', coin_id: 'cx', symbol: 'NEWUSDT', base: 'NEW', open_interest_usd: 1e6 }] };
    if (q.startsWith('/coins/list')) return [{ id: 'c0', symbol: k0.toLowerCase(), platforms: { 'binance-smart-chain': T[k0].ca } }, { id: 'c1', symbol: k1.toLowerCase(), platforms: { 'binance-smart-chain': T[k1].ca } }, { id: 'cx', symbol: 'new', platforms: { 'binance-smart-chain': '0x' + '9'.repeat(40) } }];
    return [{ id: 'c0', name: 'Zero', current_price: T[k0].price, circulating_supply: 1, price_change_percentage_30d_in_currency: 5 }, { id: 'c1', name: 'One', current_price: T[k1].price }, { id: 'cx', name: 'Newcoin', current_price: 2, circulating_supply: 1e6, max_supply: 1e7, price_change_percentage_30d_in_currency: -3 }];
  };
  chain.multicall = async calls => calls.map(c => {
    if (c.data.startsWith('0x313ce567')) return '0x' + pad(18);
    const k = ks.find(x => T[x].ca.toLowerCase() === c.to.toLowerCase()), a = '0x' + c.data.slice(34), r = W[a] && W[a].toks[k];
    if (!k) return '0x' + (5000n * 10n ** 18n).toString(16).padStart(64, '0');
    const v = r ? r.amt : 1; return '0x' + (BigInt(Math.round(v * 1000)) * 10n ** BigInt(T[k].dec - 3)).toString(16).padStart(64, '0');
  });
}

// ---------- main ----------
const S = await loadState();
let liteInfo = null;
if (!MOCK) { const bak = JSON.stringify({ core: S.core, sig: S.sig }); try { liteInfo = await addLite(S); } catch (e) { Object.assign(S, JSON.parse(bak)); log('LITE ADD FAILED:', e.stack || e.message); } }
if (!MOCK) { const bak = JSON.stringify({ core: S.core, W: S.W, det: S.det, sig: S.sig, journal: S.journal }); try { await removeTokens(S); } catch (e) { Object.assign(S, JSON.parse(bak)); log('REMOVE FAILED:', e.stack || e.message); } }
let holdInfo = null;
if (!MOCK) { const bak = JSON.stringify({ core: S.core, W: S.W, det: S.det }); try { holdInfo = await importHolders(S); } catch (e) { Object.assign(S, JSON.parse(bak)); log('HOLDERS IMPORT FAILED:', e.stack || e.message); } }
if (!MOCK) { try { await applyClusterConfig(S); } catch (e) { log('CLUSTER CONFIG FAILED:', e.message); } }
if (!MOCK) { const bak = JSON.stringify({ core: S.core, W: S.W }); try { await importExtra(S); } catch (e) { Object.assign(S, JSON.parse(bak)); log('EXTRA HOLDERS FAILED:', e.stack || e.message); } }
if (!MOCK) { try { await labelContracts(S); } catch (e) { log('CONTRACT LABELS FAILED:', e.message); } }
const n0 = { nW: Object.keys(S.W.wallets).length, nT: Object.keys(S.core.tokens).length };
let info = null, failed = null;
try {
  if (MOCK) { for (const t of Object.values(S.core.tokens)) t.dec ??= 18; useMock(S); }
  await ensureDecimals(S.core);
  const backup = JSON.stringify({ core: S.core, W: S.W, det: S.det, radar: S.radar, journal: S.journal, sig: S.sig });
  try { info = await update(S); validate(S, n0); if (liteInfo) info.lite = liteInfo; if (holdInfo) info.holders = holdInfo; }
  catch (e) { Object.assign(S, JSON.parse(backup)); throw e; }
  const due = !S.radar.ts || S.core.snap.ts - S.radar.ts >= 11 * 3600 || MOCK;
  try { if (!due) throw Object.assign(new Error('skip'), { skip: true }); const rows = await radar(S); info.radar = rows.length; info.journal = journal(S, rows); log(`radar: ${rows.length} tokens of ${S.radar.n}, journal points for ${info.journal}`); }
  catch (e) { if (e.skip) info.radarSkip = true; else { info.radarErr = e.message; log('RADAR FAILED:', e.stack || e.message); } }
  try { const fixes = JSON.parse(await fs.readFile(new URL('./fixes.json', import.meta.url), 'utf8').catch(() => '[]')); const nf = MOCK ? 0 : applyFixes(S, fixes); if (nf) { log('fixes applied:', nf); info.fixed = nf; } }
  catch (e) { log('FIXES FAILED:', e.message); }
  try { info.sig = await signalsRun(S, { net, chain, mock: MOCK, log, force: !!info.fixed || !!(liteInfo && liteInfo.added && liteInfo.added.length), added: (liteInfo && liteInfo.added) || [] }); log('signals:', JSON.stringify(info.sig)); }
  catch (e) { info.sigErr = e.message; log('SIGNALS FAILED:', e.stack || e.message); }
} catch (e) { failed = e; log('UPDATE FAILED:', e.stack || e.message); }
if (failed && process.env.GITHUB_EVENT_NAME !== 'push') { process.exitCode = 1; }
else {
  await writeSite(S);
  const line = failed ? `Данные не обновлены (${failed.message}), сайт собран на прежнем снимке ${S.core.snap.block}.` : `Снимок ${S.core.snap.block} (${new Date(S.core.snap.ts * 1000).toISOString().slice(0, 16)} UTC), блоки ${info.from}–${info.to}, переводов ${info.logs}, учтено ${info.kept}. Радар: ${info.radarSkip ? 'пропущен (раз в 12ч)' : info.radarErr ? 'не обновлен (' + info.radarErr + ')' : info.radar + ' токенов, журнал +' + info.journal}. Сигналы: ${info.sigErr ? 'ошибка (' + info.sigErr + ')' : JSON.stringify(info.sig)}.`;
  log(line);
  if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, line + '\n');
}
