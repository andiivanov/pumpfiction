// Sends the owner (earliest subscriber) a preview of bot messages built from the current site data.
import fs from 'node:fs/promises';
import { open, card } from './tgbot.mjs';
const tok = process.env.TELEGRAM_BOT_TOKEN;
const st = open(tok, (await fs.readFile(new URL('../bot/subs.enc', import.meta.url), 'utf8')).trim());
const [chat] = Object.entries(st.subs).filter(([, u]) => !u.off).sort((a, b) => (a[1].since || 0) - (b[1].since || 0))[0] || [];
if (!chat) { console.log('нет подписчиков'); process.exit(0); }
const cfg = JSON.parse(await fs.readFile(new URL('./config.json', import.meta.url), 'utf8')).telegram;
const ev = await (await fetch('https://pumpfiction.cc/sig/events.json?' + Date.now())).json();
const sc = await (await fetch('https://pumpfiction.cc/sig/scores.json?' + Date.now())).json();
const L = (ev.list || []).filter(e => cfg.types.includes(e.type) && (e.score == null || e.score >= cfg.threshold)).sort((a, b) => b.ts - a.ts).slice(0, 4).reverse();
const send = async text => { const r = await (await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }) })).json(); if (!r.ok) console.log(r.description); await new Promise(r => setTimeout(r, 400)); };
await send(`<b>Пример оформления</b>\nПоследние ${L.length} события с сайта. Цифры — текущие данные платформы.`);
for (const e of L) { const a = sc.assets[e.a] || {}; await send(card(e, { p: a.p, mc: a.mc, oi: a.oi, F: a.F, C: a.B != null && a.S > 0 ? 100 * a.B / a.S : null, dB24: a.dB24, dB7d: a.dB7d, dP24: a.dP24, dOI24: a.dOI24 }, e.ts)); }
console.log('отправлено', L.length);
