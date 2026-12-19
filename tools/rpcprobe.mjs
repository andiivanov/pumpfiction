// Which public BSC RPCs answer eth_getLogs from GitHub runners right now
const C = ['https://bsc-rpc.publicnode.com', 'https://bsc.drpc.org', 'https://1rpc.io/bnb', 'https://bsc-dataseed.binance.org/', 'https://bsc.api.pocket.network', 'https://binance.llamarpc.com', 'https://bsc.meowrpc.com', 'https://bsc-mainnet.public.blastapi.io', 'https://bsc.blockpi.network/v1/rpc/public', 'https://endpoints.omniatech.io/v1/bsc/mainnet/public', 'https://bsc.rpc.blxrbdn.com', 'https://bsc-dataseed1.defibit.io', 'https://bsc-dataseed1.ninicoin.io', 'https://rpc.ankr.com/bsc', 'https://bsc.nodereal.io', 'https://bnb.rpc.subquery.network/public', 'https://bsc-pokt.nodies.app', 'https://bsc.therpc.io', 'https://rpc-bsc.48.club'];
const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', TOK = '0x0bd4887f7d41b35cd75dff9ffee2856106f86670';
const j = async (u, m, p) => { const t0 = Date.now(); try { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: m, params: p }), signal: AbortSignal.timeout(20000) }); const x = await r.text(); let o; try { o = JSON.parse(x) } catch { } return { s: r.status, ms: Date.now() - t0, res: o && o.result, err: o && o.error ? JSON.stringify(o.error).slice(0, 90) : (o ? null : x.slice(0, 60)) }; } catch (e) { return { s: 0, ms: Date.now() - t0, err: e.message.slice(0, 60) }; } };
const out = {};
for (const u of C) {
  const h = await j(u, 'eth_blockNumber', []); if (!h.res) { out[u] = ['head', h.s, h.err]; continue; }
  const n = parseInt(h.res, 16) - 30, res = [];
  for (const span of [500, 2000, 5000]) { const r = await j(u, 'eth_getLogs', [{ fromBlock: '0x' + (n - span).toString(16), toBlock: '0x' + n.toString(16), topics: [T], address: [TOK] }]); res.push(span + ':' + (Array.isArray(r.res) ? 'ok ' + r.res.length + ' ' + r.ms + 'ms' : r.s + ' ' + (r.err || ''))); }
  out[u] = res;
}
console.log('RESULT ' + JSON.stringify(out));
