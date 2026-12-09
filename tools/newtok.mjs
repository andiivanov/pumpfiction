// One-off look at a new Ethereum token via Blockscout: top holders, group wallets, group transfers, market.
const CA = (process.env.CA || '0x72934CD27C70F69C55371EE5C744b27A758882E2').toLowerCase(), BS = 'https://eth.blockscout.com/api/v2';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const j = async (u, tries = 4) => { for (let i = 0; i < tries; i++) { try { const r = await fetch(u, { signal: AbortSignal.timeout(40000), headers: { accept: 'application/json' } }); if (r.ok) return await r.json(); if (r.status === 404) return null; } catch (e) { } await sleep(1500 * (i + 1)); } return null; };
const core = await j('https://pumpfiction.cc/core.json?' + Date.now()), Wf = await j('https://pumpfiction.cc/wallets.json?' + Date.now());
const W = (Wf && Wf.wallets) || {}, G = { ...(core.groupAddr || {}), ...(core.extra || {}) }, GL = Object.fromEntries(Object.entries(G).map(([a, n]) => [a.toLowerCase(), n]));
const tok = await j(`${BS}/tokens/${CA}`), dec = +(tok && tok.decimals) || 18, U = v => Number(BigInt(v || 0)) / 10 ** dec;
const nm = a => { const h = (a.hash || '').toLowerCase(); return (GL[h] ? 'ГРУППА: ' + GL[h] + ' | ' : '') + [a.name, ...(a.public_tags || []).map(t => t.display_name), ...(a.metadata && a.metadata.tags ? a.metadata.tags.slice(0, 2).map(t => t.name) : []), (W[h] && W[h].l) ? 'BSC:' + W[h].l : ''].filter(Boolean).join(' / '); };
const holders = []; let next = '';
for (let p = 0; p < 3; p++) { const r = await j(`${BS}/tokens/${CA}/holders${next}`); if (!r) break; for (const x of r.items) holders.push([x.address.hash.toLowerCase(), Math.round(U(x.value)), !!x.address.is_contract, nm(x.address)]); if (!r.next_page_params) break; next = '?' + new URLSearchParams(r.next_page_params); await sleep(500); }
const gt = [], gb = {};
for (const [a, n] of Object.entries(GL)) { const r = await j(`${BS}/addresses/${a}/token-transfers?type=ERC-20&token=${CA}`); await sleep(350); if (!r || !r.items || !r.items.length) continue; let b = 0; for (const x of r.items) { const v = U(x.total && x.total.value), out = x.from.hash.toLowerCase() === a; b += out ? -v : v; gt.push([n, out ? 'out' : 'in', Math.round(v), (out ? x.to.hash : x.from.hash).toLowerCase(), nm(out ? x.to : x.from), x.timestamp]); } gb[n] = Math.round(b); }
// latest and largest transfers
const tr = []; next = ''; for (let p = 0; p < 6; p++) { const r = await j(`${BS}/tokens/${CA}/transfers${next}`); if (!r) break; for (const x of r.items) tr.push([x.from.hash.toLowerCase(), nm(x.from), x.to.hash.toLowerCase(), nm(x.to), Math.round(U(x.total && x.total.value)), x.timestamp]); if (!r.next_page_params) break; next = '?' + new URLSearchParams(r.next_page_params); await sleep(400); }
const cnt = await j(`${BS}/tokens/${CA}/counters`);
const bsc = await j(`https://bsc.blockscout.com/api/v2/tokens/${CA}`);
const cgc = await j('https://api.coingecko.com/api/v3/coins/saturn?localization=false&tickers=true&community_data=false&developer_data=false');
const drv = await j('https://api.coingecko.com/api/v3/derivatives/exchanges/binance_futures?include_tickers=unexpired');
const perp = ((drv && drv.tickers) || []).find(x => /^STRN/.test(x.symbol));
const md = cgc && cgc.market_data;
console.log('RESULT ' + JSON.stringify({ tok: tok && { name: tok.name, sym: tok.symbol, supply: U(tok.total_supply), holders: tok.holders_count || tok.holders, rate: tok.exchange_rate, mc: tok.circulating_market_cap }, cnt, holders, groupBal: gb, groupTx: gt, tr: tr.sort((a, b) => b[4] - a[4]).slice(0, 40), nTr: tr.length, bsc: bsc && { name: bsc.name, holders: bsc.holders_count || bsc.holders },
  cg: md ? { p: md.current_price.usd, mc: md.market_cap.usd, fdv: md.fully_diluted_valuation.usd, vol: md.total_volume.usd, circ: md.circulating_supply, ath: md.ath.usd, atl: md.atl.usd, ch24: md.price_change_percentage_24h, plat: cgc.platforms, mk: (cgc.tickers || []).slice(0, 30).map(t => [t.market.name, t.target, Math.round(t.converted_volume.usd)]) } : null,
  perp: perp ? { sym: perp.symbol, oi: perp.open_interest_usd, f: perp.funding_rate, vol: perp.h24_volume, p: perp.last } : null }));
