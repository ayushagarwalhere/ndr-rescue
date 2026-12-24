// The ops console. Plain browser JavaScript, no framework and no build step.
// It asks the server for the list and the open conversation every 5 seconds, and redraws only what changed.
const $ = (selector) => document.querySelector(selector);
// h('b', { className: 'x' }, 'text') makes an element. Text always goes in as text, never as HTML.
function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) key in element ? (element[key] = value) : element.setAttribute(key, value);
  element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

// ---------- words for the screen ----------
const LANG = { en: 'English', hinglish: 'Hinglish', hi: 'Hindi', ta: 'Tamil' };
const STATE = { new: 'Not contacted', open: 'Waiting for customer', confirming: 'Waiting for a yes', done: 'Resolved', closed: 'Closed politely', opted_out: 'Said STOP' };
const OUTCOME = { reattempt: 'Re-attempt booked', address: 'Address fixed', prepaid: 'Switched to online', rto: 'Returning' };
const LABEL = { COD: 'Cash on delivery', COD_NOT_READY: 'Cash not ready', PREPAID: 'Paid online', PREPAID_PENDING: 'Online payment link sent', RTO_CONFIRMED: 'Returning to brand', NDR: 'Delivery failed' };
const nice = (code) => LABEL[code] || (code || '').toLowerCase().replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
const india = (options) => (x) => new Date(x).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...options });
const when = india({ day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const dayName = india({ weekday: 'short', day: 'numeric', month: 'short' });
const minutesSince = (x) => Math.max(0, Math.round((Date.now() - new Date(x)) / 60000));
const duration = (s) => (s == null ? '–' : s < 90 ? Math.round(s) + ' s' : s < 5400 ? Math.round(s / 60) + ' min' : (s / 3600).toFixed(1) + ' h');
const rupees = (x) => (x == null ? '–' : '₹' + x.toFixed(2));

// ---------- talking to the server ----------
let token = sessionStorage.token, who = localStorage.who || '';
let open = location.hash.slice(1), limit = 50;

const OFFLINE = 'You are offline, or the server cannot be reached. What you see may be old. Trying again…';
async function api(path, body, password) {
  const response = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(password ? { 'x-ops-password': encodeURIComponent(password) } : { 'x-ops-token': token }), 'content-type': 'application/json' },
    body: body && JSON.stringify({ who, ...body }),
  }).catch(() => { throw Error(OFFLINE); });
  const data = await response.json().catch(() => ({ error: 'The server did not answer properly. Try again.' }));
  if (response.status === 401 && !password) signOut('Your session ended. Enter the password again.');
  if (!response.ok) throw Error(data.error);
  return data;
}

// ---------- signing in ----------
let timers = [];
function signOut(message = '') {
  $('#brandsDialog').close(); // it would cover the sign-in form
  delete sessionStorage.token;
  token = undefined;
  timers.forEach(clearInterval);
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#loginError').textContent = message;
  $('#who').value = who;
  $('#password').value = '';
}
$('#signOut').onclick = () => signOut();
$('#login').onsubmit = async (e) => {
  e.preventDefault();
  const password = $('#password').value;
  const before = who;
  who = $('#who').value.trim();
  if (who !== before) { frame = null; drafts.clear(); } // someone else at the same screen: not their chat, not their words
  try {
    ({ token } = await api('ops/login', {}, password));
    sessionStorage.token = token; // the password itself is never stored
    localStorage.who = who;
    begin();
  } catch (error) { $('#loginError').textContent = error.message; }
};
function begin() {
  $('#login').hidden = true;
  $('#password').value = '';
  $('#mine').value = who;
  $('#app').hidden = false;
  const visible = (work) => () => { if (!document.hidden) work(); };
  const tick = () => api('tick', {}).catch(() => {}); // reminders and polling keep running while a console is open
  refresh();
  tick();
  timers = [setInterval(visible(refresh), 5000), setInterval(visible(tick), 60000)];
}

// ---------- the list ----------
const filters = () => new URLSearchParams([...new FormData($('#filters')), ['limit', limit]].filter(([, value]) => value));
$('#filters').oninput = () => { limit = 50; refresh(); };
$('#filters').onsubmit = (e) => e.preventDefault();

