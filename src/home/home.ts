// The home page is static HTML. This module brings in its fonts and styles and, when Kerf
// accounts are on, the sign-in box: Open Kerf and the template cards open it for anyone not
// signed in, and the app sends people here with ?signin when they arrive signed out. An
// emailed link to set a new password opens it too.
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import './home.css';
import { ACCOUNTS, account, serverConfig } from '../account';
import { openSignIn, resetTokenIn, safeNext } from './signin';

if (ACCOUNTS) {
  // a plain click on a link into the app signs in first; a click to open it in a new tab
  // goes to the app, which sends a signed-out visitor back here
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const link = (e.target as Element | null)?.closest?.('a[href^="app/"]');
    if (!link || account()) return;
    e.preventDefault();
    openSignIn({ next: safeNext(link.getAttribute('href'), location.href) });
  });

  const signInBtn = document.querySelector<HTMLButtonElement>('[data-signin]');
  if (signInBtn) {
    signInBtn.hidden = !!account();
    signInBtn.addEventListener('click', () => openSignIn({ view: 'signin', next: 'app/' }));
  }

  // the API key section turns into Kerf Pro; say so until it is on sale
  document.getElementById('key')?.setAttribute('aria-labelledby', 'pro-title');
  void serverConfig().then((cfg) => {
    if (cfg?.pro) return;
    document.querySelectorAll<HTMLElement>('[data-pro-sale]').forEach((el) => { el.hidden = true; });
    document.querySelectorAll<HTMLElement>('[data-pro-soon]').forEach((el) => { el.hidden = false; });
  });

  // an emailed link to set a new password: #reset=… on the home page
  const resetToken = resetTokenIn(location.hash);
  const query = new URLSearchParams(location.search);
  if (resetToken) {
    // keep the token out of the address bar and history once read
    history.replaceState(null, '', location.pathname);
    openSignIn({ view: 'reset', resetToken, next: 'app/' });
  } else if (query.has('signin')) {
    const next = safeNext(query.get('next'), location.href);
    // a reload, or Back from the app, should not open it again
    history.replaceState(null, '', location.pathname + location.hash);
    if (!account()) openSignIn({ next });
  }
}
