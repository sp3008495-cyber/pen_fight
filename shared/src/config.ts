import { PENS_DATA, SURFACES_DATA } from './generated-configs.js';
import type { PenConfig, SurfaceConfig } from './types.js';

export const PENS: readonly PenConfig[] = PENS_DATA;
export const SURFACES: readonly SurfaceConfig[] = SURFACES_DATA;

const penMap = new Map<string, PenConfig>(PENS.map((p) => [p.id, p]));
const surfaceMap = new Map<string, SurfaceConfig>(SURFACES.map((s) => [s.id, s]));

export function getPenById(id: string): PenConfig {
  return penMap.get(id) ?? PENS[0];
}

export function getSurfaceById(id: string): SurfaceConfig {
  return surfaceMap.get(id) ?? SURFACES[0];
}

export function getRandomSurface(rng: () => number = Math.random): SurfaceConfig {
  const idx = Math.floor(rng() * SURFACES.length);
  return SURFACES[Math.min(idx, SURFACES.length - 1)];
}

export interface PenPhysicsParams {
  mass: number;
  lengthPx: number;
  widthPx: number;
  gripFactor: number;    // multiplier on surface friction (0.62 .. 1.66)
  restitution: number;   // 0.22 .. 0.94
  maxImpulse: number;    // max impulse scaled with mass and power
  spinMultiplier: number;
}

export function computePenPhysics(pen: PenConfig): PenPhysicsParams {
  const mass = 0.75 + pen.mass * 0.42;
  const lengthPx = 74 + pen.length * 10.5;
  const widthPx = pen.width;
  const gripFactor = 0.62 + (pen.grip - 1) * 0.115;
  const restitution = 0.22 + (pen.bounce - 1) * 0.08;
  const baseSpeed = 12.5 + pen.power * 1.95;
  const maxImpulse = baseSpeed * Math.pow(mass, 0.88);
  const spinMultiplier = 0.85 + (pen.length / 10) * 0.45;
  return {
    mass,
    lengthPx,
    widthPx,
    gripFactor,
    restitution,
    maxImpulse,
    spinMultiplier,
  };
}