let asked = 0, shownAnswer = 0;
async function refresh() {
  const mine = ++asked;
  try {
    const data = await api('ops/list?' + filters());
    if (mine < shownAnswer) return; // a slow answer to an older question
    shownAnswer = mine;
    $('#live').textContent = '';
    fillFilters(data.options);
    drawTiles(data);
    drawReport(data.by);
    drawRows(data.rows, data.shown);
    if (open) await show();
  } catch (error) { $('#live').textContent = error.message; }
}
function fillFilters({ brands, reasons, owners }) {
  const add = (name, values, label = (x) => x) => {
    const select = $(`[name=${name}]`), known = [...select.options].map((o) => o.value);
    for (const value of values || []) if (!known.includes(value)) select.append(h('option', { value }, label(value)));
  };
  add('brand', brands); add('reason', reasons, nice); add('owner', owners);
}

function drawTiles({ metrics: m, options }) {
  const chosen = (name) => $(`[name=${name}]`).selectedOptions[0].text;
  const narrowed = ['reason', 'lang', 'brand'].filter((name) => $(`[name=${name}]`).value).map(chosen);
  $('#counting').textContent = `Counting: ${[chosen('source'), chosen('days').toLowerCase(), ...narrowed].join(', ')}. Search, status and owner do not change these numbers.`;
  const tiles = [
    ['Customers waiting', m.waiting, 'Wrote to us and nobody has answered yet. Press to see only these', 'waiting'],
    ['Need the desk', m.needs_desk, 'The agent stopped and asked for a person. Press to see only these', 'queue'],
    ['Contacted', m.contacted, 'Customers who got a first message'],
    ['Messaged in 30 min', m.contacted ? Math.round((100 * m.fast) / m.contacted) + '%' : '–', 'First message within 30 minutes of the failed attempt. Pilot target: 95%'],
    ['Replied', m.replied, 'Contacted customers who wrote back'],
    ['Resolved', m.resolved, 'A new delivery or a return is booked in the TMS'],
    ['Rescued', m.rescued_pct == null ? '–' : m.rescued_pct + '%', 'Share of contacted shipments the TMS shows as booked to go out again. Agreed, not yet delivered.'],
    ['Returning', m.returned + (m.returned_pct == null ? '' : ` (${m.returned_pct}%)`), 'The customer or the desk confirmed the return. In brackets: share of contacted shipments'],
    ['Median time to resolve', duration(m.median_seconds), 'From first message to booking. Pilot target: under 2 hours'],
    ['Cost per rescue', rupees(m.cost_per_rescue), 'Estimate: messages and AI, divided by rescued shipments. Desk time is not included. Pilot target: under ₹10'],
    ['Older backlog', options.backlog, 'Failures from before we started. Not contacted automatically'],
  ];
  $('#meanings').replaceChildren(...tiles.flatMap(([name, , title]) => [h('dt', {}, name), h('dd', {}, title.replace(/ Press to see only these$/, ''))]));
  const focused = document.activeElement?.dataset?.filter;
  $('#tiles').replaceChildren(...tiles.map(([name, value, title, filter]) => {
    const tile = h(filter ? 'button' : 'div', { className: 'tile', title }, h('b', {}, String(value)), h('span', {}, name));
    if (filter) {
      const box = $(`[name=${filter}]`);
      tile.dataset.filter = filter;
      tile.setAttribute('aria-pressed', String(box.checked));
      tile.onclick = () => { box.checked = !box.checked; limit = 50; refresh(); };
    }
    return tile;
  }));
  if (focused) $(`[data-filter=${focused}]`).focus();
}

function drawReport(rows) {
  const percent = (r) => (r.contacted ? Math.round((100 * r.rescued) / r.contacted) + '%' : '–');
  const table = (title, key) => h('table', {},
    h('thead', {}, h('tr', {}, ...[title, 'Contacted', 'Rescued', 'Returning', 'Rescued %'].map((t) => h('th', {}, t)))),
    h('tbody', {}, ...rows.filter((r) => r[key]).map((r) => h('tr', {}, ...[nice(r[key]) === r[key] ? r[key] : key === 'brand' ? r[key] : nice(r[key]), r.contacted, r.rescued, r.returned, percent(r)].map((x) => h('td', {}, String(x)))))));
  $('#report').replaceChildren(table('Reason', 'reason'), table('Brand', 'brand'));
}

