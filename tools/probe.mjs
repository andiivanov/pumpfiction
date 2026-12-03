const J = async (u) => { const t0 = Date.now(); try { const r = await fetch(u, { headers: { 'user-agent': 'pumpfiction-probe' } }); const txt = await r.text(); return `${r.status} ${Date.now() - t0}ms ${txt.slice(0, 160).replace(/\s+/g, ' ')}`; } catch (e) { return 'ERR ' + e.message; } };
const urls = {
  fapi_premium: 'https://fapi.binance.com/fapi/v1/premiumIndex?symbol=JCTUSDT',
  fapi_oihist: 'https://fapi.binance.com/futures/data/openInterestHist?symbol=JCTUSDT&period=1h&limit=2',
  fapi_toplsr: 'https://fapi.binance.com/futures/data/topLongShortPositionRatio?symbol=JCTUSDT&period=1h&limit=1',
  fapi_fundinfo: 'https://fapi.binance.com/fapi/v1/fundingInfo',
  bybit_ticker: 'https://api.bybit.com/v5/market/tickers?category=linear&symbol=JCTUSDT',
  bitget_ticker: 'https://api.bitget.com/api/v2/mix/market/ticker?productType=usdt-futures&symbol=JCTUSDT',
  okx_ticker: 'https://www.okx.com/api/v5/public/open-interest?instType=SWAP',
  cg_markets: 'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=janction&price_change_percentage=7d',
  cg_chart5m: 'https://api.coingecko.com/api/v3/coins/janction/market_chart?vs_currency=usd&days=1',
  binance_vision: 'https://data-api.binance.vision/api/v3/ticker/price?symbol=BTCUSDT',
};
const out = [];
for (const [k, u] of Object.entries(urls)) { out.push(`${k}: ${await J(u)}`); await new Promise(r => setTimeout(r, 1500)); }
console.log(out.join('\n'));
const fs = await import('node:fs/promises');
if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, '```\n' + out.join('\n') + '\n```\n');
