// Forward price moves after accumulation-type events + EVAA state now.
const get = f => fetch(`https://pumpfiction.cc/sig/${f}.json?` + Date.now()).then(r => r.json());
const [hi, ev, sc] = await Promise.all([get('hist'), get('events'), get('scores')]);
const t = hi.t, at = (v, ts) => { let b = null, d = 1e9; for (let i = 0; i < t.length; i++) if (v[i] != null && Math.abs(t[i] - ts) < d) { d = Math.abs(t[i] - ts); b = [v[i], t[i]]; } return d <= 5400 ? b : null; };
const last = t[t.length - 1], rows = [];
for (const e of ev.list || []) {
  if (!['balance_growth', 'silent_accumulation', 'new_position', 'distribution_warning', 'oi_expansion', 'squeeze_setup'].includes(e.type)) continue;
  const p = (hi.k[e.a] || {}).p || []; const p0 = at(p, e.ts); if (!p0) continue;
  const f = h => e.ts + h * 3600 <= last ? (x => x ? 100 * (x[0] / p0[0] - 1) : null)(at(p, e.ts + h * 3600)) : null;
  let mx = -1e9, mn = 1e9; for (let i = 0; i < t.length; i++) if (t[i] > e.ts && p[i] != null) { const r = 100 * (p[i] / p0[0] - 1); mx = Math.max(mx, r); mn = Math.min(mn, r); }
  rows.push([e.a, e.type, Math.round(e.score || 0), e.ts, f(24), f(48), f(72), mx > -1e9 ? mx : null, mn < 1e9 ? mn : null, f((last - e.ts) / 3600)]);
}
const E = hi.k.EVAA || {}, n = t.length, k = i => ({ t: t[i], p: E.p[i], B: E.B[i], oi: E.oi && E.oi[i] });
const ev7 = []; for (let i = Math.max(0, n - 7 * 24); i < n; i += 6) ev7.push(k(i)); ev7.push(k(n - 1));
console.log('RESULT ' + JSON.stringify({ rows, evaa: sc.assets.EVAA, evaaSeries: ev7, evaaEvents: (ev.list || []).filter(e => e.a === 'EVAA' && e.ts > last - 7 * 86400).map(e => [e.type, Math.round(e.score || 0), e.ts, (e.reason || '').slice(0, 120)]), stats: sc.stats || null }));