function tag(c) {
  if (c.waiting_since) return h('span', { className: 'tag bad' }, `Waiting ${duration(60 * minutesSince(c.waiting_since))}${c.owner ? ' · ' + c.owner : ''}`);
  if (c.state === 'opted_out') return h('span', { className: 'tag' + (c.needs_human ? ' warn' : '') }, STATE.opted_out + (c.needs_human ? ', needs desk' : ''));
  if (c.owner && c.state !== 'done') return h('span', { className: 'tag warn' }, 'With ' + c.owner);
  if (c.needs_human) return h('span', { className: 'tag warn' }, 'Needs desk' + (c.desk_since ? ' · ' + duration(60 * minutesSince(c.desk_since)) : ''));
  // Green only when nothing is left to do: with the address fixed but no day booked, the customer still has to choose one.
  if (c.state !== 'done' && ['address', 'prepaid'].includes(c.outcome)) return h('span', { className: 'tag warn' }, OUTCOME[c.outcome] + ', no day yet');
  return h('span', { className: 'tag' + (OUTCOME[c.outcome] && c.outcome !== 'rto' ? ' good' : '') }, OUTCOME[c.outcome] || STATE[c.state]);
}
let drawnRows = '';
function drawRows(rows, total) {
  const key = JSON.stringify([rows, open, total, rows.map((r) => minutesSince(r.waiting_since || r.desk_since || Date.now()))]);
  if (key === drawnRows) return;
  drawnRows = key;
  const box = $('#rows'), scroll = box.scrollTop, focused = document.activeElement?.dataset?.id;
  box.replaceChildren(
    h('p', { className: 'count' }, rows.length < total ? `Showing ${rows.length} of ${total}` : `${total} conversation${total === 1 ? '' : 's'}`),
    ...rows.map((c) => {
      const row = h('button', { className: 'row', 'aria-current': String(c.id === open), onclick: () => choose(c.id) },
        h('div', {}, h('strong', {}, c.name), tag(c)),
        h('div', {}, h('span', {}, `${c.brand} · ${nice(c.reason)}`), h('time', {}, when(c.at))),
        h('p', {}, c.last || c.item));
      row.dataset.id = c.id;
      return row;
    }),
    ...(rows.length ? [] : [h('p', { className: 'count' }, 'No conversations match these filters.')]),
    ...(rows.length < total && rows.length < 500 ? [h('button', { className: 'plain more', onclick: () => { limit += 100; refresh(); } }, 'Show more')] : []));
  if (focused) box.querySelector(`[data-id="${focused}"]`)?.focus({ preventScroll: true });
  box.scrollTop = scroll;
}
function choose(id) {
  if (id !== open) history.pushState(null, '', id ? '#' + id : location.pathname); // so the phone's Back button returns to the list
  openChat(id);
  if (id) $('#view').focus();
}
window.onpopstate = () => { if (token) openChat(location.hash.slice(1)); };
function openChat(id) {
  open = id;
  if (!id) empty('Pick a conversation');
  else if (frame?.id !== id) empty('Loading…', true);
  document.body.classList.toggle('chatting', Boolean(id)); // on a phone: show the chat instead of the list
  drawnRows = '';
  refresh();
}

// On a phone this can fill the screen, so it always has a way back.
function empty(text, back = false) {
  frame = null;
  $('#view').className = 'empty';
  $('#view').replaceChildren(h('p', { role: 'status' }, text), ...(back ? [h('button', { className: 'plain back', onclick: () => choose('') }, 'Back')] : []));
}

