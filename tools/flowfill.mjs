// Daily net flow of the group in one token before the platform started tracking it, from archive balances at day ends.
// Net change of the whole cluster per day (internal moves cancel out); a rise on the custody wallet counts as a package.
const K = process.env.ARG || 'BTW';
const ARCH = ['https://bsc.api.pocket.network', 'https://bsc.drpc.org'], sleep = ms => new Promise(r => setTimeout(r, ms)), hex = n => '0x' + n.toString(16); let ri = 0;
async function rpc(method, params, tries = 14) { let err; for (let i = 0; i < tries; i++) { const u = ARCH[ri++ % ARCH.length]; try { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(25000) }); const j = await r.json(); if (j.error) throw new Error(j.error.message); if (j.result == null) throw new Error('null'); return j.result; } catch (e) { err = e; await sleep(400 + 500 * i); } } throw err; }
const pub = async (method, params) => { for (let i = 0; i < 6; i++) for (const u of ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.bnbchain.org']) { try { const r = await (await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20000) })).json(); if (r.result) return r.result; } catch (e) { } } throw new Error('pub'); };
const j = async u => { for (let i = 0; i < 3; i++) { try { const r = await fetch(u, { signal: AbortSignal.timeout(40000) }); if (r.ok) return await r.json(); } catch (e) { } await sleep(2000); } return null; };
const core = await j('https://pumpfiction.cc/core.json?' + Date.now()), t = core.tokens[K], CA = t.ca.toLowerCase();
const GA = Object.fromEntries(Object.entries({ ...(core.groupAddr || {}), ...(core.extra || {}) }).map(([a, n]) => [a.toLowerCase(), n]));
const dS = Math.round(Date.parse(t.series.d0 + 'T00:00:00Z') / 864e5), d1 = Math.floor((t.added || Date.now() / 1000) / 86400) - 9;   // fill days dS .. d1-1 (tracking with backfill starts at d1)
const head = parseInt(await pub('eth_blockNumber', []), 16) - 20, bts = async b => parseInt((await pub('eth_getBlockByNumber', [hex(b), false])).timestamp, 16);
const blockAt = async ts => { let lo = 60000000, hi = head; while (hi - lo > 40) { const m = (lo + hi) >> 1; if (await bts(m) < ts) lo = m; else hi = m; } return hi; };
const bal = async (w, b) => Number(BigInt(await rpc('eth_call', [{ to: CA, data: '0x70a08231' + w.slice(2).padStart(64, '0') }, hex(b)]))) / 1e18;
const nowB = {}; for (const w of Object.keys(GA)) nowB[w] = await bal(w, head);
const WAL = Object.keys(GA).filter(w => nowB[w] > 1e5 || /Бот|комисс/i.test(GA[w])), CUST = Object.keys(GA).find(w => /Кастоди/i.test(GA[w]));
console.log('days', dS, d1, d1 - dS, 'wallets', WAL.map(w => GA[w]).join(', '));
const days = []; for (let d = dS - 1; d < d1; d++) days.push(d);                                  // balances at the END of each day
const R = new Array(days.length); let qi = 0;
await Promise.all([...Array(2)].map(async () => { while (qi < days.length) { const n = qi++, b = await blockAt((days[n] + 1) * 86400); const v = {}; try { for (const w of WAL) v[w] = await bal(w, b); R[n] = v; } catch (e) { R[n] = null; } } }));
const r = [], tot = v => WAL.reduce((s, w) => s + v[w], 0); let miss = 0;
for (let n = 1; n < days.length; n++) { const a = R[n - 1], b = R[n]; if (!a || !b) { r.push(0); miss++; continue; } const d = tot(b) - tot(a), dc = CUST ? b[CUST] - a[CUST] : 0; const inn = Math.max(d, 0), out = Math.max(-d, 0), c = Math.max(0, Math.min(dc, inn)); r.push(inn || out ? [Math.round(inn), Math.round(out), 0, Math.round(c)] : 0); }
console.log('RESULT ' + JSON.stringify({ miss, d1, fd0: t.flow.d0, flen: t.flow.r.length, start: R[0] && Math.round(tot(R[0])), end: R[R.length - 1] && Math.round(tot(R[R.length - 1])), fix: { id: `flow-${K}-${new Date().toISOString().slice(0, 10)}`, t: [], note: `${K}: дневной чистый поток кластера за ${t.series.d0} – ${new Date((d1 - 1) * 864e5).toISOString().slice(0, 10)} по архивным балансам на конец дня (изменение общего баланса; рост баланса Кастоди — пакет). Валовые обороты за эти дни не восстановлены.`, flow: { [K]: Object.fromEntries(r.map((v, i) => [dS + i, v]).filter(x => x[1])) } } }));
