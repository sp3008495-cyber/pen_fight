import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../dist');
const assetsDir = path.join(distDir, 'assets');
const swPath = path.join(distDir, 'sw.js');

if (!fs.existsSync(swPath)) {
  console.warn('dist/sw.js not found, skipping precache injection');
  process.exit(0);
}

const assetFiles = fs.existsSync(assetsDir)
  ? fs.readdirSync(assetsDir).map((f) => `/assets/${f}`)
  : [];

const precache = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon.svg',
  ...assetFiles,
];

let swContent = fs.readFileSync(swPath, 'utf8');
swContent = swContent.replace(
  /const PRECACHE_URLS = \[[\s\S]*?\];/,
  `const PRECACHE_URLS = ${JSON.stringify(precache, null, 2)};`
);
fs.writeFileSync(swPath, swContent, 'utf8');
console.log(`Injected ${precache.length} URLs into dist/sw.js for full offline airplane-mode caching.`);
