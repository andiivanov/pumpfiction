// Pump Fiction: look for new wallets linked to the group cluster.
// 1) all Transfer logs of the platform's tokens where the cluster (16 known addresses) is sender or receiver, last DAYS days;
// 2) counterparties scored by how many tokens, transfers, both directions and USD; contracts, pools, exchanges set aside;
// 3) second hop for the top candidates: where they send tokens (exchanges, back to the cluster, to each other);
// 4) current balances of candidates in every token. Prints one RESULT line.
import fs from 'node:fs/promises';
import { execSync } from 'node:child_process';

const SITE = process.env.SITE || 'https://pumpfiction.cc/';
const DAYS = +(process.env.SCAN_DAYS || 7);
const LOGS = (process.env.LOG_RPCS || 'https://bsc.api.pocket.network,https://public-bsc.nownodes.io').split(',');
const CALLS = (process.env.RPCS || 'https://bsc-rpc.publicnode.com,https://bsc.api.pocket.network,https://bsc-dataseed.binance.org/').split(',');
const TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const MULTI = '0xcA11bde05977b3631167028862bE2a173976CA11';
const EX = /Binance(?!: Alpha)|Gate|KuCoin|MEXC|Bitget|OKX|Bybit|Kraken|LBank|Cobo|Bitpanda|Ourbit|HTX|Huobi|Crypto\.com|Bitmart|BingX|Upbit|Aster|Token Hub|Deposit|Hot Wallet|Withdraw/i;
const DEX = /Pancake|Uniswap|Router|Pool|Vault|1inch|Proxy|Alpha|Kyber|LI\.FI|Mayan|Transit|Bridge|Aggregat|Swap|Diamond|Executor|Presail/i;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hex = n => '0x' + n.toString(16), pad = n => n.toString(16).padStart(64, '0');
const r2 = v => Math.round(v * 100) / 100;

async function jfetch(url, opt = {}, ms = 60000) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms);
  try { const r = await fetch(url, { ...opt, signal: c.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } finally { clearTimeout(t); }
}
let li = 0, ci = 0;
async function rpc(pool, method, params, tries = 8) {
  let err;
  for (let i = 0; i < tries; i++) {
    const url = pool === 'logs' ? LOGS[li++ % LOGS.length] : CALLS[ci++ % CALLS.length];
    try {
      const r = await jfetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      if (r.error) throw new Error(JSON.stringify(r.error).slice(0, 160));
      return r.result;
    } catch (e) { err = e; await sleep(300 * (i + 1)); }
  }
  throw new Error(method + ': ' + (err && err.message));
}
async function logs(ca, a, b, depth = 0) {
  try { return await rpc('logs', 'eth_getLogs', [{ fromBlock: hex(a), toBlock: hex(b), address: [ca], topics: [TOPIC] }], 4); }
  catch (e) { if (b > a && depth < 10) { const m = (a + b) >> 1; return (await logs(ca, a, m, depth + 1)).concat(await logs(ca, m + 1, b, depth + 1)); } throw e; }
}
async function multicall(calls) {
  const out = [];
  for (let i = 0; i < calls.length; i += 300) {
    const part = calls.slice(i, i + 300), N = part.length;
    let d = '0x82ad56cb' + pad(32) + pad(N);
    for (let j = 0; j < N; j++) d += pad(N * 32 + j * 192);
    for (const c of part) { const cd = c.data.slice(2); d += c.to.slice(2).toLowerCase().padStart(64, '0') + pad(1) + pad(96) + pad(cd.length / 2) + cd.padEnd(128, '0'); }
    const x = (await rpc('calls', 'eth_call', [{ to: MULTI, data: d }, 'latest'])).slice(2), w = k => x.slice(k * 64, k * 64 + 64);
    for (let j = 0; j < N; j++) { const q = 2 + parseInt(w(2 + j), 16) / 32; out.push(parseInt(w(q), 16) && parseInt(w(q + 2), 16) >= 32 ? '0x' + w(q + 3) : null); }
  }
  return out;
}
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } })); }

