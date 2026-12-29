import { mountWa2App } from '@wa2port/ui';

const root = document.getElementById('root');
if (root) {
  mountWa2App(root);
}

// Register shell-only SW in production builds; updates apply automatically on next launch.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
      // Non-fatal in restricted or insecure contexts.
    });
  });
}
