import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPenFightServer, type CreatedServer } from '../server/src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDist = path.resolve(__dirname, '../client/dist');

describe('Production Server & PWA Offline Asset Verification', () => {
  let server: CreatedServer;
  let baseUrl: string;

  beforeAll(async () => {
    server = createPenFightServer({ staticDir: clientDist });
    const port = await server.start(0);
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await server.close();
  });

  it('serves /api/health, index.html, manifest.webmanifest, and every sw.js precache asset with 200 OK', async () => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { ok: boolean; rooms: number };
    expect(healthJson.ok).toBe(true);

    const swRes = await fetch(`${baseUrl}/sw.js`);
    expect(swRes.status).toBe(200);
    const swText = await swRes.text();

    const match = swText.match(/const PRECACHE_URLS = (\[[\s\S]*?\]);/);
    expect(match).toBeTruthy();
    const urls = JSON.parse(match![1]) as string[];
    expect(urls.length).toBeGreaterThanOrEqual(7);

    // Every single URL in PRECACHE_URLS must return 200 OK so SW install succeeds for airplane mode
    for (const u of urls) {
      const res = await fetch(`${baseUrl}${u}`);
      expect(res.status, `Precache URL ${u} returned ${res.status}`).toBe(200);
    }

    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    const manifest = (await manifestRes.json()) as { name: string; display: string; icons: unknown[] };
    expect(manifest.name).toBe('Pen Fight');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);
  });
});
