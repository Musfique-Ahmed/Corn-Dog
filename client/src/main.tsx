import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/global.css';
import './styles/fonts.css';
import './styles/icons.css';
import './components/ui/styles.css';

import { recoverFromMissingFile } from './lib/pageLoad';
import { prefetchCurrentRoute } from './lib/routePrefetch';

window.addEventListener('vite:preloadError', (event) => {
  void recoverFromMissingFile(event.payload);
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
