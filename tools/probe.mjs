const J = async (u) => { const t0 = Date.now(); try { const r = await fetch(u, { headers: { 'user-agent': 'pumpfiction-probe' } }); const txt = await r.text(); if (u.includes('binance_futures')) { const j = JSON.parse(txt); const t = j.tickers.find(x => x.symbol === 'JCTUSDT'); return `${r.status} ${JSON.stringify(t).slice(0, 400)}`; } return `${r.status} ${Date.now() - t0}ms ${txt.slice(0, 260).replace(/\s+/g, ' ')}`; } catch (e) { return 'ERR ' + e.message; } };
const urls = {
  bg_fund: 'https://api.bitget.com/api/v2/mix/market/current-fund-rate?symbol=JCTUSDT&productType=usdt-futures',
  bg_oi: 'https://api.bitget.com/api/v2/mix/market/open-interest?symbol=JCTUSDT&productType=usdt-futures',
  bg_acct_ls: 'https://api.bitget.com/api/v2/mix/market/account-long-short?symbol=JCTUSDT&period=1h',
  bg_pos_ls: 'https://api.bitget.com/api/v2/mix/market/position-long-short?symbol=JCTUSDT&period=1h',
  bg_ls: 'https://api.bitget.com/api/v2/mix/market/long-short?symbol=JCTUSDT&period=1h',
  bg_elite: 'https://api.bitget.com/api/v2/mix/market/elite-position-long-short?symbol=JCTUSDT&period=1h',
  okx_ls: 'https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio-contract?instId=JCT-USDT-SWAP&period=1H&limit=1',
  okx_top: 'https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio-contract-top-trader?instId=BTC-USDT-SWAP&period=1H&limit=1',
  okx_fund: 'https://www.okx.com/api/v5/public/funding-rate?instId=JCT-USDT-SWAP',
  cg_binance_t: 'https://api.coingecko.com/api/v3/derivatives/exchanges/binance_futures?include_tickers=unexpired',
};
const out = [];
for (const [k, u] of Object.entries(urls)) { out.push(`${k}: ${await J(u)}`); await new Promise(r => setTimeout(r, 1500)); }
console.log(out.join('\n'));
const fs = await import('node:fs/promises');
if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, '```\n' + out.join('\n') + '\n```\n');
