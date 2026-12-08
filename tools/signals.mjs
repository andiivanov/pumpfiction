// Pump Fiction signals v1: scores, events, forward test, telegram, data-quality report.
// Pure functions are exported for tests; run() is called from update.mjs after the on-chain refresh.
import crypto from 'node:crypto';

export const N = (x, t) => (x == null || !isFinite(x) || !(t > 0)) ? null : Math.min(1, Math.max(0, x / t));
const pctChg = (now, prev) => (now == null || prev == null || !isFinite(now) || !isFinite(prev) || prev === 0) ? null : 100 * (now / prev - 1);
const rnd = (v, d = 4) => v == null || !isFinite(v) ? null : +(+v).toPrecision(d);
const H = 3600;

export function validateConfig(c) {
  const bad = [];
  const pos = (v, p) => { if (!(typeof v === 'number' && v > 0)) bad.push(p); };
  if (!/^v\d+\.\d+$/.test(c.score_version || '')) bad.push('score_version');
  c.acc.t.forEach((v, i) => pos(v, 'acc.t' + i)); c.dist.t.forEach((v, i) => pos(v, 'dist.t' + i)); c.oip.t.forEach((v, i) => pos(v, 'oip.t' + i)); pos(c.sq.t_f, 'sq.t_f');
  for (const [k, w] of [['acc', c.acc.w], ['dist', c.dist.w], ['oip', c.oip.w]]) if (Math.abs(w.reduce((a, b) => a + b, 0) - 1) > 1e-9) bad.push(k + '.w sum');
  if (!(c.thr.reset < c.thr.watch && c.thr.watch < c.thr.high)) bad.push('thr order');
  if (!Array.isArray(c.fwd.h) || !c.fwd.h.length) bad.push('fwd.h');
  if (bad.length) throw new Error('config invalid: ' + bad.join(', '));
  return c;
}
export const clusterVersion = addrs => 'c' + crypto.createHash('sha1').update([...addrs].map(a => a.toLowerCase()).sort().join(',')).digest('hex').slice(0, 8);

// value of series `arr` at the point nearest to target time within tolerance; never looks past `tmax`
export function at(T, arr, target, tolS, tmax = Infinity) {
  let best = -1, bd = Infinity;
  for (let i = 0; i < T.length; i++) { if (T[i] > tmax) break; const v = arr[i]; if (v == null) continue; const d = Math.abs(T[i] - target); if (d <= tolS && d < bd) { bd = d; best = i; } }
  return best < 0 ? null : { v: arr[best], t: T[best] };
}

