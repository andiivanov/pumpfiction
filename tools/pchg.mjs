// Price change over the last N hours for every token, from the site's hourly history.
const H = +(process.env.HOURS || 4);
const hi = await (await fetch('https://pumpfiction.cc/sig/hist.json?' + Date.now())).json();
const t = hi.t, rows = [];
for (const [k, a] of Object.entries(hi.k)) {
  const p = a.p || []; let i = p.length - 1; while (i >= 0 && p[i] == null) i--; if (i < 0) continue;
  const t0 = t[i] - H * 3600; let j = -1; for (let x = 0; x <= i; x++) if (p[x] != null && Math.abs(t[x] - t0) <= 1800) j = x;
  if (j < 0) { rows.push([k, null, p[i], t[i], null]); continue; }
  rows.push([k, 100 * (p[i] / p[j] - 1), p[i], t[i], t[j]]);
}
rows.sort((a, b) => (b[1] ?? -1e9) - (a[1] ?? -1e9));
console.log('RESULT ' + JSON.stringify(rows));
