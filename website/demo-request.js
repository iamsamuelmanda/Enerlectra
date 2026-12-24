(() => {
  const form = document.getElementById('demo-request');
  const status = document.getElementById('demo-status');
  const button = form.querySelector('button');
  const today = new Date();
  form.elements.date.min = new Date(today.getTime() - today.getTimezoneOffset()*60000).toISOString().slice(0,10);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    const data = Object.fromEntries(new FormData(form));
    button.disabled = true;
    status.textContent = 'Sending your request…';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 22000);
    try {
      const response = await fetch(form.action, {method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify(data), signal:controller.signal});
      if (response.status === 400) {
        status.textContent = 'Check your name, company, email, phone and date, then try again.';
      } else if (response.status === 429) {
        status.textContent = 'Too many requests. Please try later or email hello@enerlectra.com.';
      } else if (response.status === 202 && (await response.json()).accepted === true) {
        form.reset();
        form.hidden = true;
        status.textContent = 'Thank you. Your demo request was sent. Our team will email you to arrange a time.';
        status.focus();
      } else throw new Error();
    } catch {
      status.textContent = 'We couldn’t confirm your request. Please retry or email hello@enerlectra.com.';
    } finally {
      clearTimeout(timer);
      button.disabled = false;
    }
  });
  button.disabled = false;
})();
