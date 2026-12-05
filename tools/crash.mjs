// What happened over the last N hours: price, group balance, OI (USD and tokens), funding, events, per token.
const H = +(process.env.HOURS || 4), get = f => fetch(`https://pumpfiction.cc/sig/${f}.json?` + Date.now()).then(r => r.json());
const [hi, ev, sc] = await Promise.all([get('hist'), get('events'), get('scores')]);
const t = hi.t, out = {};
const pick = (v, i0) => { let i = v.length - 1; while (i >= 0 && v[i] == null) i--; if (i < 0) return null; const t0 = t[i] - H * 3600; let j = -1; for (let x = 0; x <= i; x++) if (v[x] != null && Math.abs(t[x] - t0) <= 1800) j = x; return j < 0 ? { now: v[i], ti: t[i] } : { now: v[i], then: v[j], ti: t[i], tj: t[j] }; };
const ch = o => o && o.then ? 100 * (o.now / o.then - 1) : null;
for (const [k, a] of Object.entries(hi.k)) {
  const p = pick(a.p || []), B = pick(a.B || []), oi = pick(a.oi || []);
  const oiTok = p && p.then && oi && oi.then ? 100 * ((oi.now / p.now) / (oi.then / p.then) - 1) : null;
  const s = sc.assets[k] || {};
  out[k] = { dP: ch(p), dB: ch(B), dBusd: B && B.then && p && p.then ? (B.now * p.now - B.then * p.then) : null, Bnow: B && B.now, S: s.S, dOI: ch(oi), dOItok: oiTok, oiNow: oi && oi.now, F: s.F, mc: s.mc, ti: p && p.ti, tj: p && p.tj };
}
const since = Math.max(...Object.values(out).map(o => o.ti || 0)) - H * 3600 - 1800;
const evs = (ev.list || []).filter(e => e.ts >= since).map(e => [e.a, e.type, Math.round(e.score || 0), e.ts, (e.reason || '').slice(0, 140), e.usd || null, e.dir || null]);
console.log('RESULT ' + JSON.stringify({ out, evs, sv: sc.sv, ts: sc.ts }));
