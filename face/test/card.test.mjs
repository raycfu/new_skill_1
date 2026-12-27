import test from 'node:test';
import assert from 'node:assert/strict';

// a tiny stand-in for the page, just enough for renderCard()
function fakeDom() {
  const els = {};
  const el = (id) => (els[id] ||= { id, textContent: '', hidden: false, dataset: {}, style: { setProperty() {} },
    _cls: new Set(), classList: { toggle(c, on) { const s = els[id]._cls; (on ?? !s.has(c)) ? s.add(c) : s.delete(c); }, contains(c) { return els[id]._cls.has(c); } } });
  globalThis.document = { getElementById: el, body: el('body') };
  return el;
}

test('card opens with the caption, the question and the brain', async () => {
  const el = fakeDom();
  const { renderCard } = await import('../renderer/card.mjs');
  renderCard({ open: true, state: 'speaking', text: "It's 11:22 AM.", you: 'what time is it', brain: 'cloud' });
  assert.ok(el('card').classList.contains('open'));
  assert.equal(el('card-text').textContent, "It's 11:22 AM.");
  assert.equal(el('card-you').textContent, 'you: what time is it');
  assert.equal(el('card-brain').textContent, 'CLOUD');
});

test('listening without text shows a hint; approval shows YES/NO; closing keeps the old text', async () => {
  const el = fakeDom();
  const { renderCard } = await import('../renderer/card.mjs');
  renderCard({ open: true, state: 'listening' });
  assert.equal(el('card-state').textContent, 'LISTENING');
  assert.match(el('card-text').textContent, /listening/i);
  renderCard({ open: true, state: 'idle', text: 'Send it?', approval: { summary: 'send an email to Sam' } });
  assert.ok(el('card').classList.contains('asking'));
  assert.equal(el('card-approval-text').textContent, 'Ultron wants to send an email to Sam.');
  renderCard({ open: false, state: 'idle' });
  assert.ok(!el('card').classList.contains('open'));
  assert.equal(el('card-text').textContent, 'Send it?');
});

test('the caption card is visible in its own window (not only in screenshots)', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../renderer/style.css', import.meta.url), 'utf8');
  assert.match(css, /body\.role-card #card\s*\{\s*display:\s*block/);
  // nothing may pin the real card to the preview layout (it would override data-side / data-v)
  assert.doesNotMatch(css, /body\.role-card #card,/);
});
