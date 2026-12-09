const c = await (await fetch('https://pumpfiction.cc/core.json?' + Date.now())).json(); const today = Math.floor(Date.now() / 864e5), out = {};
for (const [k, t] of Object.entries(c.tokens)) { const S = t.series; out[k] = !S || !S.px ? 'none' : (Math.round(Date.parse(S.d0 + 'T00:00:00Z') / 864e5) + S.px.length - 1 - today); }
console.log('RESULT ' + JSON.stringify(out));
