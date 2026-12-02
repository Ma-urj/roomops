import { all, insert, run } from '../lib/db.js';
import { GET, POST, DEL, bad, HttpError } from '../lib/http.js';
import { now } from '../lib/util.js';
import { ask, aiConfigured } from '../engine/assistant.js';

GET('/api/assistant', (ctx) => ({
  ai: aiConfigured(),
  messages: all('SELECT role, content, created_at FROM assistant_messages WHERE user_id = ? ORDER BY id DESC LIMIT 40', ctx.user.id).reverse(),
}));

POST('/api/assistant', { role: 'viewer' }, async (ctx) => {
  const message = String(ctx.body.message || '').trim().slice(0, 2000);
  if (!message) throw bad('Ask a question');
  const history = all('SELECT role, content FROM assistant_messages WHERE user_id = ? ORDER BY id DESC LIMIT 10', ctx.user.id).reverse();
  let result;
  try {
    result = await ask(message, history, ctx.org);
  } catch (e) {
    throw new HttpError(502, `Assistant unavailable: ${e.message}`);
  }
  insert('assistant_messages', { user_id: ctx.user.id, role: 'user', content: message, created_at: now() });
  insert('assistant_messages', { user_id: ctx.user.id, role: 'assistant', content: result.reply, created_at: now() });
  return result;
});

DEL('/api/assistant', { role: 'viewer' }, (ctx) => {
  run('DELETE FROM assistant_messages WHERE user_id = ?', ctx.user.id);
  return { ok: true };
});
