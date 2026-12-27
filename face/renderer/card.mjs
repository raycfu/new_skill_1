// The caption card that slides out next to the mini face while Ultron listens, thinks or talks.
// renderCard() draws it from a small model; the face page decides what goes in the model:
//   { open, state, text, you, brain, approval: { summary } | null, angry, theme }
const $ = (id) => document.getElementById(id);
const STATE = { listening: 'LISTENING', thinking: 'THINKING', speaking: 'ULTRON', idle: 'ULTRON' };
const PLACEHOLDER = { listening: 'Go ahead. I\'m listening.', thinking: 'Thinking' };
const BRAIN = { cloud: 'CLOUD', local: 'ON THIS MAC', instant: 'INSTANT', none: 'OFFLINE' };

export function renderCard(m = {}) {
  const el = $('card');
  const state = m.state || 'idle';
  el.classList.toggle('open', !!m.open);
  el.dataset.state = state;
  el.classList.toggle('angry', !!m.angry);
  document.body.classList.toggle('jarvis', m.theme === 'jarvis');
  if (!m.open) return; // keep the old text while it fades out
  $('card-state').textContent = STATE[state] || 'ULTRON';
  $('card-brain').textContent = m.brain ? (BRAIN[m.brain] || String(m.brain).toUpperCase()) : '';
  $('card-you').textContent = m.you ? `you: ${m.you}` : '';
  $('card-you').hidden = !m.you;
  const text = m.text || PLACEHOLDER[state] || '';
  $('card-text').textContent = text;
  $('card-text').classList.toggle('placeholder', !m.text);
  $('card-text').classList.toggle('dots', !m.text && state === 'thinking');
  $('card-text').hidden = !text;
  el.classList.toggle('asking', !!m.approval);
  $('card-approval-text').textContent = m.approval ? `Ultron wants to ${m.approval.summary}.` : '';
}


export function setCardAnchor({ side = 'left', v = 'bottom', disc = 112 } = {}) {
  const el = $('card');
  el.dataset.side = side;
  el.dataset.v = v;
  el.style.setProperty('--disc', `${disc}px`);
}

// the card's own window: click-through except over the card itself
export function startCardWindow(bridge) {
  document.body.classList.add('role-card');
  if (!bridge) return;
  let open = false, over = false;
  const setOver = (o) => { if (o !== over) { over = o; bridge.hit(o); } };
  bridge.onCard((m) => { open = !!m.open; renderCard(m); if (!open) setOver(false); });
  bridge.onCardAnchor(setCardAnchor);
  window.addEventListener('mousemove', (e) => {
    const t = document.elementFromPoint(e.clientX, e.clientY);
    setOver(open && !!t && $('card').contains(t));
  });
  document.addEventListener('mouseleave', () => setOver(false));
  $('card-yes').onclick = (e) => { e.stopPropagation(); bridge.cardAction('yes'); };
  $('card-no').onclick = (e) => { e.stopPropagation(); bridge.cardAction('no'); };
  $('card').addEventListener('click', () => { if (!$('card').classList.contains('asking')) bridge.cardAction('dismiss'); });
  window.addEventListener('contextmenu', (e) => e.preventDefault());
}
