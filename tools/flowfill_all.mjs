// Daily net flow of the group for every token added after the first analysis, for the days before tracking began.
// One archive multicall per day: balances of all group wallets in all those tokens at the end of the day.
const ARCH = ['https://bsc.api.pocket.network', 'https://bsc.drpc.org'], MULTI = '0xcA11bde05977b3631167028862bE2a173976CA11';
const sleep = ms => new Promise(r => setTimeout(r, ms)), hex = n => '0x' + n.toString(16), pad = n => n.toString(16).padStart(64, '0'); let ri = 0;
async function rpc(method, params, tries = 14) { let err; for (let i = 0; i < tries; i++) { const u = ARCH[ri++ % ARCH.length]; try { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(40000) }); const j = await r.json(); if (j.error) throw new Error(j.error.message); if (j.result == null) throw new Error('null'); return j.result; } catch (e) { err = e; await sleep(400 + 500 * i); } } throw err; }
const pub = async (method, params) => { for (let i = 0; i < 6; i++) for (const u of ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.bnbchain.org']) { try { const r = await (await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20000) })).json(); if (r.result) return r.result; } catch (e) { } } throw new Error('pub'); };
const j = async u => { for (let i = 0; i < 3; i++) { try { const r = await fetch(u, { signal: AbortSignal.timeout(40000) }); if (r.ok) return await r.json(); } catch (e) { } await sleep(2000); } return null; };
async function multiAt(calls, block) { const out = [];
  for (let i = 0; i < calls.length; i += 250) { const part = calls.slice(i, i + 250), N = part.length; let d = '0x82ad56cb' + pad(32) + pad(N);
    for (let k = 0; k < N; k++) d += pad(N * 32 + k * 192);
    for (const c of part) { const cd = c.data.slice(2); d += c.to.slice(2).toLowerCase().padStart(64, '0') + pad(1) + pad(96) + pad(cd.length / 2) + cd.padEnd(128, '0'); }
    const x = (await rpc('eth_call', [{ to: MULTI, data: d }, hex(block)])).slice(2), w = k => x.slice(k * 64, k * 64 + 64);
    for (let k = 0; k < N; k++) { const q = 2 + parseInt(w(2 + k), 16) / 32; out.push(parseInt(w(q), 16) && parseInt(w(q + 2), 16) >= 32 ? '0x' + w(q + 3) : null); } }
  return out; }
const core = await j('https://pumpfiction.cc/core.json?' + Date.now());
const GA = Object.fromEntries(Object.entries({ ...(core.groupAddr || {}), ...(core.extra || {}) }).map(([a, n]) => [a.toLowerCase(), n])), WAL = Object.keys(GA), CUST = WAL.find(w => /Кастоди/i.test(GA[w]));
const SKIP = new Set((process.env.ARG || 'BTW,STRN').split(','));
const TK = Object.entries(core.tokens).filter(([k, t]) => t.added && t.series && t.series.d0 && t.flow && !SKIP.has(k)).map(([k, t]) => ({ k, ca: t.ca.toLowerCase(), dS: Math.round(Date.parse(t.series.d0 + 'T00:00:00Z') / 864e5), d1: Math.floor(t.added / 86400), dS0: Math.floor(t.added / 86400) - 9 })).filter(t => t.d1 > t.dS);
const dec = await multiAt(TK.map(t => ({ to: t.ca, data: '0x313ce567' })), parseInt(await pub('eth_blockNumber', []), 16) - 20); TK.forEach((t, i) => t.dec = dec[i] ? parseInt(dec[i], 16) : 18);
const head = parseInt(await pub('eth_blockNumber', []), 16) - 20, bts = async b => parseInt((await pub('eth_getBlockByNumber', [hex(b), false])).timestamp, 16);
const blockAt = async ts => { let lo = 60000000, hi = head; while (hi - lo > 40) { const m = (lo + hi) >> 1; if (await bts(m) < ts) lo = m; else hi = m; } return hi; };
const dMin = Math.min(...TK.map(t => t.dS)) - 1, dMax = Math.max(...TK.map(t => t.d1)) - 1, days = []; for (let d = dMin; d <= dMax; d++) days.push(d);
console.log('tokens', TK.length, TK.map(t => t.k).join(','), 'days', days.length, 'wallets', WAL.length);
const calls = []; for (const t of TK) for (const w of WAL) calls.push({ to: t.ca, data: '0x70a08231' + w.slice(2).padStart(64, '0') });
const R = new Array(days.length); let qi = 0, bad = 0;
await Promise.all([...Array(3)].map(async () => { while (qi < days.length) { const n = qi++; try { const b = await blockAt((days[n] + 1) * 86400); R[n] = await multiAt(calls, b); } catch (e) { R[n] = null; bad++; } } }));
console.log('done days', days.length - bad, 'bad', bad);
const flow = {}, sum = {};
TK.forEach((t, ti) => { const val = (n, wi) => { const v = R[n] && R[n][ti * WAL.length + wi]; return v ? Number(BigInt(v)) / 10 ** t.dec : (R[n] ? 0 : null); }; const tot = n => R[n] ? WAL.reduce((s, _, wi) => s + val(n, wi), 0) : null, ci = WAL.indexOf(CUST); const o = {}; let nIn = 0, nOut = 0;
  for (let d = (process.env.HOURS === 'gap' ? t.dS0 : t.dS); d < t.d1; d++) { const n = d - dMin, a = tot(n - 1), b = tot(n); if (a == null || b == null) continue; const dd = b - a, dc = ci >= 0 ? val(n, ci) - val(n - 1, ci) : 0, inn = Math.max(dd, 0), out = Math.max(-dd, 0), c = Math.max(0, Math.min(dc, inn)); if (inn > 0 || out > 0) { o[d] = [+inn.toPrecision(9), +out.toPrecision(9), 0, +c.toPrecision(9)]; nIn += inn; nOut += out; } }
  if (Object.keys(o).length) flow[t.k] = o; sum[t.k] = [Object.keys(o).length, Math.round(tot(t.dS - 1 - dMin) || 0), Math.round(tot(t.d1 - 1 - dMin) || 0), Math.round(nIn), Math.round(nOut)]; });
console.log('RESULT ' + JSON.stringify({ sum, bad, fix: { id: `flow-lite-${new Date().toISOString().slice(0, 10)}${process.env.HOURS === 'gap' ? '-gap' : ''}`, t: [], note: `Дневной чистый поток кластера по ${TK.length} токенам, добавленным после первого анализа, за дни до начала отслеживания — по архивным балансам адресов группы на конец дня (изменение общего баланса; рост баланса Кастоди — пакет). Валовые обороты за эти дни не восстановлены.`, flow } }));
