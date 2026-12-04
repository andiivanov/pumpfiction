// Pump Fiction bot listener: long polling, so commands get an answer in seconds.
// Runs in GitHub Actions for ~5,5 h, then the workflow starts the next run.
// Subscribers live in bot/subs.enc (encrypted with a key derived from the bot token).
import fs from 'node:fs/promises';
import { execSync } from 'node:child_process';
import { handle, seal, open, digest } from './tgbot.mjs';

const tok = process.env.TELEGRAM_BOT_TOKEN; if (!tok) { console.log('нет TELEGRAM_BOT_TOKEN'); process.exit(0); }
const FILE = new URL('../bot/subs.enc', import.meta.url), RUN_S = +(process.env.BOT_RUN_S || 19800);
const api = async (m, body) => { const r = await fetch(`https://api.telegram.org/bot${tok}/${m}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return r.json(); };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

let st = null;
try { st = open(tok, (await fs.readFile(FILE, 'utf8')).trim()); log('подписчики из репозитория'); } catch (e) { }
if (!st) { try { const m = await (await fetch('https://pumpfiction.cc/sig/meta.json?' + Date.now())).json(); if (m.tgs) st = open(tok, m.tgs); log('подписчики перенесены с сайта'); } catch (e) { } }
st ??= { subs: {}, offset: 0, cmds: 1 };
if ((st.cmds || 0) < 2) { await api('setMyCommands', { commands: [['now', 'сводка сигналов сейчас'], ['add', 'добавить токены в вотчлист'], ['del', 'убрать токены'], ['list', 'мой вотчлист'], ['all', 'все токены'], ['tokens', 'список токенов'], ['stop', 'отписаться'], ['help', 'помощь']].map(([command, description]) => ({ command, description })) }); st.cmds = 2; }
const tokens = async () => { try { const c = await (await fetch('https://pumpfiction.cc/core.json?' + Date.now())).json(); return Object.keys(c.tokens || {}); } catch (e) { return null; } };
let TK = await tokens() || [], tkAt = Date.now();

let dirty = true, savedAt = 0;
const save = () => {
  if (!dirty) return; dirty = false; savedAt = Date.now();
  return fs.mkdir(new URL('../bot/', import.meta.url), { recursive: true }).then(() => fs.writeFile(FILE, seal(tok, st) + '\n').then(() => {
    for (let i = 0; i < 4; i++) {
      try {
        execSync('git add bot/subs.enc && (git diff --cached --quiet || git commit -qm "bot: subscribers [skip ci]") && git pull -q --rebase && git push -q', { stdio: 'inherit', shell: '/bin/bash' });
        return log('сохранено, подписчиков', Object.values(st.subs).filter(s => !s.off).length);
      } catch (e) { execSync('sleep 3'); }
    }
    dirty = true;
  })).catch(e => { dirty = true; log('сохранение:', e.message); });
};

const end = Date.now() + RUN_S * 1000; let n = 0;
while (Date.now() < end) {
  let u; try { u = await api('getUpdates', { offset: st.offset ? st.offset + 1 : 0, timeout: 50, allowed_updates: ['message', 'my_chat_member'] }); } catch (e) { await sleep(5000); continue; }
  if (!u.ok) { log('getUpdates', u.error_code, u.description); await sleep(u.error_code === 409 ? 20000 : 5000); continue; }
  if (Date.now() - tkAt > 3600e3) { TK = await tokens() || TK; tkAt = Date.now(); }
  for (const x of u.result) {
    st.offset = Math.max(st.offset || 0, x.update_id); dirty = true;
    if (x.my_chat_member) { const s = x.my_chat_member.new_chat_member?.status, c = String(x.my_chat_member.chat.id); if ((s === 'kicked' || s === 'left') && st.subs[c]) st.subs[c].off = true; continue; }
    const m = x.message; if (!m || !m.chat || m.chat.type !== 'private' || typeof m.text !== 'string') continue;
    if (/^\/(now|digest|сводка)\b/i.test(m.text.trim()) && st.subs[String(m.chat.id)] && !st.subs[String(m.chat.id)].off) {
      try { const [sc, ev] = await Promise.all(['scores', 'events'].map(f => fetch(`https://pumpfiction.cc/sig/${f}.json?` + Date.now()).then(r => r.json()))); await api('sendMessage', { chat_id: m.chat.id, text: digest(st.subs[String(m.chat.id)], sc.assets, ev.list || [], Math.floor(Date.now() / 1000), 70), parse_mode: 'HTML', disable_web_page_preview: true }); n++; } catch (e) { log('now:', e.message); }
      continue;
    }
    const reply = handle(st, m.chat.id, m.text, TK, Math.floor(Date.now() / 1000));
    if (reply) { await api('sendMessage', { chat_id: m.chat.id, text: reply, disable_web_page_preview: true }); n++; }
  }
  if (dirty && Date.now() - savedAt > 60e3) await save();
}
await save();
log('готово, ответов', n);
