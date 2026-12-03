// Pump Fiction: holder snapshot for tokens added without holder data ("lite" tokens).
// BscScan holder lists are not used. Candidates are every wallet the platform already knows (all tokens, ~4 700),
// the 16 group addresses and every address that moved the token during the last SCAN_DAYS days.
// Balances of all candidates are read at the latest block; the top 200 become the token's holders.
// Transfers in the scan window give per-wallet recent transfers, top counterparties, exchanges with the group and
// holder-to-holder links. Output: tools/holders/<SYMBOL>.json, imported by update.mjs on its next run.
import fs from 'node:fs/promises';
import { execSync } from 'node:child_process';

const SITE = process.env.SITE || 'https://pumpfiction.cc/';
const DAYS = +(process.env.SCAN_DAYS || 3);
const TOP = 200;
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
const core = await jfetch(SITE + 'core.json' + q), W = await jfetch(SITE + 'wallets.json' + q, {}, 180000);
const GN = { ...core.groupAddr, ...(core.extra || {}) };
const want = (process.env.TOKENS ? process.env.TOKENS.split(',') : Object.keys(core.tokens).filter(k => core.tokens[k].lite));
await fs.mkdir(new URL('./holders/', import.meta.url), { recursive: true });
const done = new Set((await fs.readdir(new URL('./holders/', import.meta.url))).map(f => f.replace(/\.json$/, '')));
const todo = want.filter(k => core.tokens[k] && !done.has(k));
log('tokens:', todo.join(', ') || '—');
const universe = [...new Set([...Object.keys(W.wallets), ...Object.keys(GN)].map(a => a.toLowerCase()))];
const label = a => (W.wallets[a] && W.wallets[a].l) || '';
const head = parseInt(await rpc('calls', 'eth_blockNumber', []), 16) - 20;
const headTs = parseInt((await rpc('calls', 'eth_getBlockByNumber', [hex(head), false])).timestamp, 16);
const from = head - Math.round(DAYS * 86400 / 0.45);
const pts = [[from, null], [head, headTs]]; pts[0][1] = parseInt((await rpc('calls', 'eth_getBlockByNumber', [hex(from), false])).timestamp, 16);
const tsOf = bn => Math.round(pts[0][1] + (bn - from) * (headTs - pts[0][1]) / (head - from));
const fmt = ts => { const d = new Date(ts * 1000), z = n => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}-${z(d.getUTCMonth() + 1)}-${z(d.getUTCDate())} ${d.getUTCHours()}:${z(d.getUTCMinutes())}:${z(d.getUTCSeconds())}`; };

// commit each finished token right away, so the next update can import it; serialized to avoid git races
let gitQ = Promise.resolve();
function publish(k) {
  gitQ = gitQ.then(() => { try {
    execSync(`git add tools/holders/${k}.json && git commit -q -m "Holder snapshot: ${k}" && for i in 1 2 3 4; do git pull --rebase -q origin main && git push -q origin HEAD:main && break; sleep 4; done`, { stdio: 'inherit', shell: '/bin/bash' });
    execSync('gh workflow run update.yml --ref main', { stdio: 'inherit' });
  } catch (e) { log('publish ' + k + ': ' + e.message); } });
}
const START = Date.now(), BUDGET = +(process.env.BUDGET_MIN || 120) * 60000;
await pool(todo, 3, async k => {
  if (Date.now() - START > BUDGET) { log(k + ': skipped, time budget used'); await fs.writeFile('/tmp/holders_more', '1'); return; }
  const t = core.tokens[k], ca = t.ca, dec = t.dec ?? 18, t0 = Date.now(), tm = {};
  // 1. transfers in the scan window
  const ranges = []; for (let a = from; a <= head; a += 5000) ranges.push([a, Math.min(head, a + 4999)]);
  const X = [];
  await pool(ranges, 8, async ([a, b]) => {
    for (const l of await logs(ca, a, b)) {
      if (!l.topics || l.topics.length < 3) continue;
      const v = Number(BigInt(l.data === '0x' ? '0x0' : l.data.slice(0, 66))) / 10 ** dec; if (!(v > 0)) continue;
      X.push([parseInt(l.blockNumber, 16), parseInt(l.logIndex, 16), '0x' + l.topics[1].slice(26), '0x' + l.topics[2].slice(26), v]);
    }
  });
  X.sort((p, r) => p[0] - r[0] || p[1] - r[1]); tm.logs = Date.now() - t0; const tb = Date.now();
  // 2. balances of all candidates
  const cand = [...new Set([...universe, ...X.flatMap(x => [x[2], x[3]])])].filter(a => a !== '0x0000000000000000000000000000000000000000' && a !== '0x000000000000000000000000000000000000dead');
  const res = []; const chunks = []; for (let i = 0; i < cand.length; i += 3000) chunks.push([i, cand.slice(i, i + 3000)]);
  await pool(chunks, 4, async ([i, part]) => { const r = await multicall(part.map(a => ({ to: ca, data: '0x70a08231' + a.slice(2).padStart(64, '0') }))); r.forEach((v, j) => res[i + j] = v); });
  const bal = cand.map((a, i) => [a, res[i] == null ? 0 : Number(BigInt(res[i])) / 10 ** dec]).filter(x => x[1] > 0).sort((p, r) => r[1] - p[1]);
  tm.bal = Date.now() - tb;
  const top = bal.slice(0, TOP), inTop = new Map(top.map((x, i) => [x[0], i]));
  // 3. contracts among unlabeled top holders
  const isC = {}; const tl = Date.now();
  const need = top.filter(([a]) => !label(a) && !GN[a]).map(x => x[0]);
  for (let i = 0; i < need.length; i += 40) {
    const part = need.slice(i, i + 40);
    try { const r = await jfetch(CALLS[0], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(part.map((a, j) => ({ jsonrpc: '2.0', id: j, method: 'eth_getCode', params: [a, 'latest'] }))) }, 30000);
      if (Array.isArray(r)) for (const x of r) if (x && typeof x.result === 'string') isC[part[x.id]] = x.result.length > 2; } catch (e) { }
  }
  tm.code = Date.now() - tl;
  const cat = a => GN[a] ? 'group' : (label(a) && DEX.test(label(a))) ? 'dex' : (label(a) && EX.test(label(a))) ? 'cex' : 'other';
  // 4. per-holder activity in the window
  const act = {}, edges = new Map();
  for (const [bn, , f, to, v] of X) {
    const tm = fmt(tsOf(bn));
    for (const [a, o, inc] of [[f, to, false], [to, f, true]]) {
      if (!inTop.has(a)) continue;
      const r = act[a] ??= { n: 0, recent: [], cp: new Map(), gf: {} };
      r.n++; r.recent.push([tm.slice(0, 10), f, to, +v.toPrecision(10)]);
      const c = r.cp.get(o) || [o, 0, 0, label(o), GN[o] || '']; c[1]++; c[2] = r2(c[2] + v); r.cp.set(o, c);
      if (GN[o] && !GN[a]) { const g = r.gf[GN[o]] ??= { inn: 0, out: 0, n: 0, first: tm, last: tm }; g.n++; if (inc) g.inn = r2(g.inn + v); else g.out = r2(g.out + v); g.last = tm; }
      if (!inc && inTop.has(o) && !['cex', 'dex'].includes(cat(o)) && !['cex', 'dex'].includes(cat(a))) {
        const [p, s] = a < o ? [a, o] : [o, a], key = p + '|' + s; const e = edges.get(key) || { t: k, a: p, b: s, n: 0, amt: 0, first: tm, last: tm };
        e.n++; e.amt = r2(e.amt + v); e.last = tm; edges.set(key, e);
      }
    }
  }
  const tot = top.reduce((s, x) => s + x[1], 0) || 1;
  const holders = top.map(([a, amt], i) => {
    const r = act[a];
    return { a, r: i + 1, amt: r2(amt), pct: amt / tot * 100, l: label(a), isC: !!isC[a], cat: cat(a), ntx: r ? r.n : 0, gf: r ? r.gf : {},
      recent: r ? r.recent.slice(-12).reverse() : [], cp: r ? [...r.cp.values()].sort((p, s) => s[2] - p[2]).slice(0, 6) : [] };
  });
  const out = { k, ca, ts: headTs, block: head, scanDays: DAYS, transfers: X.length, candidates: cand.length, nonzero: bal.length, holders, edges: [...edges.values()] };
  await fs.writeFile(new URL(`./holders/${k}.json`, import.meta.url), JSON.stringify(out));
  if (process.env.CI) publish(k);
  log(`${k}: transfers ${X.length}, candidates ${cand.length}, nonzero ${bal.length}, top-200 share of BNB Chain supply ${t.bsc ? (tot / t.bsc * 100).toFixed(1) + '%' : '?'}, ${(Date.now() - t0) / 1000 | 0}s (logs ${tm.logs / 1000 | 0}s, balances ${tm.bal / 1000 | 0}s, code ${tm.code / 1000 | 0}s)`);
});
await gitQ;