// ---------- one conversation ----------
// The frame is built once per conversation. Refreshes change the parts inside, so a half-written
// reply or a half-filled form is never touched.
let frame = null;
const drafts = new Map(); // half-written replies, kept when someone looks at another chat
async function show() {
  const id = open;
  let c;
  try { c = await api('ops/conv/' + id); } catch (error) {
    if (id !== open) return;
    if (frame?.id === id) frame.error.textContent = error.message; // keep what is on the screen, and any half-filled form
    else empty(error.message, true);
    return;
  }
  if (id !== open) return;
  if (frame?.id !== id) frame = buildFrame(id);
  if (frame.error.textContent === OFFLINE || (frame.error.textContent === SAVED && !c.draft.waiting)) frame.error.textContent = '';
  const key = JSON.stringify(c);
  if (frame.key === key) return;
  // Follow new messages, but do not pull someone down who is reading older ones.
  const follow = !frame.key || frame.talk.scrollHeight - frame.talk.scrollTop - frame.talk.clientHeight < 60;
  frame.key = key;
  drawHead(c);
  drawTalk(c);
  drawReply(c);
  drawShipment(c);
  drawForm(c);
  drawTimeline(c);
  if (follow) frame.talk.scrollTop = frame.talk.scrollHeight;
}
function buildFrame(id) {
  const part = (className, tagName = 'div', props = {}) => h(tagName, { className, ...props });
  const f = { id, head: part('head'), talk: part('bubbles', 'div', { tabIndex: 0, role: 'log', 'aria-label': 'Messages' }), note: part('note-line', 'p'), error: part('error', 'p', { role: 'alert' }), reply: part('replybox'), shipment: part(''), form: part(''), timeline: part('') };
  $('#view').className = '';
  $('#view').replaceChildren(
    h('div', { className: 'talk' }, f.head, f.talk, h('div', {}, f.note, f.error, f.reply)),
    h('div', { className: 'side' }, f.shipment, f.form, f.timeline));
  return f;
}
const SAVED = 'The TMS is slow. This is saved and will be sent again automatically.';
// Runs one desk action, with the button disabled meanwhile, and shows any error next to the chat.
async function run(verb, body = {}, button) {
  const { id, error: message } = frame; // someone may open another chat before the answer comes
  const hadFocus = button && document.activeElement === button; // a disabled button loses the keyboard focus
  if (button) button.disabled = true;
  message.textContent = '';
  try {
    const answer = await api(`ops/conv/${id}/${verb}`, body);
    if (answer.result === 'check') return confirm(answer.why + '\n\nSend it anyway? Your name is saved with it.') ? await run(verb, { ...body, sure: true }) : false;
    if (answer.result === 'pending') message.textContent = SAVED;
    return true;
  } catch (error) { message.textContent = error.message; return false; } finally {
    if (button) button.disabled = false;
    await refresh();
    if (hadFocus && document.activeElement === document.body) (button.isConnected ? button : frame?.head.querySelector('.acts button'))?.focus();
  }
}

function drawHead(c) {
  const button = (text, verb, className = '') => h('button', { className, onclick: (e) => run(verb, {}, e.currentTarget) }, text);
  const mine = c.owner === who, over = c.state === 'opted_out';
  frame.head.replaceChildren(
    h('button', { className: 'plain back', onclick: () => choose('') }, 'Back'),
    h('h2', {}, c.ndr.customer.name), tag(c),
    h('div', { className: 'acts' },
      c.state === 'new' && button('Start the chat', 'contact'),
      c.state !== 'new' && !mine && !over && button(c.owner ? 'Take over from ' + c.owner : 'Take over', 'takeover'),
      over && c.needs_human && button('Mark as handled', 'handled'),
      (mine || (!c.owner && c.needs_human)) && !over && c.state !== 'new' && button('Give back to agent', 'release', 'plain'),
      c.source !== 'eval' && h('a', { href: (c.source === 'pilot' ? '/chat?view#' : '/chat#') + c.id, target: '_blank' }, 'Customer view')));
  frame.note.textContent = c.needs_human || '';
}
function drawTalk(c) {
  const NAME = { ops: 'Desk · ', agent: 'Agent · ', customer: '' };
  // Only what is new is added, so a screen reader reads out the new message and not the whole chat again.
  const drawn = frame.drawn ?? 0;
  if (!drawn) frame.talk.replaceChildren();
  frame.drawn = c.messages.length;
  frame.talk.append(...c.messages.slice(drawn).map((m) =>
    h('div', { className: 'b ' + { customer: '', ops: 'me ops', agent: 'me' }[m.who] }, m.text, h('small', {}, NAME[m.who] + when(m.at)))));
  if (!c.messages.length) frame.talk.append(h('div', { className: 'note' }, 'No messages yet'));
}
function drawReply(c) {
  const kind = c.state === 'opted_out' ? 'stopped' : c.state === 'new' ? 'new' : c.owner && c.owner !== who ? 'other' : 'write';
  if (frame.replyKind !== kind) {
    frame.replyKind = kind;
    const text = { stopped: 'This customer said STOP and cannot be messaged.', new: 'Start the chat to send the first message.', other: `${c.owner} is answering this customer.` }[kind];
    frame.reply.replaceChildren(text ? h('p', {}, text) : h('form', { className: 'reply', onsubmit: sendReply },
      h('textarea', { name: 'text', rows: 2, value: drafts.get(c.id) || '', onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); e.target.form.requestSubmit(); } }, oninput: (e) => drafts.set(c.id, e.target.value), 'aria-label': 'Reply to customer', required: true, maxLength: 1000, autocomplete: 'off' }), h('button', {}, 'Send')));
  }
  const input = frame.reply.querySelector('textarea');
  if (input) input.placeholder = c.owner === who ? 'Reply to customer' : 'Replying takes over from the agent';
}
async function sendReply(e) {
  e.preventDefault();
  const input = e.target.elements.text, sent = input.value, id = frame.id;
  // Cleared only if nothing more was typed while it was being sent.
  if ((await run('message', { text: sent }, e.target.querySelector('button'))) && (drafts.get(id) ?? sent) === sent) { drafts.delete(id); input.value = ''; }
  input.focus();
}

