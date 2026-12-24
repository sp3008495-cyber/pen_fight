import './styles.css';
import { PenFightApp } from './ui.js';

const root = document.getElementById('app');
if (!root) {
  throw new Error('Root #app element not found');
}

new PenFightApp(root);

// Register Service Worker for installable PWA & offline airplane-mode play
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Service worker registration can fail in restricted dev contexts; offline gameplay still runs
    });
  });
}
