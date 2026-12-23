// "Be the customer": makes a failed delivery in the TMS sandbox, then opens its chat.
const form = document.getElementById('demo'), error = document.getElementById('error');
form.onsubmit = async (e) => {
  e.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  button.textContent = 'Creating the delivery…';
  error.textContent = '';
  try {
    const response = await fetch('/api/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(form))) });
    const data = await response.json();
    if (!response.ok) throw Error(data.error);
    location.href = '/chat#' + data.id;
  } catch (problem) { error.textContent = problem.message; }
  button.disabled = false;
  button.textContent = 'Start the chat';
};
