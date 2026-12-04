// Pump Fiction Telegram bot without a server: every update run reads new messages (getUpdates),
// answers commands and keeps subscribers with their watchlists. The subscriber list is published
// with the site, so it is stored encrypted with a key derived from the bot token.
import crypto from 'node:crypto';

const KEY = tok => crypto.createHash('sha256').update('pf-subs:' + tok).digest();
export function seal(tok, obj) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY(tok), iv);
  const d = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), d].map(b => b.toString('base64')).join('.');
}
export function open(tok, s) {
  const [iv, tag, d] = s.split('.').map(x => Buffer.from(x, 'base64'));
  const c = crypto.createDecipheriv('aes-256-gcm', KEY(tok), iv); c.setAuthTag(tag);
  return JSON.parse(Buffer.concat([c.update(d), c.final()]).toString('utf8'));
}

// pure command handling, tested without the network
export function handle(st, chat, text, tokens, now) {
  const T = new Set(tokens), id = String(chat);
  let u = st.subs[id];
  const raw = String(text || '').trim();
  const [cmd0, ...rest] = raw.split(/\s+/); const cmd = (cmd0 || '').toLowerCase().replace(/@\w+$/, '');
  const pick = arr => { const ok = [], bad = []; for (const w of arr.join(' ').split(/[\s,;-]+/).filter(Boolean)) { const k = w.toUpperCase().replace(/^\$/, '').replace(/USDT$/, ''); (T.has(k) ? ok : bad).push(k); } return { ok: [...new Set(ok)], bad }; };
  const wlTxt = w => w.length ? w.join(', ') : 'все токены';
  const HELP = 'Команды:\n/add EVAA JCT — добавить токены в вотчлист\n/del EVAA — убрать\n/list — мой вотчлист\n/all — получать сигналы по всем токенам\n/tokens — какие токены есть\n/stop — отписаться\n\nМожно просто прислать тикеры через пробел — они добавятся в вотчлист. Бот отвечает при ближайшем обновлении данных, это до часа.';
  if (cmd === '/start') {
    const fresh = !u; u = st.subs[id] = u || { w: [], since: now };
    u.off = false;
    if (rest.length) { const { ok } = pick(rest); if (ok.length) u.w = ok; }
    return (fresh ? 'Вы подписаны на сигналы Pump Fiction: накопление, разгрузка, сквиз, рост OI.\n' : 'Подписка активна.\n') + 'Вотчлист: ' + wlTxt(u.w) + '\n\n' + HELP;
  }
  if (!u || u.off) {
    if (cmd === '/stop') return null;
    return 'Чтобы получать сигналы, отправьте /start';
  }
  if (cmd === '/stop') { u.off = true; return 'Вы отписаны. Чтобы вернуться, отправьте /start'; }
  if (cmd === '/help') return HELP;
  if (cmd === '/list') return 'Вотчлист: ' + wlTxt(u.w);
  if (cmd === '/all') { u.w = []; return 'Теперь вы получаете сигналы по всем токенам.'; }
  if (cmd === '/tokens') return 'Токены на платформе (' + tokens.length + '):\n' + [...tokens].sort().join(', ');
  if (cmd === '/del' || cmd === '/remove') {
    const { ok, bad } = pick(rest); if (!ok.length && !bad.length) return 'Напишите, какие убрать: /del EVAA';
    u.w = u.w.filter(k => !ok.includes(k));
    return (u.w.length ? 'Вотчлист: ' + u.w.join(', ') : 'Вотчлист пуст — приходят сигналы по всем токенам.') + (bad.length ? '\nНе найдено: ' + bad.join(', ') : '');
  }
  const words = cmd === '/add' ? rest : cmd.startsWith('/') ? null : [raw];
  if (!words) return 'Не знаю такой команды.\n\n' + HELP;
  const { ok, bad } = pick(words);
  if (!ok.length) return (bad.length ? 'Таких токенов нет на платформе: ' + bad.join(', ') + '\nСписок: /tokens' : 'Напишите тикеры: /add EVAA JCT');
  u.w = [...new Set([...u.w, ...ok])];
  return 'Вотчлист: ' + u.w.join(', ') + (bad.length ? '\nНе найдено: ' + bad.join(', ') : '');
}

