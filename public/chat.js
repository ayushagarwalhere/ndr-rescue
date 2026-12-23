// The customer's side of the chat. In the pilot this is WhatsApp; this page stands in for it.
const $ = (id) => document.getElementById(id);
const id = location.hash.slice(1);
const OFFLINE = 'No connection. Trying again…';
let last = { messages: [] }, sending = null, drawn = '';

const time = (x) => new Date(x).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const add = (parent, tag, className, text) => { const e = document.createElement(tag); e.className = className; e.textContent = text; parent.append(e); return e; };

function draw() {
  const key = JSON.stringify([last, sending]);
  if (key === drawn) return;
  drawn = key;
  const list = $('list'), follow = sending || list.scrollHeight - list.scrollTop - list.clientHeight < 80; // do not pull down someone reading older messages
  $('brand').textContent = last.brand || 'Delivery help';
  $('list').replaceChildren();
  for (const m of last.messages) add(add($('list'), 'div', 'b ' + m.who, m.text), 'small', '', (m.who === 'ops' ? 'Delivery team · ' : '') + time(m.at));
  if (sending) {
    add(add($('list'), 'div', 'b me', sending), 'small', '', 'sending');
    add($('list'), 'div', 'note', 'typing…');
  }
  if (last.stopped) add($('list'), 'div', 'note', 'You have stopped messages from us.');
  $('form').hidden = Boolean(last.stopped);
  if (follow) list.scrollTop = list.scrollHeight;
}
async function load() {
  const response = await fetch('/api/chat/' + encodeURIComponent(id));
  if (response.status === 404) { $('error').textContent = 'This chat does not exist. Start a new one from the home page.'; $('form').hidden = true; clearInterval(timer); return; }
  if (!response.ok) return;
  const data = await response.json();
  if (sending) return; // the answer to our own message is on its way
  last = data;
  if ($('error').textContent === OFFLINE) $('error').textContent = '';
  draw();
}
$('form').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('text').value.trim();
  if (!text || sending) return;
  $('text').value = '';
  $('error').textContent = '';
  sending = text;
  draw();
  try {
    const response = await fetch('/api/chat/' + id, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) }).catch(() => { throw Error('no connection. Press Send to try again'); });
    if (!response.ok) throw Error((await response.json()).error);
  } catch (error) { $('error').textContent = 'Not sent: ' + error.message; $('text').value = text; }
  sending = null;
  draw(); // even if the next load fails, "typing" must go
  await load().catch(() => {});
  $('text').focus();
};
const timer = setInterval(() => { if (!document.hidden) load().catch(() => {}); }, 4000);
load().catch(() => { $('error').textContent = OFFLINE; });
