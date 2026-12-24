import { describe, expect, it } from 'vitest';
import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  PENS,
  PenFightMatch,
  PenPhysicsWorld,
  SURFACES,
  TURN_DURATION_MS,
  computePenPhysics,
  getSeatLayouts,
  type PlayerConfig,
} from '../shared/src/index.js';

function simulateSlideDistance(penId: string, surfaceId: string, power = 0.5): number {
  const players: PlayerConfig[] = [
    { id: 'p1', nickname: 'Alice', color: '#e63946', penId, seatIndex: 0 },
    { id: 'p2', nickname: 'Bob', color: '#2563eb', penId: 'ballpoint', seatIndex: 1 },
  ];
  const world = new PenPhysicsWorld(surfaceId, players);
  const start = world.getPenState('p1')!;
  world.applyShot({ playerId: 'p1', angle: 0, power, touchOffset: 0 });
  let steps = 0;
  while (steps < 400 && !world.isSettled()) {
    world.step('p1');
    steps++;
    if (world.getPenState('p1')!.eliminated) {
      return BOARD_WIDTH - start.x;
    }
  }
  const end = world.getPenState('p1')!;
  return Math.hypot(end.x - start.x, end.y - start.y);
}

describe('Pen Fight Shared Configs & Physics', () => {
  it('defines exactly 20 unique original pens with balanced, distinct stats', () => {
    expect(PENS.length).toBe(20);
    const ids = new Set(PENS.map((p) => p.id));
    expect(ids.size).toBe(20);

    const statSignatures = new Set<string>();
    for (const pen of PENS) {
      expect(pen.mass).toBeGreaterThanOrEqual(1);
      expect(pen.mass).toBeLessThanOrEqual(10);
      expect(pen.length).toBeGreaterThanOrEqual(1);
      expect(pen.length).toBeLessThanOrEqual(10);
      expect(pen.grip).toBeGreaterThanOrEqual(1);
      expect(pen.grip).toBeLessThanOrEqual(10);
      expect(pen.bounce).toBeGreaterThanOrEqual(1);
      expect(pen.bounce).toBeLessThanOrEqual(10);
      expect(pen.power).toBeGreaterThanOrEqual(1);
      expect(pen.power).toBeLessThanOrEqual(10);
      const total = pen.mass + pen.length + pen.grip + pen.bounce + pen.power;
      expect(total).toBeGreaterThanOrEqual(24);
      expect(total).toBeLessThanOrEqual(32);

      const phys = computePenPhysics(pen);
      expect(phys.mass).toBeGreaterThan(0);
      expect(phys.lengthPx).toBeGreaterThan(80);
      statSignatures.add(`${pen.mass}-${pen.length}-${pen.grip}-${pen.bounce}-${pen.power}`);
    }
    expect(statSignatures.size).toBe(20);
  });

  it('defines exactly 10 unique surfaces with at least 3 special features', () => {
    expect(SURFACES.length).toBe(10);
    const ids = new Set(SURFACES.map((s) => s.id));
    expect(ids.size).toBe(10);
    const withFeatures = SURFACES.filter((s) => s.features.length > 0);
    expect(withFeatures.length).toBeGreaterThanOrEqual(3);
  });

  it('spawns 2 to 5 players safely on all 10 surfaces without immediate eliminations', () => {
    for (const surface of SURFACES) {
      for (const count of [2, 3, 4, 5]) {
        const players: PlayerConfig[] = Array.from({ length: count }, (_, i) => ({
          id: `p${i + 1}`,
          nickname: `Player ${i + 1}`,
          color: '#e63946',
          penId: PENS[i].id,
          seatIndex: i,
        }));
        const world = new PenPhysicsWorld(surface.id, players);
        for (let step = 0; step < 5; step++) {
          const evs = world.step(null);
          expect(evs.filter((e) => e.type === 'pen_eliminated').length).toBe(0);
        }
        expect(world.getAlivePlayerIds().length).toBe(count);
      }
    }
  });

  it('produces noticeably different behavior across pens (Sketch vs Ballpoint vs Carpenter vs Jumbo)', () => {
    const distSketch = simulateSlideDistance('sketch', 'wooden-desk', 0.4);
    const distBallpoint = simulateSlideDistance('ballpoint', 'wooden-desk', 0.4);
    const distCarpenter = simulateSlideDistance('carpenter', 'wooden-desk', 0.4);
    const distJumbo = simulateSlideDistance('jumbo', 'wooden-desk', 0.4);

    expect(distSketch).toBeGreaterThan(distBallpoint * 1.15);
    expect(distBallpoint).toBeGreaterThan(distCarpenter * 1.15);
    expect(distCarpenter).toBeGreaterThan(distJumbo * 1.1);
  });

  it('produces noticeably different slide distances across surfaces (Ice >> Glass >> Wood >> Concrete >> Carpet)', () => {
    const distIce = simulateSlideDistance('ballpoint', 'ice', 0.35);
    const distGlass = simulateSlideDistance('ballpoint', 'glass-table', 0.35);
    const distWood = simulateSlideDistance('ballpoint', 'wooden-desk', 0.35);
    const distConcrete = simulateSlideDistance('ballpoint', 'rough-concrete', 0.35);
    const distCarpet = simulateSlideDistance('ballpoint', 'carpet', 0.35);

    expect(distIce).toBeGreaterThan(distWood * 1.4);
    expect(distGlass).toBeGreaterThan(distWood * 1.3);
    expect(distWood).toBeGreaterThan(distConcrete * 1.3);
    expect(distConcrete).toBeGreaterThan(distCarpet * 1.05);
  });

  it('imparts spin when flicked at either end and shoots straight from center', () => {
    const players: PlayerConfig[] = [
      { id: 'p1', nickname: 'A', color: '#e63946', penId: 'calligraphy', seatIndex: 0 },
      { id: 'p2', nickname: 'B', color: '#2563eb', penId: 'ballpoint', seatIndex: 1 },
    ];

    const wCenter = new PenPhysicsWorld('wooden-desk', players);
    wCenter.applyShot({ playerId: 'p1', angle: -Math.PI / 2, power: 0.7, touchOffset: 0 });
    const angCenter = wCenter.getPenState('p1')!.angularVelocity;

    const wRightEnd = new PenPhysicsWorld('wooden-desk', players);
    wRightEnd.applyShot({ playerId: 'p1', angle: -Math.PI / 2, power: 0.7, touchOffset: 0.85 });
    const angRight = wRightEnd.getPenState('p1')!.angularVelocity;

    const wLeftEnd = new PenPhysicsWorld('wooden-desk', players);
    wLeftEnd.applyShot({ playerId: 'p1', angle: -Math.PI / 2, power: 0.7, touchOffset: -0.85 });
    const angLeft = wLeftEnd.getPenState('p1')!.angularVelocity;

    expect(Math.abs(angCenter)).toBeLessThan(0.001);
    expect(Math.abs(angRight)).toBeGreaterThan(0.1);
    expect(Math.sign(angRight)).toBe(-Math.sign(angLeft));
  });

  it('eliminates a pen when its center of mass falls into the Classroom Bench gap', () => {
    const players: PlayerConfig[] = [
      { id: 'p1', nickname: 'A', color: '#e63946', penId: 'ballpoint', seatIndex: 0 },
      { id: 'p2', nickname: 'B', color: '#2563eb', penId: 'ballpoint', seatIndex: 1 },
    ];
    const world = new PenPhysicsWorld('classroom-bench', players);
    world.applyShot({ playerId: 'p1', angle: -Math.PI / 2, power: 0.65, touchOffset: 0 });
    let fellInGap = false;
    for (let i = 0; i < 200; i++) {
      const evs = world.step('p1');
      if (evs.some((e) => e.type === 'pen_eliminated' && e.playerId === 'p1' && e.reason === 'gap')) {
        fellInGap = true;
        break;
      }
    }
    expect(fellInGap).toBe(true);
  });

  it('skips turn when 20-second turn timer expires', () => {
    const players: PlayerConfig[] = [
      { id: 'p1', nickname: 'P1', color: '#e63946', penId: 'ballpoint', seatIndex: 0 },
      { id: 'p2', nickname: 'P2', color: '#2563eb', penId: 'gel', seatIndex: 1 },
    ];
    const match = new PenFightMatch(players, 'wooden-desk');
    expect(match.getActivePlayerId()).toBe('p1');
    const evs = match.update(TURN_DURATION_MS + 50);
    expect(evs.some((e) => e.type === 'turn_timeout' && e.playerId === 'p1')).toBe(true);
    expect(match.getActivePlayerId()).toBe('p2');
  });

  it('replays the round when all remaining pens fall on the same shot', () => {
    const players: PlayerConfig[] = [
      { id: 'p1', nickname: 'P1', color: '#e63946', penId: 'metal', seatIndex: 0 },
      { id: 'p2', nickname: 'P2', color: '#2563eb', penId: 'sketch', seatIndex: 1 },
    ];
    const match = new PenFightMatch(players, 'ice');
    match.submitShot({ playerId: 'p1', angle: -Math.PI / 2, power: 1.0, touchOffset: 0 });
    let sawReplay = false;
    for (let i = 0; i < 200; i++) {
      const evs = match.update(100);
      if (evs.some((e) => e.type === 'round_replay')) {
        sawReplay = true;
        break;
      }
    }
    expect(sawReplay).toBe(true);
    const snap = match.getSnapshot();
    expect(snap.roundNumber).toBe(1);
    expect(snap.replayedCount).toBe(1);
    expect(snap.players.every((p) => p.roundsWon === 0 && !p.eliminated)).toBe(true);
  });

  it('completes a Best-of-3 match cleanly for 2 players and 5 players', () => {
    for (const count of [2, 5]) {
      const players: PlayerConfig[] = Array.from({ length: count }, (_, i) => ({
        id: `p${i + 1}`,
        nickname: `P${i + 1}`,
        color: '#e63946',
        penId: PENS[i].id,
        seatIndex: i,
      }));
      expect(getSeatLayouts(count).length).toBe(count);

      const match = new PenFightMatch(players, 'glass-table');
      let safetySteps = 0;

      while (match.getPhase() !== 'match_over' && safetySteps < 6000) {
        safetySteps++;
        const snap = match.getSnapshot();
        if (snap.phase === 'aiming') {
          const activeId = snap.activePlayerId;
          const pen = snap.pens.find((p) => p.playerId === activeId)!;
          if (activeId === 'p1') {
            const toCenter = Math.atan2(BOARD_HEIGHT * 0.5 - pen.y, BOARD_WIDTH * 0.5 - pen.x);
            match.submitShot({ playerId: activeId, angle: toCenter, power: 0.08, touchOffset: 0 });
          } else {
            const dx = pen.x < BOARD_WIDTH / 2 ? -1 : 1;
            const dy = pen.y < BOARD_HEIGHT / 2 ? -1 : 1;
            match.submitShot({
              playerId: activeId,
              angle: Math.atan2(dy, dx),
              power: 1.0,
              touchOffset: 0,
            });
          }
        } else if (snap.phase === 'round_over') {
          match.skipRoundOverDelay();
        }
        match.update(100);
      }

      const finalSnap = match.getSnapshot();
      expect(finalSnap.phase).toBe('match_over');
      expect(finalSnap.matchWinnerId).toBe('p1');
      const winner = finalSnap.players.find((p) => p.id === 'p1')!;
      expect(winner.roundsWon).toBe(2);
    }
  });
});