export function wants(u, token) { return !u.off && (!u.w.length || u.w.includes(token)); }

export async function sync({ meta, tok, tokens, now, log }) {
  const api = async (m, body) => { const r = await fetch(`https://api.telegram.org/bot${tok}/${m}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return r.json(); };
  let st = { subs: {}, offset: 0, cmds: 0 }, listener = false;
  try { st = open(tok, (await (await import('node:fs/promises')).readFile(new URL('../bot/subs.enc', import.meta.url), 'utf8')).trim()); listener = true; } catch (e) { }
  if (!listener && meta.tgs) { try { st = open(tok, meta.tgs); } catch (e) { log && log('telegram: список подписчиков не расшифрован (сменился токен?), начинаю заново'); } }
  // migrate the single chat found earlier, then remove the plain chat id from public meta
  if (meta.tg && meta.tg.chat) { st.subs[meta.tg.chat] ??= { w: [], since: now }; }
  delete meta.tg;
  if (listener) {
    // the bot workflow answers commands and owns the subscriber file; here we only send signals
    delete meta.tgs;
    const send = async (chat, text) => { const r = await api('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }); await new Promise(r => setTimeout(r, 60)); return !!r.ok; };
    const active = Object.values(st.subs).filter(s => !s.off).length;
    log && log(`telegram: подписчиков ${active} (бот на слушателе)`);
    return { st, send, save: () => { }, active };
  }
  if (st.cmds < 1) {
    await api('setMyCommands', { commands: [['add', 'добавить токены в вотчлист'], ['del', 'убрать токены'], ['list', 'мой вотчлист'], ['all', 'все токены'], ['tokens', 'список токенов'], ['stop', 'отписаться'], ['help', 'помощь']].map(([command, description]) => ({ command, description })) });
    await api('setMyDescription', { description: 'Сигналы Pump Fiction по токенам BNB Chain: накопление, разгрузка, сквиз, рост OI. Нажмите Start и выберите вотчлист. Бот отвечает при ближайшем обновлении данных — до часа.' });
    await api('setMyShortDescription', { short_description: 'Сигналы pumpfiction.cc по вашему вотчлисту' });
    st.cmds = 1;
  }
  const u = await api('getUpdates', { offset: st.offset ? st.offset + 1 : 0, timeout: 0, allowed_updates: ['message', 'my_chat_member'] });
  let n = 0;
  for (const x of (u.ok && u.result) || []) {
    st.offset = Math.max(st.offset || 0, x.update_id);
    if (x.my_chat_member) { const s = x.my_chat_member.new_chat_member && x.my_chat_member.new_chat_member.status, c = String(x.my_chat_member.chat.id); if ((s === 'kicked' || s === 'left') && st.subs[c]) st.subs[c].off = true; continue; }
    const m = x.message; if (!m || !m.chat || m.chat.type !== 'private' || typeof m.text !== 'string') continue;
    const reply = handle(st, m.chat.id, m.text, tokens, now);
    if (reply) { await api('sendMessage', { chat_id: m.chat.id, text: reply, disable_web_page_preview: true }); n++; await new Promise(r => setTimeout(r, 60)); }
  }
  const send = async (chat, text) => { const r = await api('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }); if (!r.ok && r.error_code === 403 && st.subs[chat]) st.subs[chat].off = true; await new Promise(r => setTimeout(r, 60)); return !!r.ok; };
  const save = () => { meta.tgs = seal(tok, st); };
  save();
  const active = Object.values(st.subs).filter(s => !s.off).length;
  log && log(`telegram: подписчиков ${active}, ответов на команды ${n}`);
  return { st, send, save, active };
}