function drawShipment(c) {
  const a = c.tms.address || c.ndr.address, next = c.tms.next_attempt;
  const facts = {
    AWB: c.awb, Brand: c.brand, Item: c.ndr.items?.map((i) => i.name).join(', '), Amount: '₹' + c.ndr.cod_amount, Phone: c.ndr.customer.phone,
    Address: [a.line1, a.landmark, a.city, a.pincode].filter(Boolean).join(', '), 'Failed because': nice(c.reason), 'TMS status': nice(c.tms.status || 'NDR'),
    Payment: nice(c.tms.payment_mode || c.ndr.payment_mode), 'Next attempt': next ? `${dayName(next.date)}, ${next.slot}` : 'None', Language: LANG[c.lang],
  };
  frame.shipment.replaceChildren(h('h3', {}, 'Shipment'), h('dl', {}, ...Object.entries(facts).flatMap(([name, value]) => [h('dt', {}, name), h('dd', {}, value || '–')])));
}

const REFUSED = { SUNDAY: 'no deliveries on Sunday', BAD_DATE: 'day cannot be booked', OUT_OF_RANGE: 'day cannot be booked', SLOT_PASSED: 'that slot is over', NOT_SERVICEABLE: 'we do not deliver to that pincode', NOT_APPLIED: 'it answered OK, but nothing changed' };
const EVENTS = {
  ndr_received: (d) => `Delivery failed${d.attempt ? ` (attempt ${d.attempt})` : ''}: ${nice(d.reason)}${d.remark ? ` (“${d.remark}”)` : ''}`,
  contacted: (d) => `First message sent in ${LANG[d.language] || d.language}`,
  not_contacted: (d) => 'Not contacted: ' + d.why,
  understood: (d) => `Understood by ${d.by}: ${understood(d)}`,
  asked_to_confirm: () => 'Asked the customer to confirm',
  customer_confirmed: () => 'Customer said yes',
  write_requested: (d) => `Sending to TMS: ${change(d)} (by ${d.by})`,
  write_done: (d) => 'TMS updated: ' + change(d) + (d.retried ? ' (after trying again, applied once)' : ''),
  write_waiting: (d) => `TMS did not answer, will try again (${d.error})`,
  write_failed: (d) => `TMS refused: ${change(d)} (${REFUSED[d.error] || d.error})`,
  write_skipped: (d) => `Not sent: ${d.why}`,
  write_dropped: (d) => (d.why ? `Not sent, ${d.why}: ` : d.tried ? 'Replaced while the TMS was not answering: ' : 'Replaced by a newer decision: ') + change(d),
  reminder: () => 'Reminder sent',
  sent_to_desk: (d) => 'Sent to the desk: ' + d.why,
  taken_over: (d) => d.by + ' took over',
  given_back: (d) => d.by + ' gave it back to the agent',
  money_message: (d) => `${d.by} sent a message about money after a warning`,
  closed_politely: () => 'Closed politely',
  handled: (d) => d.by + ' marked it as handled',
  opted_out: (d) => (d.why ? 'Opted out: ' + d.why : 'Customer said STOP'),
};
const MEANING = { yes: 'yes', no: 'no', stop: 'stop messages', rto: 'does not want it', want: 'wants it', prepaid: 'pay online', cash: 'pay cash', human: 'wants a person', money: 'asked for money off', askPay: 'online or cash?', alsoAsked: 'also asked for a delivery', question: 'asked a question', dunno: 'not decided', noLandmark: 'no landmark', offtopic: 'something else', wrongPerson: 'wrong number', abuse: 'angry', damaged: 'damaged parcel', callFirst: 'call first', leaveWith: 'leave with a neighbour or guard', paid: 'says it is paid', thanks: 'thanks', stopHint: 'maybe stop' };
const understood = ({ by, language, date, slot, address, ...flags }) =>
  [date && dayName(date), slot, address && `address (${address.join(', ')})`, ...Object.keys(flags).map((f) => MEANING[f] || f)].filter(Boolean).join(', ') || 'nothing usable';
