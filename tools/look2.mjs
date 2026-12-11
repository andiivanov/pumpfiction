const A = (process.env.ARG || '').toLowerCase(), sleep = ms => new Promise(r => setTimeout(r, ms));
const j = async (u, tries = 3) => { for (let i = 0; i < tries; i++) { try { const r = await fetch(u, { signal: AbortSignal.timeout(40000), headers: { accept: 'application/json' } }); if (r.ok) return await r.json(); if (r.status === 404) return null; } catch (e) { } await sleep(1500 * (i + 1)); } return null; };
const rpc = async (method, params) => { for (const u of ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.bnbchain.org', 'https://bsc.drpc.org']) { try { const r = await (await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20000) })).json(); if (r.result != null) return r.result; } catch (e) { } } return null; };
const call = d => rpc('eth_call', [{ to: A, data: d }, 'latest']);
const str = h => { try { if (!h || h === '0x') return null; const b = Buffer.from(h.slice(2), 'hex'); const len = Number(BigInt('0x' + b.subarray(32, 64).toString('hex'))); return b.subarray(64, 64 + len).toString('utf8'); } catch (e) { return null; } };
const core = await j('https://pumpfiction.cc/core.json?' + Date.now()), Wf = await j('https://pumpfiction.cc/wallets.json?' + Date.now()), W = (Wf && Wf.wallets) || {};
const G = { ...(core.groupAddr || {}), ...(core.extra || {}) };
const code = await rpc('eth_getCode', [A, 'latest']); const out = { a: A, isContract: !!code && code.length > 2 };
if (out.isContract) {
  const dec = parseInt(await call('0x313ce567'), 16) || 18, U = v => v ? Number(BigInt(v)) / 10 ** dec : 0;
  out.tok = { name: str(await call('0x06fdde03')), sym: str(await call('0x95d89b41')), dec, supply: U(await call('0x18160ddd')) };
  const gb = {}; for (const [a, n] of Object.entries(G)) { const x = U(await call('0x70a08231' + a.slice(2).toLowerCase().padStart(64, '0'))); if (x > 0) gb[n] = Math.round(x); } out.group = gb;
  const rt = {}; for (const [a, w] of Object.entries(W)) if (/^(Вход с биржи|Выход группы)/.test(w.l || '')) { const x = U(await call('0x70a08231' + a.slice(2).padStart(64, '0'))); if (x > 0) rt[w.l] = Math.round(x); } out.route = rt;
  const ds = await j('https://api.dexscreener.com/latest/dex/tokens/' + A); out.dex = ((ds && ds.pairs) || []).slice(0, 8).map(p => ({ chain: p.chainId, dex: p.dexId, pair: p.baseToken.symbol + '/' + p.quoteToken.symbol, pa: p.pairAddress, p: p.priceUsd, liq: p.liquidity && p.liquidity.usd, vol24: p.volume && p.volume.h24, ch: p.priceChange, fdv: p.fdv, mc: p.marketCap, created: p.pairCreatedAt, tx24: p.txns && p.txns.h24, info: p.info && { web: (p.info.websites || []).map(w => w.url), soc: (p.info.socials || []).map(s => s.url) } }));
  // balances of the biggest pools and a few known hubs
  const pb = {}; for (const p of out.dex.filter(p => p.chain === 'bsc')) pb[p.dex + ' ' + p.pair] = Math.round(U(await call('0x70a08231' + p.pa.slice(2).toLowerCase().padStart(64, '0')))); out.poolBal = pb;
  const cid = await j(`https://api.coingecko.com/api/v3/coins/binance-smart-chain/contract/${A}`);
  if (cid && cid.market_data) { const md = cid.market_data; out.cg = { id: cid.id, name: cid.name, p: md.current_price.usd, mc: md.market_cap.usd, fdv: md.fully_diluted_valuation.usd, vol: md.total_volume.usd, circ: md.circulating_supply, ch24: md.price_change_percentage_24h, ch7: md.price_change_percentage_7d, ath: md.ath.usd, athd: md.ath_date.usd, plat: cid.platforms, cats: cid.categories, desc: (cid.description && cid.description.en || '').slice(0, 500), mk: (cid.tickers || []).slice(0, 25).map(t => [t.market.name, t.target, Math.round(t.converted_volume.usd)]) }; }
  const sym = (out.tok.sym || '').toUpperCase(); const drv = await j('https://api.coingecko.com/api/v3/derivatives/exchanges/binance_futures?include_tickers=unexpired');
  out.perp = ((drv && drv.tickers) || []).filter(x => sym && (x.symbol.startsWith(sym + 'USD') || x.symbol.startsWith('1000' + sym))).map(x => ({ sym: x.symbol, oi: x.open_interest_usd, f: x.funding_rate, vol: x.h24_volume, p: x.last, id: x.coin_id }));
  const s = sym && await j('https://api.coingecko.com/api/v3/search?query=' + encodeURIComponent(sym)); out.cgSearch = ((s && s.coins) || []).slice(0, 6).map(c => [c.id, c.name, c.symbol, c.market_cap_rank]);
} else { out.bnb = Number(BigInt(await rpc('eth_getBalance', [A, 'latest']) || 0)) / 1e18; out.nonce = parseInt(await rpc('eth_getTransactionCount', [A, 'latest']), 16); out.w = W[A] || null; }
console.log('RESULT ' + JSON.stringify(out));
