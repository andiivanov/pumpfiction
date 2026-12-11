// History of the group's position in one token: balances of the group wallets at ~90 past blocks (archive calls),
// then every jump is narrowed to its block and the transfer behind it is read from the logs.
const CA = (process.env.ARG || '0x444045b0ee1ee319a660a5e3d604ca0ffa35acaa').toLowerCase(), CG = process.env.CGID || 'bitway';
const ARCH = ['https://bsc.api.pocket.network', 'https://public-bsc.nownodes.io', 'https://bsc.drpc.org'], TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const sleep = ms => new Promise(r => setTimeout(r, ms)), hex = n => '0x' + n.toString(16); let ri = 0;
async function rpc(method, params, tries = 14) { let err; for (let i = 0; i < tries; i++) { const u = ARCH[ri++ % ARCH.length]; try { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(25000) }); const j = await r.json(); if (j.error) throw new Error(j.error.message); if (j.result == null) throw new Error('null'); return j.result; } catch (e) { err = e; await sleep(400 + 500 * i); } } throw err; }
const j = async u => { for (let i = 0; i < 3; i++) { try { const r = await fetch(u, { signal: AbortSignal.timeout(40000) }); if (r.ok) return await r.json(); } catch (e) { } await sleep(2000); } return null; };
const core = await j('https://pumpfiction.cc/core.json?' + Date.now()), Wf = await j('https://pumpfiction.cc/wallets.json?' + Date.now()), W = (Wf && Wf.wallets) || {};
const G = Object.fromEntries(Object.entries({ ...(core.groupAddr || {}), ...(core.extra || {}) }).map(([a, n]) => [a.toLowerCase(), n]));
const lab = a => G[a] ? 'ГРУППА: ' + G[a] : (W[a] && W[a].l) || '';
const balAt = async (a, b) => { try { return Number(BigInt(await rpc('eth_call', [{ to: CA, data: '0x70a08231' + a.slice(2).padStart(64, '0') }, hex(b)]))) / 1e18; } catch (e) { return null; } };
const ts = async b => { for (let i = 0; i < 6; i++) for (const u of ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.bnbchain.org']) { try { const r = await (await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber', params: [hex(b), false] }), signal: AbortSignal.timeout(20000) })).json(); if (r.result) return parseInt(r.result.timestamp, 16); } catch (e) { } } return parseInt((await rpc('eth_getBlockByNumber', [hex(b), false])).timestamp, 16); };
const head = parseInt(await rpc('eth_blockNumber', []), 16) - 20;
// wallets that hold the token now
const now = {}; for (const a of Object.keys(G)) { const v = await balAt(a, head); if (v > 1e6) now[a] = v; }
const WAL = Object.keys(now); console.log('wallets', WAL.map(a => G[a] + ' ' + Math.round(now[a])).join('; '));
// first block where the token contract exists (bisect on code)
let lo = 1, hi = head; while (hi - lo > 2000) { const m = (lo + hi) >> 1; let c; try { c = await rpc('eth_getCode', [CA, hex(m)]); } catch (e) { c = '0x'; } if (c && c.length > 2) hi = m; else lo = m; }
const b0 = hi, t0 = await ts(b0); console.log('deployed about', b0, new Date(t0 * 1000).toISOString());
const N = 70, pts = []; for (let i = 0; i <= N; i++) pts.push(Math.round(b0 + (head - b0) * i / N));
const S = []; let qi = 0; await Promise.all([...Array(2)].map(async () => { while (qi < pts.length) { const i = qi++, b = pts[i]; const row = { b, t: await ts(b), v: {} }; for (const a of WAL) row.v[a] = await balAt(a, b); S[i] = row; } }));
console.log('samples', S.length);
// jumps: narrow to the block, read the transfer
const jumps = [];
for (const a of WAL) for (let i = 1; i < S.length; i++) { const x = S[i - 1].v[a], y = S[i].v[a]; if (x == null || y == null || Math.abs(y - x) < 2e6) continue; jumps.push({ a, i, d: y - x }); }
jumps.sort((p, q) => Math.abs(q.d) - Math.abs(p.d)); const J = [];
for (const u of jumps.slice(0, 14)) { let l = S[u.i - 1].b, h = S[u.i].b; const base = S[u.i - 1].v[u.a];
  while (h - l > 1) { const m = (l + h) >> 1, v = await balAt(u.a, m); if (v == null) break; if (Math.abs(v - base) > Math.abs(u.d) * 0.02) h = m; else l = m; }
  let tr = []; try { const L = await rpc('eth_getLogs', [{ fromBlock: hex(h), toBlock: hex(h), address: CA, topics: [TOPIC] }]); tr = L.map(x => ({ f: '0x' + x.topics[1].slice(26), t: '0x' + x.topics[2].slice(26), v: Number(BigInt(x.data)) / 1e18, tx: x.transactionHash })).filter(x => x.f === u.a || x.t === u.a); } catch (e) { }
  J.push({ w: G[u.a], d: Math.round(u.d), block: h, ts: await ts(h), tr: tr.map(x => [x.f === u.a ? 'out' : 'in', Math.round(x.v), x.f === u.a ? x.t : x.f, lab(x.f === u.a ? x.t : x.f), x.tx]) }); }
const mc = await j(`https://api.coingecko.com/api/v3/coins/${CG}/market_chart?vs_currency=usd&days=365&interval=daily`); const P = (mc && mc.prices) || [];
const pAt = t => { let b = null; for (const [ms, p] of P) if (ms / 1000 <= t + 43200) b = p; return b; };
const sup = Number(BigInt(await rpc('eth_call', [{ to: CA, data: '0x18160ddd' }, hex(head)]))) / 1e18;
console.log('RESULT ' + JSON.stringify({ sup, b0, t0, wal: WAL.map(a => G[a]), S: S.map(r => [r.t, ...WAL.map(a => r.v[a] == null ? null : Math.round(r.v[a] / 1e4) / 100), pAt(r.t)]), J: J.sort((a, b) => a.ts - b.ts), px: P.filter((_, i) => i % 7 === 0 || i > P.length - 15).map(([ms, p]) => [Math.round(ms / 1000), +p.toPrecision(4)]), vol: ((mc && mc.total_volumes) || []).filter((_, i, A) => i > A.length - 15).map(([ms, v]) => [Math.round(ms / 1000), Math.round(v / 1e6)]) }));
