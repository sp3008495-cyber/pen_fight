import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const pensJson = fs.readFileSync(path.join(rootDir, 'config/pens.json'), 'utf8');
const surfacesJson = fs.readFileSync(path.join(rootDir, 'config/surfaces.json'), 'utf8');

// Validate JSON parses cleanly
const pens = JSON.parse(pensJson);
const surfaces = JSON.parse(surfacesJson);

const output = `// Auto-generated from shared/config/pens.json and shared/config/surfaces.json
// Edit the JSON files in shared/config/ and run "npm run build:shared".
import type { PenConfig, SurfaceConfig } from './types.js';

export const PENS_DATA: readonly PenConfig[] = ${JSON.stringify(pens, null, 2)} as const;
export const SURFACES_DATA: readonly SurfaceConfig[] = ${JSON.stringify(surfaces, null, 2)} as const;
`;

fs.writeFileSync(path.join(rootDir, 'src/generated-configs.ts'), output, 'utf8');
console.log(`Synced ${pens.length} pens and ${surfaces.length} surfaces from JSON configs.`);
