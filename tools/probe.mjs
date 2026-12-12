import { fetchDeriv } from './deriv.mjs';
const c = await (await fetch('https://pumpfiction.cc/core.json?' + Date.now())).json(), s = await (await fetch('https://pumpfiction.cc/sig/scores.json?' + Date.now())).json();
const T = Object.keys(c.tokens).map(k => ({ k, p: c.tokens[k].price })), bin = Object.fromEntries(T.map(t => [t.k, (s.assets[t.k] || {}).oi]));
const cg = async p => (await fetch('https://api.coingecko.com/api/v3' + p, { signal: AbortSignal.timeout(30000) })).json();
const t0 = Date.now(), r = await fetchDeriv(T, { cg, binance: bin });
const pick = ['EVAA', 'BTW', 'RIVER', 'STRN', 'JCT', 'Q'];
console.log('RESULT ' + JSON.stringify({ ms: Date.now() - t0, ok: r.ok, gN: r.gN, aN: r.aN, cover: Object.fromEntries(['Binance', 'Bybit', 'OKX', 'Gate', 'Bitget', 'MEXC', 'Aster'].map(e => [e, T.filter(t => r.by[t.k].x[e]).length])), sample: Object.fromEntries(pick.map(k => [k, r.by[k]])) }));
