// One-off message to every active subscriber of the bot. Text: tools/broadcast.txt (Telegram HTML).
import fs from 'node:fs/promises';
import { open } from './tgbot.mjs';
const tok = process.env.TELEGRAM_BOT_TOKEN, text = (await fs.readFile(new URL('./broadcast.txt', import.meta.url), 'utf8')).trim();
const st = open(tok, (await fs.readFile(new URL('../bot/subs.enc', import.meta.url), 'utf8')).trim());
let ok = 0, fail = 0; const act = Object.entries(st.subs).filter(([, u]) => !u.off);
for (const [chat] of act) { const r = await (await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }) })).json(); if (r.ok) ok++; else { fail++; console.log('fail:', r.error_code, r.description); } await new Promise(r => setTimeout(r, 120)); }
console.log(`broadcast: подписчиков ${act.length}, отправлено ${ok}, ошибок ${fail}`);
