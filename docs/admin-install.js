(() => {
  const button = document.getElementById('installAdmin');
  const status = document.getElementById('installStatus');
  let promptEvent;
  const installed = () => window.matchMedia('(display-mode: standalone)').matches;
  if (installed()) document.getElementById('adminInstall').hidden = true;
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('review-sw.js', {scope: './'}).catch(() => {});
    });
  }
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    promptEvent = event;
    if (!installed()) button.hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    promptEvent = undefined;
    button.hidden = true;
    status.textContent = 'WEPA Admin is installed on this phone.';
  });
  button.addEventListener('click', async () => {
    if (!promptEvent) return;
    const pending = promptEvent;
    promptEvent = undefined;
    button.hidden = true;
    try {
      await pending.prompt();
      const choice = await pending.userChoice;
      status.textContent = choice.outcome === 'accepted' ? 'Installing WEPA Admin…' : 'Installation cancelled. You can also use Chrome’s menu.';
    } catch {
      status.textContent = 'Use Chrome’s ⋮ menu → Add to Home screen → Install app.';
    }
  });
})();
