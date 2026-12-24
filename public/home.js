// "Be the customer": makes a failed delivery in the TMS sandbox, then opens its chat.
const form = document.getElementById('demo'), error = document.getElementById('error');
form.onsubmit = async (e) => {
  e.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  button.textContent = 'Creating the delivery…';
  error.textContent = '';
  try {
    const response = await fetch('/api/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(form))) }).catch(() => { throw Error('No connection. Check your internet and try again.'); });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.id) throw Error(data.error ?? 'The server took too long. Please try again.');
    location.href = '/chat#' + data.id;
  } catch (problem) { error.textContent = problem.message; }
  button.disabled = false;
  button.textContent = 'Start the chat';
};
