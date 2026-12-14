// Message to the platform owner (the earliest bot subscriber) when the hourly update fails or the deployed site is incomplete.
import fs from 'node:fs/promises';
import { open } from './tgbot.mjs';
const tok = process.env.TELEGRAM_BOT_TOKEN; if (!tok) process.exit(0);
let chat = process.env.TELEGRAM_CHAT_ID || null;
try { const st = open(tok, (await fs.readFile(new URL('../bot/subs.enc', import.meta.url), 'utf8')).trim()); chat ||= (Object.entries(st.subs).filter(([, u]) => !u.off).sort((a, b) => (a[1].since || 0) - (b[1].since || 0))[0] || [])[0]; } catch (e) { }
if (!chat) process.exit(0);
const text = `⚠️ <b>Pump Fiction: сбой обновления</b>\n${process.argv.slice(2).join(' ')}\n${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const r = await (await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }) })).json();
console.log('alert sent:', r.ok);