const change = (d) => ({
  reattempt: () => (d.date ? `delivery on ${dayName(d.date)}, ${d.slot}` : 'delivery day'),
  address: () => 'address ' + [d.line1, d.landmark, d.city, d.pincode].filter(Boolean).join(', '),
  prepaid: () => 'online payment', rto: () => 'return' + (d.reason ? `, ${d.reason}` : ''), opt_out: () => 'opt-out',
}[d.action]?.() || d.action);
function drawTimeline(c) {
  const colour = (kind) => (kind === 'write_done' ? 'w' : /write_(failed|waiting)/.test(kind) ? 'x' : '');
  frame.timeline.replaceChildren(h('h3', {}, 'Timeline'), h('ol', { className: 'timeline' }, ...c.events.toReversed().map((e) =>
    h('li', { className: colour(e.kind) }, h('time', {}, when(e.at)), EVENTS[e.kind]?.(e.detail) || nice(e.kind)))));
}

// ---------- updating the TMS for the customer ----------
function drawForm(c) {
  const allowed = c.state !== 'new' && (!c.owner || c.owner === who);
  const a = c.tms.address || c.ndr.address, stopped = c.state === 'opted_out';
  // Redrawn when the address changes elsewhere, but never while someone is filling it in.
  const key = JSON.stringify([allowed, allowed && a, stopped]);
  if (frame.formKey === key || (allowed && frame.typing)) return;
  const wasOpen = frame.form.querySelector('details')?.open, wasAction = frame.form.querySelector('select')?.value;
  frame.formKey = key;
  if (!allowed) return frame.form.replaceChildren();
  const today = (plus) => new Date(Date.now() + 5.5 * 36e5 + plus * 864e5).toISOString().slice(0, 10);
  const hour = new Date(Date.now() + 5.5 * 36e5).getUTCHours(), ENDS = { morning: 12, afternoon: 16, evening: 21 };
  const slots = (day) => Object.keys(ENDS).filter((s) => day !== today(0) || hour < ENDS[s]).map((s) => [s, nice(s)]); // what is still possible
  const days = [0, 1, 2, 3].map(today).filter((d) => new Date(d).getUTCDay() !== 0 && slots(d).length); // no Sunday deliveries
  const field = (label, name, value, more = {}) => h('label', {}, label, h('input', { name, value: value || '', ...more }));
  const choice = (label, name, options) => h('label', {}, label, h('select', { name }, ...options.map(([value, text]) => h('option', { value }, text))));
  const FIELDS = {
    reattempt: () => {
      const day = choice('Day', 'date', days.map((d) => [d, dayName(d)])), time = choice('Time', 'slot', slots(days[0]));
      day.querySelector('select').onchange = (e) => time.querySelector('select').replaceChildren(...slots(e.target.value).map(([value, text]) => h('option', { value }, text)));
      return [h('div', { className: 'two' }, day, time)];
    },
    address: () => [field('House and street', 'line1', a.line1, { required: true }), field('Landmark', 'landmark', a.landmark), field('Pincode', 'pincode', a.pincode, { required: true, inputMode: 'numeric', pattern: '[1-9][0-9]{5}', title: '6 digits' })],
    prepaid: () => [],
    rto: () => [field('Reason', 'reason', 'Customer refused')],
  };
  const parts = h('div', { className: 'fix' });
  const select = h('select', { name: 'action', 'aria-label': 'Update' },
    ...[['reattempt', 'Book a new delivery'], ['address', 'Correct the address'], c.may_prepay && ['prepaid', 'Switch to online payment'], ['rto', 'Return to brand']].filter(Boolean).map(([value, text]) => h('option', { value }, text)));
  select.onchange = () => parts.replaceChildren(...FIELDS[select.value]());
  if (wasAction) select.value = wasAction;
  if (!select.value) select.value = 'reattempt';
  select.onchange();
  const mine = frame;
  frame.form.replaceChildren(h('details', { open: Boolean(wasOpen) }, h('summary', {}, 'Update the TMS'), h('form', {
    className: 'fix',
    oninput: () => { mine.typing = true; },
    async onsubmit(e) {
      e.preventDefault();
      if (select.value === 'rto' && !confirm('Send this parcel back to the brand?')) return;
      if (await run('action', Object.fromEntries(new FormData(e.target)), e.submitter)) { mine.typing = false; if (frame === mine) drawForm(c); }
    },
  }, select, parts, h('button', {}, 'Send to TMS'), h('p', { className: 'hint' }, stopped ? 'This customer said STOP, so they get no message about it.' : 'The customer gets a message saying what changed.'))));
}

