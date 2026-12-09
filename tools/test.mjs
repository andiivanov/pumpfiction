// Acceptance tests (TZ section 12): thresholds, zero denominators, gaps, internal transfers, cluster changes, dedup, look-ahead.
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { applyFixes } from './signals_run.mjs';
import { callLevels, callOutcome, N, validateConfig, clusterVersion, at, scores, crossings, detectEvents, ret, excursions, firstAfter, stats } from './signals.mjs';
const c = validateConfig(JSON.parse(await fs.readFile(new URL('./config.json', import.meta.url), 'utf8')));
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };
const base = { B: 1000, S: 10000, dB24: 0, dB7d: 0, oi: 5e6, mc: 1e7, dOI24: 0, F: null, Fint: null, R: null };

t('normalization clamps and rejects bad thresholds', () => { assert.equal(N(10, 5), 1); assert.equal(N(-3, 5), 0); assert.equal(N(2.5, 5), 0.5); assert.equal(N(1, 0), null); assert.equal(N(null, 5), null); });
t('config validation catches broken weights', () => { assert.throws(() => validateConfig({ ...c, acc: { ...c.acc, w: [0.5, 0.5, 0.5] } })); });
t('accumulation boundary: exactly at thresholds gives 100', () => { const s = scores({ ...base, B: 1000, S: 10000, dB24: 5, dB7d: 15 }, c); assert.equal(s.acc, 100); assert.ok(s.accGate); });
t('accumulation gate: tiny growth is not a signal even with high share', () => { const s = scores({ ...base, B: 5000, S: 10000, dB24: 1, dB7d: 4 }, c); assert.equal(s.accGate, false); });
t('distribution only on negative balance dynamics', () => { const s = scores({ ...base, dB24: -5, dB7d: -15 }, c); assert.equal(s.dist, 100); assert.ok(s.distGate); const u = scores({ ...base, dB24: 3, dB7d: 1 }, c); assert.equal(u.dist, 0); assert.equal(u.distGate, false); });
t('zero / missing supply gives N/A, never 0', () => { const s = scores({ ...base, S: 0 }, c); assert.equal(s.acc, null); assert.ok(s.na.acc); const s2 = scores({ ...base, S: null }, c); assert.equal(s2.acc, null); });
t('missing previous balance gives N/A', () => { const s = scores({ ...base, dB24: null }, c); assert.equal(s.acc, null); assert.match(s.na.acc, /24ч/); });
t('zero market cap gives N/A for OI pressure', () => { const s = scores({ ...base, mc: 0 }, c); assert.equal(s.oip, null); assert.ok(s.na.oip); });
t('OI pressure without 24h history is N/A, not 0', () => { const s = scores({ ...base, dOI24: null }, c); assert.equal(s.oip, null); });
t('OI pressure formula', () => { const s = scores({ ...base, oi: 7.5e6, mc: 1e7, dOI24: 30 }, c); assert.equal(s.oip, 100); });
t('squeeze direction only with funding interval and top-trader ratio', () => { const s = scores({ ...base, oi: 7.5e6, dOI24: 30, F: -0.05, Fint: 8, R: null }, c); assert.equal(s.sqDir, 'short'); assert.equal(s.sqBy, 'funding'); const s0 = scores({ ...base, oi: 7.5e6, dOI24: 30, F: 0.005, Fint: 8, R: null }, c); assert.equal(s0.sq, null); const sn = scores({ ...base, oi: 7.5e6, dOI24: 30, F: null, Fint: 8, R: null }, c); assert.equal(sn.sq, null); const s2 = scores({ ...base, oi: 7.5e6, dOI24: 30, F: -0.05, Fint: 8, R: 1.5 }, c); assert.equal(s2.sqDir, 'short'); assert.equal(s2.sq, 100); const s3 = scores({ ...base, oi: 7.5e6, dOI24: 30, F: 0.025, Fint: 4, R: 0.8 }, c); assert.equal(s3.sqDir, 'long'); assert.equal(s3.f.F8, 0.05); assert.equal(s2.sqOk, true); assert.equal(s3.sqOk, true); const s4 = scores({ ...base, oi: 7.5e6, dOI24: 30, F: 0.1, Fint: 8, R: 1.36 }, c); assert.equal(s4.sqDir, 'short'); assert.equal(s4.sqOk, false); });
t('internal transfers do not create accumulation: cluster total unchanged', () => { const s = scores({ ...base, dB24: 0, dB7d: 0 }, c); assert.ok(s.acc < c.thr.watch); assert.equal(s.accGate, false); });
t('new position (previous balance 0) is a separate event, not a score', () => { const s = scores({ ...base, newPos: true }, c); assert.equal(s.acc, null); const st = {}; const ev = detectEvents('X', s, { newPos: true }, st, 1e6, c); assert.equal(ev[0].type, 'new_position'); });
t('cluster version changes with composition, not with order', () => { const a = clusterVersion(['0xA', '0xb']), b = clusterVersion(['0xB', '0xa']), d = clusterVersion(['0xa', '0xb', '0xc']); assert.equal(a, b); assert.notEqual(a, d); });
t('dedup: one event per threshold episode, reset below 60, cooldown 12h', () => {
  const st = {}; const H = 3600; let t0 = 1e6;
  assert.equal(crossings(st, 'k', 75, t0, c), true);
  assert.equal(crossings(st, 'k', 90, t0 + H, c), false, 'still in the same episode');
  assert.equal(crossings(st, 'k', 65, t0 + 2 * H, c), false, 'between reset and watch: no reset');
  assert.equal(crossings(st, 'k', 75, t0 + 3 * H, c), false);
  assert.equal(crossings(st, 'k', 55, t0 + 4 * H, c), false, 'reset');
  assert.equal(crossings(st, 'k', 75, t0 + 5 * H, c), false, 'new crossing inside cooldown is suppressed');
  assert.equal(crossings(st, 'k', 55, t0 + 6 * H, c), false);
  assert.equal(crossings(st, 'k', 71, t0 + 13 * H, c), true, 'after reset and cooldown');
});
t('threshold boundary: 70 triggers, 69.9 does not', () => { assert.equal(crossings({}, 'k', 70, 1e6, c), true); assert.equal(crossings({}, 'k', 69.9, 1e6, c), false); });
t('no look-ahead: history lookup never uses points after the cut', () => { const T = [100, 200, 300], v = [1, 2, 3]; assert.equal(at(T, v, 290, 50, 250), null); assert.equal(at(T, v, 290, 50).v, 3); });
t('gaps: lookup outside tolerance is N/A', () => { assert.equal(at([0, 86400], [1, 2], 43200, 7200), null); });
t('forward test: entry/exit within tolerance only', () => { const pts = [[100, 1], [1000, 2], [2000, 3]]; assert.deepEqual(firstAfter(pts, 950, 900), { ts: 1000, p: 2 }); assert.equal(firstAfter(pts, 1001, 900), null); });
t('returns and excursions by direction', () => { const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' != ' + b); near(ret('long', 100, 110), 10); near(ret('short', 100, 110), -10); const e = excursions('short', 100, [105, 90]); near(e.mfe, 10); near(e.mae, -5); assert.equal(ret('long', 0, 1), null); });
t('stats: small sample flagged, pending and N/A counted separately', () => { const ev = [{ sv: 'v1.0', score_version: 'v1.0', type: 'x', out: { 24: { r: 5, mfe: 6, mae: -1, btc: 1, grp: 2 } } }, { score_version: 'v1.0', type: 'x', out: { 24: { na: 'нет' } } }, { score_version: 'v1.0', type: 'x', out: {} }]; const s = stats(ev, c).find(x => x.h === 24); assert.equal(s.n, 1); assert.equal(s.na, 1); assert.equal(s.pending, 1); assert.equal(s.small, true); assert.equal(s.pos, 100); });
t('data fixes are idempotent and touch only journal-seeded points', () => {
  const S = { core: { tokens: { X: { flow: { d0: 10, r: [[1, 2, 0, 0], [5, 50, 9, 0], 0] } } } }, journal: { t: [100, 200], k: { X: { b: [900, 950] } } },
    sig: { hist: { t: [100, 200, 300], src: ['j', 'j', 'r'], k: { X: { B: [900, 950, 800] } } }, events: { list: [{ id: 'e1', score: 100, prio: 'high', reason: 'a' }] } } };
  const fx = [{ id: 'f1', t: [100, 200, 300], B: { X: [850, 850, 111] }, flow: { X: { 11: 0 } }, events: { e1: { score: 73, prio: 'watch', reason: 'b' } } }];
  assert.ok(applyFixes(S, fx) > 0);
  assert.deepEqual(S.sig.hist.k.X.B, [850, 850, 800]); assert.deepEqual(S.journal.k.X.b, [850, 850]);
  assert.deepEqual(S.core.tokens.X.flow.r, [[1, 2, 0, 0], 0, 0]);
  assert.equal(S.sig.events.list[0].score, 73); assert.equal(S.sig.events.list[0].was.score, 100);
  assert.equal(applyFixes(S, fx), 0);
  const S2 = { core: { tokens: {} }, sig: { hist: { t: [100, 300], src: ['j', 'r'], k: { X: { B: [5, 9], p: [1, 2] }, Y: { B: [7, 8], p: [3, 4] } } }, events: { list: [] } } };
  const f2 = [{ id: 'f2', t: [], insert: { t: [200, 50, 400], B: { X: [6, 0, 0] } } }];
  assert.equal(applyFixes(S2, f2), 1);
  assert.deepEqual(S2.sig.hist.t, [100, 200, 300]); assert.deepEqual(S2.sig.hist.src, ['j', 'j', 'r']);
  assert.deepEqual(S2.sig.hist.k.X, { B: [5, 6, 9], p: [1, null, 2] }); assert.deepEqual(S2.sig.hist.k.Y, { B: [7, 7, 8], p: [3, null, 4] });
  assert.equal(applyFixes(S2, f2), 0);
  const f3 = [{ id: 'f3', fields: { p: { t: [200, 300, 999], v: { X: [1.5, 7, 1], Z: [1, 1, 1] } } } }];
  assert.equal(applyFixes(S2, f3), 1); assert.deepEqual(S2.sig.hist.k.X.p, [1, 1.5, 2]); assert.equal(applyFixes(S2, f3), 0);
});
t('call levels: long stop below, targets above; outcome follows the path', () => { const T = [], P = []; for (let i = 0; i < 80; i++) { T.push(1e6 + i * 3600); P.push(1 + 0.01 * Math.sin(i)); } const c = callLevels('long', 1, T, P, 1e6 + 80 * 3600); assert.ok(c.sl < 1 && c.tp1 > 1 && c.tp2 > c.tp1); assert.equal(callOutcome('long', c, [1, c.tp1 * 1.001, c.sl * 0.99]), 'tp1'); assert.equal(callOutcome('long', c, [1, c.sl * 0.99]), 'sl'); assert.equal(callOutcome('long', c, [1, 1.001]), null); const sh = callLevels('short', 1, T, P, 1e6 + 80 * 3600); assert.ok(sh.sl > 1 && sh.tp1 < 1); assert.equal(callOutcome('short', sh, [1, sh.tp1 * 0.99, sh.tp2 * 0.99]), 'tp2'); });
console.log(`\n${n} tests passed`);