// ---------- scores (section 10) ----------
export function scores(m, c) {
  // m: { B, S, dB24, dB7d, oi, mc, dOI24, F, Fint, R }
  const out = { acc: null, dist: null, oip: null, sq: null, sqDir: null, sqOk: null, f: {}, na: {} };
  const C = (m.S > 0 && m.B != null) ? 100 * m.B / m.S : null;
  out.f.C = rnd(C); out.f.dB24 = rnd(m.dB24); out.f.dB7d = rnd(m.dB7d);
  if (m.newPos) out.na.acc = 'новая позиция: прошлый баланс 0';
  else if (m.dB24 == null || m.dB7d == null || C == null) out.na.acc = m.dB24 == null ? 'нет баланса 24ч назад' : m.dB7d == null ? 'нет баланса 7д назад' : 'нет circulating supply';
  else {
    const a = 100 * (c.acc.w[0] * N(m.dB24, c.acc.t[0]) + c.acc.w[1] * N(m.dB7d, c.acc.t[1]) + c.acc.w[2] * N(C, c.acc.t[2]));
    out.acc = rnd(a, 3); out.accGate = (m.dB24 >= c.acc.gate_b24 || m.dB7d >= c.acc.gate_b7d);
    const d = 100 * (c.dist.w[0] * N(-m.dB24, c.dist.t[0]) + c.dist.w[1] * N(-m.dB7d, c.dist.t[1]));
    out.dist = rnd(d, 3); out.distGate = (m.dB24 < 0 || m.dB7d < 0);
  }
  if (out.acc == null && !out.na.dist) out.na.dist = out.na.acc;
  const r = (m.oi != null && m.mc > 0) ? 100 * m.oi / m.mc : null; out.f.oiMc = rnd(r); out.f.dOI24 = rnd(m.dOI24);
  if (r == null) out.na.oip = m.mc > 0 ? 'нет открытого интереса' : 'нет капитализации';
  else if (m.dOI24 == null) out.na.oip = 'нет OI 24ч назад';
  else out.oip = rnd(100 * (c.oip.w[0] * N(r, c.oip.t[0]) + c.oip.w[1] * N(m.dOI24, c.oip.t[1])), 3);
  // squeeze direction needs funding with known interval and top-trader ratio
  out.f.F = rnd(m.F); out.f.R = rnd(m.R);
  if (out.oip == null) out.na.sq = out.na.oip;
  else if (m.F == null || m.R == null || !(m.Fint > 0)) out.na.sq = m.R == null ? 'нет соотношения топ-трейдеров' : 'нет фандинга или его интервала';
  else {
    const F8 = m.F * 8 / m.Fint; out.f.F8 = rnd(F8);
    if (m.R > 1) { out.sq = rnd(c.sq.w_oip * out.oip + c.sq.w_f * N(-F8, c.sq.t_f), 3); out.sqDir = 'short'; }
    else if (m.R < 1) { out.sq = rnd(c.sq.w_oip * out.oip + c.sq.w_f * N(F8, c.sq.t_f), 3); out.sqDir = 'long'; }
    else out.na.sq = 'соотношение топ-трейдеров ровно 1';
    // funding must point the same way: shorts pay (F8 < 0) for a short squeeze, longs pay (F8 > 0) for a long squeeze
    if (out.sqDir) out.sqOk = out.sqDir === 'short' ? F8 < 0 : F8 > 0;
  }
  return out;
}