// ---------- brand settings ----------
$('#brandsButton').onclick = async () => {
  $('#brandsDialog').showModal();
  try { $('#brands').replaceChildren(...(await api('ops/brands')).map(brandCard)); } catch (error) { $('#brandsError').textContent = error.message; }
};
const unsaved = () => document.querySelector('[data-unsaved]') && !confirm('Close without saving your changes?');
$('#brandsDialog').oncancel = (e) => { if (unsaved()) e.preventDefault(); };
$('#brandsClose').onclick = () => { if (!unsaved()) $('#brandsDialog').close(); };
const FIELDS_OF = (data) => ({ tone: data.get('tone'), languages: data.getAll('languages'), actions: ['reattempt', ...data.getAll('actions')], auto_contact: data.has('auto_contact') });
function brandCard(b) {
  const box = (name, value, text, on) => h('label', {}, h('input', { type: 'checkbox', name, value, checked: on }), text);
  const save = h('button', { className: 'plain' }, 'Save');
  const card = h('form', {
    className: 'brand',
    oninput: () => { save.textContent = 'Save'; card.dataset.unsaved = '1'; },
    async onsubmit(e) {
      e.preventDefault();
      // Only what this person changed is sent, so it cannot undo what someone else saved meanwhile.
      const now = FIELDS_OF(new FormData(card));
      const changed = Object.fromEntries(Object.entries(now).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key])));
      try {
        const fresh = brandCard({ brand: b.brand, ...(await api('ops/brands/' + encodeURIComponent(b.brand), changed)) });
        card.replaceWith(fresh); // shows what the server kept
        const button = fresh.querySelector('button');
        button.textContent = 'Saved';
        button.focus();
        $('#brandsError').textContent = '';
      } catch (error) { $('#brandsError').textContent = error.message; }
    },
  },
  h('h3', {}, b.brand, b.changed && h('small', {}, `Last changed by ${b.changed.by}, ${when(b.changed.at)}`)),
  h('fieldset', {}, h('legend', {}, 'Contact'), box('auto_contact', '1', 'Message customers automatically', b.auto_contact), h('label', {}, 'Tone', h('select', { name: 'tone' }, ...['friendly', 'formal'].map((t) => h('option', { value: t, selected: t === b.tone }, nice(t)))))),
  h('fieldset', {}, h('legend', {}, 'Languages'), ...Object.entries(LANG).map(([code, name]) => box('languages', code, name, b.languages.includes(code)))),
  h('fieldset', {}, h('legend', {}, 'The agent may, without a person'), ...[['address', 'Correct the address'], ['prepaid', 'Switch to online payment'], ['rto', 'Confirm a return']].map(([value, text]) => box('actions', value, text, b.actions.includes(value)))),
  save);
  const before = FIELDS_OF(new FormData(card));
  return card;
}

document.body.classList.toggle('chatting', Boolean(open));
if (token) begin(); else signOut();
