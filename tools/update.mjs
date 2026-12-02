// Pump Fiction: on-chain refresh. Reads the current data (live site or repo copy, whichever is newer),
// adds token transfers since the last snapshot, refreshes balances and writes the site into _site/.
import fs from 'node:fs/promises';
import path from 'node:path';

const SITE = process.env.SITE || 'https://pumpfiction.cc/';
const OUT = process.env.OUT || '_site';
const MOCK = process.env.MOCK === '1';
const RPCS = (process.env.RPCS || 'https://bsc-rpc.publicnode.com,https://bsc.drpc.org,https://1rpc.io/bnb,https://bsc-dataseed.binance.org/').split(',');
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
  return { core, W, det, src: 'repo' };
}
async function readSite() {
  const q = '?nc=' + Date.now();
  const core = await jfetch(SITE + 'core.json' + q);
  const W = await jfetch(SITE + 'wallets.json' + q, {}, 120000), det = {};
  for (const c of SHARDS) det[c] = await jfetch(SITE + `d/${c}.json` + q, {}, 60000);
  return { core, W, det, src: 'site' };
}
async function loadState() {
  const repo = await readRepo();
  if (MOCK) return repo;
  try {
    const head = await jfetch(SITE + 'core.json?nc=' + Date.now());
    if (head.snap && head.seed === repo.core.seed && head.snap.block > repo.core.snap.block) { const s = await readSite(); log('state: live site, block', s.core.snap.block); return s; }
  } catch (e) { log('site state unavailable:', e.message); }
  log('state: repo, block', repo.core.snap.block);
  return repo;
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
          if (v > 0) kept.push({ k, bn: parseInt(l.blockNumber, 16), li: parseInt(l.logIndex, 16), f, t, v });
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
  const rec = (a, k) => { const sh = det[a[2]]; sh[a] ??= {}; sh[a][k] ??= { recent: [], cp: [] }; return sh[a][k]; };
  for (const x of kept) {
    const { k, f, t, v } = x, ts = tsOf(x.bn), tm = fmtTs(ts), day = Math.floor(ts / 86400), tok = T[k];
    // daily group flows (core addresses only)
    const cf = CORE.has(f), ct = CORE.has(t);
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
    tok.cats = cats; tok.supply = sup;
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

async function ensureDecimals(core) {
  const TK = Object.keys(core.tokens).filter(k => core.tokens[k].dec == null); if (!TK.length) return;
  const res = await chain.multicall(TK.map(k => ({ to: core.tokens[k].ca, data: '0x313ce567' })));
  TK.forEach((k, i) => { if (res[i] == null) throw new Error('decimals ' + k); core.tokens[k].dec = Number(BigInt(res[i])); });
}

async function writeSite(S) {
  const w = (f, o) => fs.writeFile(path.join(OUT, f), typeof o === 'string' ? o : JSON.stringify(o));
  await fs.rm(OUT, { recursive: true, force: true }); await fs.mkdir(path.join(OUT, 'd'), { recursive: true });
  let html = await fs.readFile('index.html', 'utf8');
  html = html.replace(/const BUILD='\d*';/, `const BUILD='${Math.floor(Date.now() / 1000)}';`);
  await w('index.html', html); await w('404.html', html);
  for (const f of ['robots.txt', 'CNAME', '.nojekyll']) { try { await fs.copyFile(f, path.join(OUT, f)); } catch (e) { } }
  await w('core.json', S.core); await w('wallets.json', S.W);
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
  chain.multicall = async calls => calls.map(c => {
    if (c.data.startsWith('0x313ce567')) return '0x' + pad(18);
    const k = ks.find(x => T[x].ca.toLowerCase() === c.to.toLowerCase()), a = '0x' + c.data.slice(34), r = W[a] && W[a].toks[k];
    const v = r ? r.amt : 1; return '0x' + (BigInt(Math.round(v * 1000)) * 10n ** BigInt(T[k].dec - 3)).toString(16).padStart(64, '0');
  });
}

// ---------- main ----------
const S = await loadState();
const n0 = { nW: Object.keys(S.W.wallets).length, nT: Object.keys(S.core.tokens).length };
let info = null, failed = null;
try {
  if (MOCK) { for (const t of Object.values(S.core.tokens)) t.dec ??= 18; useMock(S); }
  await ensureDecimals(S.core);
  const backup = JSON.stringify({ core: S.core, W: S.W, det: S.det });
  try { info = await update(S); validate(S, n0); }
  catch (e) { Object.assign(S, JSON.parse(backup)); throw e; }
} catch (e) { failed = e; log('UPDATE FAILED:', e.stack || e.message); }
if (failed && process.env.GITHUB_EVENT_NAME !== 'push') { process.exitCode = 1; }
else {
  await writeSite(S);
  const line = failed ? `Данные не обновлены (${failed.message}), сайт собран на прежнем снимке ${S.core.snap.block}.` : `Снимок ${S.core.snap.block} (${new Date(S.core.snap.ts * 1000).toISOString().slice(0, 16)} UTC), блоки ${info.from}–${info.to}, переводов ${info.logs}, учтено ${info.kept}.`;
  log(line);
  if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, line + '\n');
}
