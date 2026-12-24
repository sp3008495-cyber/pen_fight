import { BOARD_HEIGHT, BOARD_WIDTH, type SeatLayout } from './types.js';

/**
 * Returns seat positions, HUD rotation angles (for pass-and-play around a flat device),
 * and safe starting pen spawn coordinates for 2 to 5 players.
 *
 * Spawn coordinates are chosen to stay well clear of:
 * - board edges (at least 115px inward)
 * - Wooden Desk notebook obstacle (0.78, 0.24)
 * - Classroom Bench center gap (0.50, 0.50, width 0.62, height 0.075)
 * - Chalkboard eraser obstacle (0.24, 0.72)
 * - Metal Tray side bumpers (x = 0.025 and x = 0.975)
 */
export function getSeatLayouts(playerCount: number): SeatLayout[] {
  const count = Math.max(2, Math.min(5, playerCount));
  const w = BOARD_WIDTH;
  const h = BOARD_HEIGHT;

  if (count === 2) {
    return [
      {
        seatIndex: 0,
        edge: 'bottom',
        hudRotationDeg: 0,
        spawnX: w * 0.5,
        spawnY: h * 0.77,
        spawnAngle: 0,
      },
      {
        seatIndex: 1,
        edge: 'top',
        hudRotationDeg: 180,
        spawnX: w * 0.5,
        spawnY: h * 0.23,
        spawnAngle: Math.PI,
      },
    ];
  }

  if (count === 3) {
    return [
      {
        seatIndex: 0,
        edge: 'bottom',
        hudRotationDeg: 0,
        spawnX: w * 0.5,
        spawnY: h * 0.79,
        spawnAngle: 0,
      },
      {
        seatIndex: 1,
        edge: 'top-left',
        hudRotationDeg: 180,
        spawnX: w * 0.30,
        spawnY: h * 0.24,
        spawnAngle: 0.45,
      },
      {
        seatIndex: 2,
        edge: 'top-right',
        hudRotationDeg: 180,
        spawnX: w * 0.62,
        spawnY: h * 0.34,
        spawnAngle: -0.45,
      },
    ];
  }

  if (count === 4) {
    return [
      {
        seatIndex: 0,
        edge: 'bottom',
        hudRotationDeg: 0,
        spawnX: w * 0.52,
        spawnY: h * 0.80,
        spawnAngle: 0,
      },
      {
        seatIndex: 1,
        edge: 'left',
        hudRotationDeg: 90,
        spawnX: w * 0.24,
        spawnY: h * 0.36,
        spawnAngle: Math.PI / 2,
      },
      {
        seatIndex: 2,
        edge: 'top',
        hudRotationDeg: 180,
        spawnX: w * 0.48,
        spawnY: h * 0.20,
        spawnAngle: Math.PI,
      },
      {
        seatIndex: 3,
        edge: 'right',
        hudRotationDeg: -90,
        spawnX: w * 0.76,
        spawnY: h * 0.64,
        spawnAngle: -Math.PI / 2,
      },
    ];
  }

  // 5 players: bottom, left, top-left, top-right, right
  return [
    {
      seatIndex: 0,
      edge: 'bottom',
      hudRotationDeg: 0,
      spawnX: w * 0.52,
      spawnY: h * 0.82,
      spawnAngle: 0,
    },
    {
      seatIndex: 1,
      edge: 'left',
      hudRotationDeg: 90,
      spawnX: w * 0.22,
      spawnY: h * 0.58,
      spawnAngle: Math.PI / 2 - 0.15,
    },
    {
      seatIndex: 2,
      edge: 'top-left',
      hudRotationDeg: 180,
      spawnX: w * 0.28,
      spawnY: h * 0.21,
      spawnAngle: 0.35,
    },
    {
      seatIndex: 3,
      edge: 'top-right',
      hudRotationDeg: 180,
      spawnX: w * 0.62,
      spawnY: h * 0.33,
      spawnAngle: -0.35,
    },
    {
      seatIndex: 4,
      edge: 'right',
      hudRotationDeg: -90,
      spawnX: w * 0.78,
      spawnY: h * 0.64,
      spawnAngle: -Math.PI / 2 + 0.15,
    },
  ];
}
