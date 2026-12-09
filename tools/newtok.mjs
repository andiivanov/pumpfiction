// One-off look at a new token: full holder table from Transfer logs, group wallets, exchange flows.
const CA = (process.env.CA || '0x72934CD27C70F69C55371EE5C744b27A758882E2').toLowerCase(), DAYS = +(process.env.HOURS || 30);
const RPCS = ['https://ethereum-rpc.publicnode.com', 'https://eth.llamarpc.com', 'https://rpc.ankr.com/eth', 'https://eth.drpc.org'];
const sleep = ms => new Promise(r => setTimeout(r, ms)); let rid = 0;
async function rpc(method, params, tries = 5) { let err; for (let i = 0; i < tries; i++) for (const u of RPCS) { try { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method, params }), signal: AbortSignal.timeout(25000) }); const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result; } catch (e) { err = e; } await sleep(400); } throw err; }
const hex = n => '0x' + n.toString(16), TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const j = async u => { try { return await (await fetch(u, { signal: AbortSignal.timeout(60000) })).json(); } catch (e) { return null; } };
const core = await j('https://pumpfiction.cc/core.json?' + Date.now()), Wf = await j('https://pumpfiction.cc/wallets.json?' + Date.now());
const W = (Wf && Wf.wallets) || {}, G = { ...(core.groupAddr || {}), ...(core.extra || {}) }; const GL = Object.fromEntries(Object.entries(G).map(([a, n]) => [a.toLowerCase(), n]));
const lab = a => GL[a] ? 'ГРУППА: ' + GL[a] : (W[a] && W[a].l) || '';
const call = async (data, to = CA) => rpc('eth_call', [{ to, data }, 'latest']);
const dec = parseInt(await call('0x313ce567'), 16), supply = Number(BigInt(await call('0x18160ddd'))) / 10 ** dec;
const head = parseInt(await rpc('eth_blockNumber', []), 16), from0 = head - Math.ceil(DAYS * 86400 / 12);
async function logs(a, b, d = 0) { try { return await rpc('eth_getLogs', [{ fromBlock: hex(a), toBlock: hex(b), address: CA, topics: [TOPIC] }], 2); } catch (e) { if (b > a && d < 14) { const m = (a + b) >> 1; return (await logs(a, m, d + 1)).concat(await logs(m + 1, b, d + 1)); } throw e; } }
console.log('start', dec, supply, head, from0);
const R = []; for (let a = from0; a <= head; a += 5000) R.push([a, Math.min(head, a + 4999)]);
let L = [], qi = 0; const parts = new Array(R.length);
await Promise.all([...Array(5)].map(async () => { while (qi < R.length) { const i = qi++; parts[i] = await logs(R[i][0], R[i][1]); if (i % 10 === 0) console.log('chunk', i, R.length, parts[i].length); } }));
L = parts.flat(); console.log('logs', L.length);
const bal = {}, X = [];
for (const l of L) { const f = '0x' + l.topics[1].slice(26), t = '0x' + l.topics[2].slice(26), v = Number(BigInt(l.data === '0x' ? 0 : l.data)) / 10 ** dec, b = parseInt(l.blockNumber, 16); bal[f] = (bal[f] || 0) - v; bal[t] = (bal[t] || 0) + v; X.push({ f, t, v, b }); }
const ZERO = '0x' + '0'.repeat(40), minted = -(bal[ZERO] || 0); delete bal[ZERO];
const hold = Object.entries(bal).filter(([, v]) => v > 1e-6).sort((a, b) => b[1] - a[1]);
const top = hold.slice(0, 40); const codes = {}; console.log('holders', hold.length); for (const [a] of top) { try { codes[a] = (await rpc('eth_getCode', [a, 'latest'])).length > 2; } catch (e) { codes[a] = null; } }
// verify top balances on-chain
const real = {}; for (const [a] of top.slice(0, 40)) { try { real[a] = Number(BigInt(await call('0x70a08231' + a.slice(2).padStart(64, '0')))) / 10 ** dec; } catch (e) { } }
const gb = {}; await Promise.all(Object.keys(GL).map(async a => { try { const v = Number(BigInt(await call('0x70a08231' + a.slice(2).padStart(64, '0')))) / 10 ** dec; if (v > 0) gb[GL[a]] = v; } catch (e) { } }));
const gx = X.filter(x => GL[x.f] || GL[x.t]).map(x => ({ ...x, fl: lab(x.f), tl: lab(x.t) }));
const big = X.slice().sort((a, b) => b.v - a.v).slice(0, 40).map(x => ({ f: x.f, fl: lab(x.f), t: x.t, tl: lab(x.t), v: Math.round(x.v), b: x.b }));
const exIn = {}, exOut = {}; for (const x of X) { const tl = lab(x.t), fl = lab(x.f); if (/Binance|Gate|KuCoin|OKX|Bybit|MEXC|Bitget|HTX|Bithumb|Upbit|Coinbase/i.test(tl)) exIn[tl.slice(0, 28)] = (exIn[tl.slice(0, 28)] || 0) + x.v; if (/Binance|Gate|KuCoin|OKX|Bybit|MEXC|Bitget|HTX|Bithumb|Upbit|Coinbase/i.test(fl)) exOut[fl.slice(0, 28)] = (exOut[fl.slice(0, 28)] || 0) + x.v; }
const bscCode = await (async () => { try { const r = await fetch('https://bsc-rpc.publicnode.com', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getCode', params: [CA, 'latest'] }) }); return ((await r.json()).result || '').length > 2; } catch (e) { return null; } })();
const cgc = await j('https://api.coingecko.com/api/v3/coins/saturn?localization=false&tickers=true&community_data=false&developer_data=false');
const drv = await j('https://api.coingecko.com/api/v3/derivatives/exchanges/binance_futures?include_tickers=unexpired');
const perp = ((drv && drv.tickers) || []).find(x => /^STRNUSDT/.test(x.symbol));
const blk = async n => parseInt((await rpc('eth_getBlockByNumber', [hex(n), false])).timestamp, 16);
console.log('RESULT ' + JSON.stringify({ dec, supply, minted, nLogs: L.length, nHold: hold.length, first: L.length ? await blk(parseInt(L[0].blockNumber, 16)) : null, headTs: await blk(head),
  top: top.map(([a, v]) => [a, Math.round(v), real[a] != null ? Math.round(real[a]) : null, codes[a], lab(a)]), groupBal: gb, groupTx: gx.slice(0, 60), big, exIn, exOut, bscCode,
  cg: cgc && cgc.market_data ? { p: cgc.market_data.current_price.usd, mc: cgc.market_data.market_cap.usd, fdv: cgc.market_data.fully_diluted_valuation.usd, vol: cgc.market_data.total_volume.usd, circ: cgc.market_data.circulating_supply, ath: cgc.market_data.ath.usd, atl: cgc.market_data.atl.usd, plat: cgc.platforms, mk: (cgc.tickers || []).slice(0, 25).map(t => [t.market.name, t.target, Math.round(t.converted_volume.usd)]) } : null,
  perp: perp ? { oi: perp.open_interest_usd, f: perp.funding_rate, vol: perp.h24_volume, p: perp.last } : null }));