// ---------- events (section 11) with dedup by threshold episode ----------
export function crossings(state, key, score, now, c, extraOk = true) {
  const st = state[key] ??= { on: false, last: 0 };
  if (score == null) return false;
  if (st.on && score < c.thr.reset) st.on = false;
  if (!st.on && score >= c.thr.watch && extraOk && now - st.last >= c.events.cooldown_h * H) { st.on = true; st.last = now; return true; }
  return false;
}
export function detectEvents(asset, sc, m, state, now, c) {
  const ev = []; const k = asset;
  const pr = s => s >= c.thr.high ? 'high' : 'watch';
  if (m.newPos) { const st = state[k + '|new_position'] ??= { on: false, last: 0 }; if (now - st.last >= c.events.cooldown_h * H) { st.last = now; ev.push({ type: 'new_position', dir: 'neutral', score: null, reason: 'кластер открыл позицию: 24ч назад баланс был 0' }); } }
  if (sc.acc != null) {
    const quiet = m.dP24 != null && Math.abs(m.dP24) <= c.events.silent_dp24;
    if (crossings(state, k + '|acc', sc.acc, now, c, sc.accGate && quiet)) {
      const silent = m.extNet24 != null ? m.extNet24 > 0 : null;
      ev.push(silent === true ? { type: 'silent_accumulation', dir: 'long', score: sc.acc, prio: pr(sc.acc), reason: `баланс кластера ${fmtP(m.dB24)} за 24ч и ${fmtP(m.dB7d)} за 7д при цене ${fmtP(m.dP24)}; внешний приток подтверждает` + (m.routeIn ? `; еще ${m.routeIn} пришло с бирж через входные кошельки` : '') }
        : { type: 'balance_growth', dir: 'long', score: sc.acc, prio: pr(sc.acc), reason: `баланс кластера ${fmtP(m.dB24)} за 24ч и ${fmtP(m.dB7d)} за 7д при цене ${fmtP(m.dP24)}` + (silent === false ? '; внешнего притока нет' : '; внешний приток не измерен') + (m.routeIn ? `; с бирж через входные кошельки пришло ${m.routeIn} — это перекладка, а не покупка в рынке` : '') });
    }
  }
  if (sc.dist != null && crossings(state, k + '|dist', sc.dist, now, c, sc.distGate))
    ev.push({ type: 'distribution_warning', dir: 'short', score: sc.dist, prio: pr(sc.dist), reason: `баланс кластера ${fmtP(m.dB24)} за 24ч и ${fmtP(m.dB7d)} за 7д` + (m.extOut24 ? `; внешний отток ${m.extOut24}` : '') + (m.routeOut ? `; через выходные кошельки на биржи ушло ${m.routeOut}` : '') + '; перевод не доказывает продажу' });
  if (sc.oip != null && crossings(state, k + '|oip', sc.oip, now, c, m.dOI24 != null && m.dOI24 >= c.events.oi_exp_doi))
    ev.push({ type: 'oi_expansion', dir: 'neutral', score: sc.oip, prio: pr(sc.oip), reason: `OI в токенах ${fmtP(m.dOI24)} за 24ч, OI/капа ${Math.round(sc.f.oiMc)}%; направление не определено` });
  if (sc.sq != null && crossings(state, k + '|sq_' + sc.sqDir, sc.sq, now, c, sc.oip >= c.events.sq_oip && sc.sqOk))
    ev.push({ type: 'squeeze_setup', dir: sc.sqDir === 'short' ? 'long' : 'short', side: sc.sqDir, score: sc.sq, prio: pr(sc.sq), reason: `${sc.sqDir === 'short' ? 'шорт' : 'лонг'}-сквиз: OI pressure ${Math.round(sc.oip)}, фандинг ${sc.f.F8}% за 8ч, топ-трейдеры ${sc.f.R}` });
  return ev;
}
const fmtP = v => v == null ? 'н/д' : (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(1).replace('.', ',') + '%';

// ---------- forward test (section 12) ----------
export function ret(dir, pe, px) { if (!(pe > 0) || !(px > 0)) return null; return dir === 'short' ? 100 * (1 - px / pe) : 100 * (px / pe - 1); }
export function excursions(dir, pe, path) {
  if (!(pe > 0) || !path.length) return { mfe: null, mae: null };
  const ch = path.map(p => 100 * (p / pe - 1)); const hi = Math.max(...ch), lo = Math.min(...ch);
  return dir === 'short' ? { mfe: -lo, mae: -hi } : { mfe: hi, mae: lo };
}
// first quote at or after `t` within tolerance, from a time-sorted list [[ts, price], ...]
export function firstAfter(pts, t, tolS) { for (const [ts, p] of pts) if (ts >= t) return ts - t <= tolS ? { ts, p } : null; return null; }
const median = a => { const b = a.filter(x => x != null && isFinite(x)).sort((x, y) => x - y); if (!b.length) return null; const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
export function stats(events, c) {
  const out = {};
  for (const e of events) for (const h of c.fwd.h) {
    const key = e.score_version + '|' + e.type + '|' + h; const s = out[key] ??= { v: e.score_version, type: e.type, h, n: 0, pending: 0, na: 0, r: [], mfe: [], mae: [], btc: [], grp: [] };
    const o = e.out && e.out[h];
    if (!o) { s.pending++; continue; } if (o.na) { s.na++; continue; }
    s.n++; s.r.push(o.r); s.mfe.push(o.mfe); s.mae.push(o.mae); s.btc.push(o.btc); s.grp.push(o.grp);
  }
  return Object.values(out).map(s => ({ v: s.v, type: s.type, h: s.h, n: s.n, pending: s.pending, na: s.na, small: s.n < c.fwd.min_n, med: rnd(median(s.r)), pos: s.n ? rnd(100 * s.r.filter(x => x > 0).length / s.n, 3) : null, mfe: rnd(median(s.mfe)), mae: rnd(median(s.mae)), btc: rnd(median(s.btc)), grp: rnd(median(s.grp)) }));
}
export const capGroup = mc => !(mc > 0) ? null : mc < 1e7 ? '<$10M' : mc < 3e7 ? '$10–30M' : mc < 1e8 ? '$30–100M' : '>$100M';
