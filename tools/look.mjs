// What is this address? Token or wallet, on BNB Chain and Ethereum (Blockscout), and how it relates to the group.
const A = (process.env.ARG || '').toLowerCase(), sleep = ms => new Promise(r => setTimeout(r, ms));
const j = async (u, tries = 3) => { for (let i = 0; i < tries; i++) { try { const r = await fetch(u, { signal: AbortSignal.timeout(40000), headers: { accept: 'application/json' } }); if (r.ok) return await r.json(); if (r.status === 404) return null; } catch (e) { } await sleep(1500 * (i + 1)); } return null; };
const core = await j('https://pumpfiction.cc/core.json?' + Date.now()), Wf = await j('https://pumpfiction.cc/wallets.json?' + Date.now()), W = (Wf && Wf.wallets) || {};
const G = { ...(core.groupAddr || {}), ...(core.extra || {}) }, GL = Object.fromEntries(Object.entries(G).map(([a, n]) => [a.toLowerCase(), n]));
const nm = a => { const h = (a.hash || '').toLowerCase(); return [GL[h] && 'ГРУППА: ' + GL[h], a.name, ...(a.public_tags || []).map(t => t.display_name), ...(a.metadata && a.metadata.tags ? a.metadata.tags.slice(0, 2).map(t => t.name) : []), W[h] && W[h].l].filter(Boolean).join(' / '); };
const out = { a: A, inWallets: W[A] ? { l: W[A].l, g: W[A].g, toks: Object.keys(W[A].toks || {}) } : null, chains: {} };
for (const [ch, BS] of [['bsc', 'https://bsc.blockscout.com/api/v2'], ['eth', 'https://eth.blockscout.com/api/v2']]) {
  const o = out.chains[ch] = {}; const ad = await j(`${BS}/addresses/${A}`); if (!ad) { o.none = 1; continue; }
  o.addr = { is_contract: ad.is_contract, name: ad.name, tags: (ad.public_tags || []).map(t => t.display_name), coin: ad.coin_balance, token: ad.token && { name: ad.token.name, sym: ad.token.symbol, type: ad.token.type }, creator: ad.creator_address_hash, created_tx: ad.creation_transaction_hash || ad.creation_tx_hash };
  const tok = await j(`${BS}/tokens/${A}`);
  if (tok && tok.symbol) { const dec = +tok.decimals || 18, U = v => Number(BigInt(v || 0)) / 10 ** dec;
    o.tok = { name: tok.name, sym: tok.symbol, dec, supply: U(tok.total_supply), holders: tok.holders_count || tok.holders, rate: tok.exchange_rate, mc: tok.circulating_market_cap, vol: tok.volume_24h };
    o.cnt = await j(`${BS}/tokens/${A}/counters`);
    const H = []; let next = ''; for (let p = 0; p < 2; p++) { const r = await j(`${BS}/tokens/${A}/holders${next}`); if (!r) break; for (const x of r.items) H.push([x.address.hash.toLowerCase(), Math.round(U(x.value)), !!x.address.is_contract, nm(x.address)]); if (!r.next_page_params) break; next = '?' + new URLSearchParams(r.next_page_params); await sleep(400); }
    o.holders = H;
    const gt = [], gb = {}; for (const [a, n] of Object.entries(GL)) { const r = await j(`${BS}/addresses/${a}/token-transfers?type=ERC-20&token=${A}`, 2); await sleep(250); if (!r || !r.items || !r.items.length) continue; let b = 0; for (const x of r.items) { const v = U(x.total && x.total.value), o2 = x.from.hash.toLowerCase() === a; b += o2 ? -v : v; gt.push([n, o2 ? 'out' : 'in', Math.round(v), (o2 ? x.to.hash : x.from.hash).toLowerCase(), nm(o2 ? x.to : x.from), x.timestamp]); } gb[n] = [Math.round(b), r.items.length, !!r.next_page_params]; }
    o.groupNet = gb; o.groupTx = gt.slice(0, 50);
    const tr = []; next = ''; for (let p = 0; p < 4; p++) { const r = await j(`${BS}/tokens/${A}/transfers${next}`); if (!r) break; for (const x of r.items) tr.push([x.from.hash.toLowerCase(), nm(x.from), x.to.hash.toLowerCase(), nm(x.to), Math.round(U(x.total && x.total.value)), x.timestamp]); if (!r.next_page_params) break; next = '?' + new URLSearchParams(r.next_page_params); await sleep(300); }
    o.big = tr.sort((a, b) => b[4] - a[4]).slice(0, 25); o.lastTs = tr.length ? tr.map(x => x[5]).sort().slice(-1)[0] : null; o.firstTs = tr.length ? tr.map(x => x[5]).sort()[0] : null;
  } else {
    const tb = await j(`${BS}/addresses/${A}/token-balances`); o.bal = (tb || []).filter(x => x.token && x.token.exchange_rate).map(x => [x.token.symbol, Math.round(Number(x.value) / 10 ** (+x.token.decimals || 18) * +x.token.exchange_rate)]).sort((a, b) => b[1] - a[1]).slice(0, 25);
    const tt = await j(`${BS}/addresses/${A}/token-transfers?type=ERC-20`); o.tt = ((tt && tt.items) || []).slice(0, 40).map(x => [x.token.symbol, x.from.hash.toLowerCase() === A ? 'out' : 'in', nm(x.from.hash.toLowerCase() === A ? x.to : x.from) || (x.from.hash.toLowerCase() === A ? x.to.hash : x.from.hash).slice(0, 10), x.timestamp]);
    const c = await j(`${BS}/addresses/${A}/counters`); o.counters = c;
  }
}
const sym = (out.chains.bsc.tok || out.chains.eth.tok || {}).sym;
if (sym) { const s = await j('https://api.coingecko.com/api/v3/search?query=' + encodeURIComponent(sym)); out.cgSearch = ((s && s.coins) || []).slice(0, 8).map(c => [c.id, c.name, c.symbol, c.market_cap_rank]);
  const cid = await j(`https://api.coingecko.com/api/v3/coins/binance-smart-chain/contract/${A}`) || await j(`https://api.coingecko.com/api/v3/coins/ethereum/contract/${A}`);
  if (cid && cid.market_data) { const md = cid.market_data; out.cg = { id: cid.id, name: cid.name, p: md.current_price.usd, mc: md.market_cap.usd, fdv: md.fully_diluted_valuation.usd, vol: md.total_volume.usd, circ: md.circulating_supply, ch24: md.price_change_percentage_24h, ch7: md.price_change_percentage_7d, ath: md.ath.usd, athd: md.ath_date.usd, atl: md.atl.usd, plat: cid.platforms, gen: cid.genesis_date, cats: cid.categories, desc: (cid.description && cid.description.en || '').slice(0, 400), mk: (cid.tickers || []).slice(0, 25).map(t => [t.market.name, t.target, Math.round(t.converted_volume.usd)]) }; }
  const drv = await j('https://api.coingecko.com/api/v3/derivatives/exchanges/binance_futures?include_tickers=unexpired'); const pp = ((drv && drv.tickers) || []).filter(x => x.symbol.startsWith(sym.toUpperCase() + 'USD') || x.symbol.startsWith('1000' + sym.toUpperCase())); out.perp = pp.map(x => ({ sym: x.symbol, oi: x.open_interest_usd, f: x.funding_rate, vol: x.h24_volume, p: x.last, id: x.coin_id })); }
console.log('RESULT ' + JSON.stringify(out));