const q = '?nc=' + Date.now();
const core = await jfetch(SITE + 'core.json' + q), W = (await jfetch(SITE + 'wallets.json' + q, {}, 180000)).wallets || {};
const GN = { ...core.groupAddr, ...(core.extra || {}) }, G = new Set(Object.keys(GN).map(a => a.toLowerCase()));
const TK = Object.entries(core.tokens).filter(([, t]) => t.ca).map(([k, t]) => ({ k, ca: t.ca.toLowerCase(), price: t.price || 0 }));
const BY = Object.fromEntries(TK.map(t => [t.ca, t]));
const dec = await multicall(TK.map(t => ({ to: t.ca, data: '0x313ce567' })));
TK.forEach((t, i) => t.dec = dec[i] ? parseInt(dec[i], 16) : 18);
const head = parseInt(await rpc('calls', 'eth_blockNumber', []), 16);
const bt = async n => parseInt((await rpc('calls', 'eth_getBlockByNumber', [hex(n), false])).timestamp, 16);
const t1 = await bt(head), t0 = await bt(head - 200000), spb = (t1 - t0) / 200000;
const from = head - Math.ceil(DAYS * 86400 / spb);
log('blocks', from, head, 'sec/block', spb.toFixed(3), 'tokens', TK.length, 'cluster', G.size);
const T = a => '0x' + a.slice(2).padStart(64, '0');
async function glogs(topics, a, b, depth = 0) {
  try { return await rpc('logs', 'eth_getLogs', [{ fromBlock: hex(a), toBlock: hex(b), address: TK.map(t => t.ca), topics }], 4); }
  catch (e) { if (b > a && depth < 12) { const m = (a + b) >> 1; return (await glogs(topics, a, m, depth + 1)).concat(await glogs(topics, m + 1, b, depth + 1)); } throw e; }
}
async function scan(addrs) {
  const L = [], STEP = 5000, ranges = []; for (let a = from; a <= head; a += STEP) ranges.push([a, Math.min(head, a + STEP - 1)]);
  const tp = addrs.map(T);
  await pool(ranges, 6, async ([a, b]) => { for (const topics of [[TOPIC, tp], [TOPIC, null, tp]]) L.push(...await glogs(topics, a, b)); });
  const seen = new Set(), out = [];
  for (const l of L) { const id = l.transactionHash + l.logIndex; if (seen.has(id)) continue; seen.add(id);
    const t = BY[l.address.toLowerCase()]; if (!t) continue;
    const amt = Number(BigInt(l.data === '0x' ? 0 : l.data)) / 10 ** t.dec;
    out.push({ k: t.k, f: '0x' + l.topics[1].slice(26), to: '0x' + l.topics[2].slice(26), amt, usd: amt * t.price, b: parseInt(l.blockNumber, 16), tx: l.transactionHash }); }
  return out;
}
const lab = a => (W[a] && W[a].l) || '';
const isEx = a => EX.test(lab(a)), isDex = a => DEX.test(lab(a)) || (W[a] && W[a].p && (W[a].p.kind === 'pool' || W[a].p.kind === 'safe'));
const ZERO = '0x0000000000000000000000000000000000000000';

