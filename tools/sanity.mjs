// After a deploy: the published data must be usable, not only served. Prints problems and exits 1 so the workflow alerts the owner.
const g = f => fetch('https://pumpfiction.cc/' + f + '?nc=' + Date.now(), { signal: AbortSignal.timeout(60000) }).then(r => r.json());
const [s, c] = await Promise.all([g('sig/scores.json'), g('core.json')]), A = Object.values(s.assets || {}), n = A.length, bad = [];
const cnt = k => A.filter(a => a[k] != null).length;
if (n < 10) bad.push(`скорингов всего ${n}`);
for (const [k, lab] of [['acc', 'накопление'], ['dist', 'разгрузка'], ['oip', 'OI pressure']]) if (cnt(k) < n * 0.5) bad.push(`${lab} посчитан у ${cnt(k)} из ${n} токенов`);
const age = Date.now() / 1000 - (s.ts || 0); if (age > 3 * 3600) bad.push(`скоринги не обновлялись ${Math.round(age / 3600)} ч`);
if (s.onchainStale) bad.push('ончейн-данные устарели');
if (bad.length) { console.log('DATA PROBLEM: ' + bad.join('; ')); process.exit(1); } console.log('data ok:', n, 'tokens');
