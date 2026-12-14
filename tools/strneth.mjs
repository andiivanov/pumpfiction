// STRN on Ethereum: where did the group's tokens go. ARG = token key (default STRN), HOURS = days back (default 10)
const K = process.env.ARG || 'STRN', DAYS = +(process.env.HOURS) > 0 && +(process.env.HOURS) < 60 ? +process.env.HOURS : 10;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = '?' + Date.now(), c = await fetch('https://pumpfiction.cc/core.json' + q).then(r => r.json());
const t = c.tokens[K]; if (!t || !t.eth || !t.eth.ca) { console.log('RESULT ' + JSON.stringify({ err: 'no eth contract', K })); process.exit(0); }
const CA = t.eth.ca.toLowerCase(), GA = {}; for (const [a, n] of Object.entries({ ...c.groupAddr, ...(c.extra || {}) })) GA[a.toLowerCase()] = n;
const RW = {}; for (const [a, n] of Object.entries(c.route || c.routeWallets || {})) RW[a.toLowerCase()] = n;
const since = Date.now() - DAYS * 864e5, BS = 'https://eth.blockscout.com/api/v2';
const J = async url => { for (let i = 0; i < 4; i++) { try { const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20000) }); if (r.status === 429) { await sleep(5000 * (i + 1)); continue; } if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } catch (e) { if (i === 3) throw e; await sleep(3000); } } };
const amt = x => x && x.total ? Number(BigInt(x.total.value)) / 10 ** (+x.total.decimals || 18) : 0;
const lab = o => o ? (o.name || (o.metadata && o.metadata.tags && o.metadata.tags.map(t => t.name).join('/')) || (o.ens_domain_name) || '') : '';
async function transfers(addr, pages = 8) {
  const out = []; let np = null;
  for (let p = 0; p < pages; p++) {
    const u = `${BS}/addresses/${addr}/token-transfers?type=ERC-20&token=${CA}` + (np ? '&' + new URLSearchParams(np) : '');
    const j = await J(u); if (!j || !j.items) break;
    for (const it of j.items) { it.timestamp = it.timestamp || it.block_timestamp || ''; const ts = Date.parse(it.timestamp || it.block_timestamp); if (ts < since) return out; out.push(it); }
    np = j.next_page_params; if (!np) break; await sleep(300);
  }
  return out;
}
const info = {}; const meta = o => { if (o && o.hash) { const h = o.hash.toLowerCase(); info[h] = info[h] || { l: lab(o), c: !!o.is_contract }; } };
// 1. group wallets: every STRN transfer in the window
const grp = {}, cp = {}, rows = [];
for (const a of Object.keys(GA)) {
  let L; try { L = await transfers(a, 60); } catch (e) { grp[GA[a]] = 'err ' + e.message; continue; }
  if (!L.length) continue; let inn = 0, out = 0; const day = {};
  for (const it of L) {
    meta(it.from); meta(it.to); const f = it.from.hash.toLowerCase(), to = it.to.hash.toLowerCase(), v = amt(it);
    const d = it.timestamp.slice(5, 10); day[d] = day[d] || [0, 0]; if (f === a) day[d][1] += v; if (to === a) day[d][0] += v;
    if (f === a) { out += v; if (!GA[to]) { const k = to; cp[k] = cp[k] || { in: 0, out: 0, n: 0, first: it.timestamp, last: it.timestamp }; cp[k].out += v; cp[k].n++; cp[k].first = it.timestamp < cp[k].first ? it.timestamp : cp[k].first; cp[k].last = it.timestamp > cp[k].last ? it.timestamp : cp[k].last; } }
    if (to === a) { inn += v; if (!GA[f]) { cp[f] = cp[f] || { in: 0, out: 0, n: 0, first: it.timestamp, last: it.timestamp }; cp[f].in += v; cp[f].n++; } }
    if (v >= 50000) rows.push([it.timestamp.slice(5, 16), GA[f] ? 'G:' + GA[f] : (info[f].l || f.slice(0, 10)) , GA[to] ? 'G:' + GA[to] : (info[to].l || to.slice(0, 10)), Math.round(v), it.method || '', (it.transaction_hash || it.tx_hash || '').slice(0, 14)]);
  }
  grp[GA[a]] = { addr: a, in: Math.round(inn), out: Math.round(out), n: L.length, oldest: L.length ? L[L.length - 1].timestamp.slice(5, 16) : null, day: Object.fromEntries(Object.entries(day).map(([k, x]) => [k, x.map(Math.round)])) };
  await sleep(200);
}
// 2. counterparties: label, contract?, current STRN balance, and where they sent STRN next (one hop)
const top = Object.entries(cp).sort((x, y) => (y[1].out + y[1].in) - (x[1].out + x[1].in)).slice(0, 24), cps = [];
for (const [a, v] of top) {
  let bal = null, nxt = {}, src = {}, ad = null;
  try { ad = await J(`${BS}/addresses/${a}`); } catch (e) { }
  try { const tb = await J(`${BS}/addresses/${a}/token-balances`); const r = (tb || []).find(x => x.token && x.token.address_hash && x.token.address_hash.toLowerCase() === CA); bal = r ? Number(BigInt(r.value)) / 1e18 : 0; } catch (e) { }
  try { const L = await transfers(a, 4); for (const it of L) { meta(it.from); meta(it.to); const f = it.from.hash.toLowerCase(), to = it.to.hash.toLowerCase(), x = amt(it); if (f === a) { const k = GA[to] ? 'G:' + GA[to] : to; nxt[k] = (nxt[k] || 0) + x; } else if (to === a) { const k = GA[f] ? 'G:' + GA[f] : f; src[k] = (src[k] || 0) + x; } } } catch (e) { }
  const tidy = o => Object.entries(o).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([k, x]) => [k.startsWith('G:') ? k : ((info[k] && info[k].l) || k), Math.round(x), info[k] && info[k].c ? 'c' : '']);
  cps.push({ a, label: (ad && (ad.name || (ad.metadata && ad.metadata.tags && ad.metadata.tags.map(t => t.name).join('/')))) || info[a].l || '', contract: ad ? ad.is_contract : info[a].c, impl: ad && ad.implementations && ad.implementations[0] && ad.implementations[0].name, gotFromG: Math.round(v.out), sentToG: Math.round(v.in), n: v.n, first: v.first.slice(5, 16), last: v.last.slice(5, 16), bal: bal == null ? null : Math.round(bal), next: tidy(nxt), src: tidy(src) });
  await sleep(300);
}
console.log('RESULT ' + JSON.stringify({ K, ca: CA, days: DAYS, ethBy: t.eth.by, ethGroup: t.eth.group, grp, cps, big: rows.length }));
