// The customer's side of the chat. In the pilot this is WhatsApp; this page stands in for it.
const $ = (id) => document.getElementById(id);
const id = location.hash.slice(1);
const OFFLINE = 'Cannot reach the server. Trying again…';
const viewing = new URLSearchParams(location.search).has('view'); // opened from the console: staff must not type as the customer
const STOPPED = { en: 'You have stopped messages from us.', hinglish: 'Aapne hamare messages band kar diye hain.', hi: 'आपने हमारे संदेश बंद कर दिए हैं।', ta: 'எங்கள் செய்திகளை நிறுத்திவிட்டீர்கள்.' };
let last = { messages: [] }, drawn = '';
const sending = []; // what is on its way. Several may be: a STOP must not wait for the answer to the message before it

const time = (x) => new Date(x).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
// A link becomes clickable, but only a plain https one, and always as text, never as HTML.
const addText = (parent, text) => { for (const part of text.split(/(https:\/\/[^\s]+)/)) if (part.startsWith('https://')) Object.assign(add(parent, 'a', '', part), { href: part, target: '_blank', rel: 'noopener' }); else parent.append(part); return parent; };
const add = (parent, tag, className, text) => { const e = document.createElement(tag); e.className = className; e.textContent = text; parent.append(e); return e; };

function draw() {
  const key = JSON.stringify([last, sending]);
  if (key === drawn) return;
  drawn = key;
  const list = $('list'), follow = sending.length || list.scrollHeight - list.scrollTop - list.clientHeight < 80; // do not pull down someone reading older messages
  $('brand').textContent = last.brand || 'Delivery help';
  $('list').replaceChildren();
  for (const m of last.messages) add(addText(add($('list'), 'div', 'b ' + m.who, ''), m.text), 'small', '', (m.who === 'ops' ? 'Delivery team · ' : '') + time(m.at));
  const shown = last.messages.slice(-6).filter((m) => m.who === 'me').map((m) => m.text); // the server saves a message before it answers
  for (const text of sending) if (!shown.includes(text)) add(add($('list'), 'div', 'b me', text), 'small', '', 'sending');
  if (sending.length) add($('list'), 'div', 'note', 'typing…');
  if (last.stopped) add($('list'), 'div', 'note', STOPPED[last.lang] ?? STOPPED.en);
  if (viewing) add($('list'), 'div', 'note', 'This is what the customer sees. Reply from the console.');
  $('form').hidden = Boolean(last.stopped) || viewing;
  if (follow) list.scrollTop = list.scrollHeight;
}
async function load(mine = false) {
  const response = await fetch('/api/chat/' + encodeURIComponent(id));
  if (response.status === 404) { $('error').textContent = 'This chat does not exist. Start a new one from the home page.'; $('form').hidden = true; clearInterval(timer); return; }
  if (!response.ok) throw Error();
  const data = await response.json();
  if (sending.length && !mine) return; // the answer to our own message is on its way
  last = data;
  if (/^Not sent: no connection/.test($('error').textContent) || $('error').textContent === OFFLINE) $('error').textContent = '';
  draw();
}
$('form').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('text').value.trim();
  if (!text) return;
  $('text').value = '';
  $('error').textContent = '';
  sending.push(text);
  draw();
  try {
    const response = await fetch('/api/chat/' + id, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) }).catch(() => { throw Error('no connection. Press Send to try again'); });
    if (!response.ok) throw Error((await response.json().catch(() => ({}))).error ?? 'the server did not answer. Press Send to try again');
  } catch (error) { $('error').textContent = 'Not sent: ' + error.message; $('text').value ||= text; }
  sending.splice(sending.indexOf(text), 1);
  draw(); // even if the next load fails, "typing" must go
  await load(true).catch(() => {});
  $('text').focus();
};
const timer = setInterval(() => { if (!document.hidden) load().catch(() => { if (!sending.length) $('error').textContent ||= OFFLINE; }); }, 4000);
load().catch(() => { $('error').textContent = OFFLINE; });