const L1 = await scan([...G]);
log('hop1 transfers', L1.length);
const C = {};
for (const x of L1) {
  const inG = G.has(x.f), outG = G.has(x.to); if (inG && outG) continue;
  const other = inG ? x.to : x.f; if (other === ZERO || BY[other]) continue;
  const c = C[other] ??= { a: other, toks: {}, nIn: 0, nOut: 0, usdIn: 0, usdOut: 0, members: {}, b0: 1e12, b1: 0 };
  // nIn: other -> cluster; nOut: cluster -> other
  if (outG) { c.nIn++; c.usdIn += x.usd; c.members[GN[x.to] || x.to] = 1; } else { c.nOut++; c.usdOut += x.usd; c.members[GN[x.f] || x.f] = 1; }
  c.toks[x.k] = (c.toks[x.k] || 0) + x.usd; c.b0 = Math.min(c.b0, x.b); c.b1 = Math.max(c.b1, x.b);
}
let cand = Object.values(C);
const codes = {}; await pool(cand.map(c => c.a), 8, async a => { try { codes[a] = (await rpc('calls', 'eth_getCode', [a, 'latest'])).length > 2; } catch (e) { codes[a] = null; } });
for (const c of cand) { c.contract = codes[c.a]; c.label = lab(c.a); c.ex = isEx(c.a); c.dex = isDex(c.a); c.known = !!W[c.a]; c.nt = Object.keys(c.toks).length; c.usd = c.usdIn + c.usdOut;
  c.score = (c.nt >= 2 ? 3 * Math.min(c.nt, 5) : 0) + Math.min(c.nIn + c.nOut, 50) / 5 + (c.nIn && c.nOut ? 4 : 0) + Math.log10(1 + c.usd) - (c.contract ? 6 : 0) - (c.ex || c.dex ? 20 : 0); }
cand.sort((a, b) => b.score - a.score);
const top = cand.filter(c => !c.ex && !c.dex && c.contract !== true).slice(0, 40);

// hop 2: where top candidates move tokens
const L2 = top.length ? await scan(top.map(c => c.a)) : [];
const TOPS = new Set(top.map(c => c.a));
for (const c of top) c.h2 = { toEx: {}, fromEx: {}, toCand: {}, fromCand: {}, toCluster: 0, fromCluster: 0, other: 0, usdToEx: 0 };
for (const x of L2) {
  for (const [me, other, dir] of [[x.f, x.to, 'out'], [x.to, x.f, 'in']]) {
    if (!TOPS.has(me)) continue; const h = top.find(c => c.a === me).h2;
    if (G.has(other)) dir === 'out' ? h.toCluster++ : h.fromCluster++;
    else if (isEx(other)) { const l = lab(other).slice(0, 30); if (dir === 'out') { h.toEx[l] = (h.toEx[l] || 0) + 1; h.usdToEx += x.usd; } else h.fromEx[l] = (h.fromEx[l] || 0) + 1; }
    else if (TOPS.has(other) && other !== me) (dir === 'out' ? h.toCand : h.fromCand)[other] = 1;
    else h.other++;
  }
}
// balances now
const calls = []; for (const c of top) for (const t of TK) calls.push({ to: t.ca, data: '0x70a08231' + c.a.slice(2).padStart(64, '0') });
const bal = await multicall(calls); let i = 0;
for (const c of top) { c.hold = {}; c.holdUsd = 0; for (const t of TK) { const v = bal[i++]; const n = v ? Number(BigInt(v)) / 10 ** t.dec : 0; if (n * t.price > 500) { c.hold[t.k] = Math.round(n * t.price); c.holdUsd += n * t.price; } } }
const sec = b => Math.round(t1 - (head - b) * spb);
const R = top.map(c => ({ a: c.a, label: c.label, known: c.known, nt: c.nt, toks: Object.fromEntries(Object.entries(c.toks).map(([k, v]) => [k, Math.round(v)])), nIn: c.nIn, nOut: c.nOut, usdIn: Math.round(c.usdIn), usdOut: Math.round(c.usdOut), members: Object.keys(c.members), first: sec(c.b0), last: sec(c.b1), score: +c.score.toFixed(1),
  h2: { ...c.h2, toCand: Object.keys(c.h2.toCand), fromCand: Object.keys(c.h2.fromCand), usdToEx: Math.round(c.h2.usdToEx) }, hold: c.hold, holdUsd: Math.round(c.holdUsd) }));
const exSum = {}; for (const c of cand.filter(c => c.ex)) exSum[c.label.slice(0, 30)] = { nIn: c.nIn, nOut: c.nOut, usdIn: Math.round(c.usdIn), usdOut: Math.round(c.usdOut) };
console.log('RESULT ' + JSON.stringify({ days: DAYS, t0: sec(from), t1, hop1: L1.length, nCp: cand.length, top: R, exchanges: exSum }));
