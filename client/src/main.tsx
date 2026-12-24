import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/global.css';
import './styles/fonts.css';
import './styles/icons.css';
import './components/ui/styles.css';

import { prefetchCurrentRoute } from './lib/routePrefetch';

// A page opened just before a new version went out asks for files that are
// gone. Loading the page again gets the new ones; once a minute at most, so
// that a file which is really missing cannot make it loop.
window.addEventListener('vite:preloadError', (event) => {
  const KEY = 'trustcal:reloaded-at';
  try {
    if (Date.now() - Number(window.sessionStorage.getItem(KEY)) < 60_000) return;
    window.sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return;
  }
  event.preventDefault();
  window.location.reload();
});

/*
 * Start downloading the current route's code before React renders.
 *
 * The pages are lazy-loaded, so a route's chunk would otherwise be
 * requested only after the entry chunk had been downloaded, parsed and
 * executed — a second round trip, in series with the first. Starting the
 * fetch here lets the browser download it in parallel, which is the
 * difference between a chained request and a concurrent one.
 *
 * This runs before `createRoot` on purpose: the earlier the request
 * starts, the more of the download overlaps with the entry chunk's own.
 */
prefetchCurrentRoute();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
