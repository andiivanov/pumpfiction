// Message to the platform owner (the earliest bot subscriber) when the hourly update fails or the deployed site is incomplete.
// Not every hour: the first failure, then a reminder every 6 failed runs in a row. `--recovered` reports the first success after failures.
import fs from 'node:fs/promises';
import { open } from './tgbot.mjs';
const tok = process.env.TELEGRAM_BOT_TOKEN; if (!tok) process.exit(0);
const recovered = process.argv[2] === '--recovered', msg = process.argv.slice(recovered ? 3 : 2).join(' ');
// consecutive failed update runs before this one (GitHub API; if unavailable, alert as before)
let streak = 0, known = false;
try {
  const repo = process.env.GITHUB_REPOSITORY, me = String(process.env.GITHUB_RUN_ID || '');
  const r = await (await fetch(`https://api.github.com/repos/${repo}/actions/workflows/update.yml/runs?status=completed&per_page=30`, { headers: { authorization: 'Bearer ' + process.env.GH_TOKEN, accept: 'application/vnd.github+json' } })).json();
  for (const run of r.workflow_runs || []) { if (String(run.id) === me) continue; if (run.conclusion === 'failure' || run.conclusion === 'cancelled') streak++; else break; }
  known = Array.isArray(r.workflow_runs);
} catch (e) { }
if (recovered) { if (!known || streak === 0) process.exit(0); }
else if (known && streak > 0 && (streak + 1) % 6 !== 0) { console.log('alert skipped: failure #' + (streak + 1) + ' in a row'); process.exit(0); }
let chat = process.env.TELEGRAM_CHAT_ID || null;
try { const st = open(tok, (await fs.readFile(new URL('../bot/subs.enc', import.meta.url), 'utf8')).trim()); chat ||= (Object.entries(st.subs).filter(([, u]) => !u.off).sort((a, b) => (a[1].since || 0) - (b[1].since || 0))[0] || [])[0]; } catch (e) { }
if (!chat) process.exit(0);
const head = recovered ? `✅ <b>Pump Fiction: обновления восстановлены</b>\nПосле ${streak} неудачных запусков подряд данные снова обновляются.` : `⚠️ <b>Pump Fiction: сбой обновления</b>\n${msg}` + (streak ? `\nНе работает уже ${streak + 1} запусков подряд. Следующее напоминание через 6 часов, о восстановлении напишу.` : `\nПовторять каждый час не буду: напомню через 6 часов, если не починится, и напишу, когда заработает.`);
const text = `${head}\n${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const r = await (await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }) })).json();
console.log('alert sent:', r.ok);
