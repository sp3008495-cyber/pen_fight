import { PenPhysicsWorld } from './physics.js';
import {
  PHYSICS_STEP_MS,
  ROUNDS_TO_WIN,
  TURN_DURATION_MS,
  type MatchEvent,
  type MatchPhase,
  type MatchSnapshot,
  type PlayerConfig,
  type PlayerMatchState,
  type ShotInput,
} from './types.js';

const MAX_SIMULATION_MS = 7500;
const ROUND_OVER_DELAY_MS = 2400;

export class PenFightMatch {
  private players: PlayerMatchState[];
  private surfaceId: string;
  private world!: PenPhysicsWorld;
  private phase: MatchPhase = 'aiming';
  private roundNumber = 1;
  private activeTurnIndex = 0;
  private roundStartTurnIndex = 0;
  private turnTimeLeftMs = TURN_DURATION_MS;
  private simElapsedMs = 0;
  private roundOverElapsedMs = 0;
  private activeShooterId: string | null = null;
  private roundWinnerId: string | null = null;
  private matchWinnerId: string | null = null;
  private lastEventMessage: string | null = null;
  private replayedCount = 0;
  private accumulatorMs = 0;

  constructor(players: PlayerConfig[], surfaceId: string) {
    if (players.length < 2 || players.length > 5) {
      throw new Error(`PenFightMatch requires 2 to 5 players, got ${players.length}`);
    }
    this.surfaceId = surfaceId;
    this.players = players.map((p, idx) => ({
      id: p.id,
      nickname: p.nickname,
      color: p.color,
      penId: p.penId,
      seatIndex: p.seatIndex ?? idx,
      roundsWon: 0,
      eliminated: false,
      connected: true,
    }));
    this.startRound(false);
  }

  private startRound(isReplay: boolean): void {
    const activeConfigs: PlayerConfig[] = this.players
      .filter((p) => p.connected)
      .map((p) => ({
        id: p.id,
        nickname: p.nickname,
        color: p.color,
        penId: p.penId,
        seatIndex: p.seatIndex,
      }));

    // Reset eliminated status for connected players
    for (const p of this.players) {
      p.eliminated = !p.connected;
    }

    this.world = new PenPhysicsWorld(this.surfaceId, activeConfigs);
    this.phase = 'aiming';
    this.turnTimeLeftMs = TURN_DURATION_MS;
    this.simElapsedMs = 0;
    this.roundOverElapsedMs = 0;
    this.activeShooterId = null;
    this.roundWinnerId = null;

    if (!isReplay) {
      // Rotate who starts each new round for fairness
      this.roundStartTurnIndex = (this.roundNumber - 1) % this.players.length;
    }
    this.activeTurnIndex = this.findNextAliveIndex(this.roundStartTurnIndex - 1);
  }

  public getPhase(): MatchPhase {
    return this.phase;
  }

  public getActivePlayerId(): string {
    return this.players[this.activeTurnIndex]?.id ?? this.players[0].id;
  }

  public submitShot(shot: ShotInput): MatchEvent[] {
    if (this.phase !== 'aiming') return [];
    const activePlayer = this.players[this.activeTurnIndex];
    if (!activePlayer || activePlayer.id !== shot.playerId || activePlayer.eliminated) {
      return [];
    }

    const ok = this.world.applyShot(shot);
    if (!ok) return [];

    this.phase = 'simulating';
    this.simElapsedMs = 0;
    this.activeShooterId = shot.playerId;
    this.lastEventMessage = null;

    return [
      {
        type: 'shot_fired',
        playerId: shot.playerId,
        power: shot.power,
        touchOffset: shot.touchOffset,
      },
    ];
  }

  public setPlayerConnected(playerId: string, connected: boolean): void {
    const p = this.players.find((pl) => pl.id === playerId);
    if (p) {
      p.connected = connected;
    }
  }

  /**
   * Permanently removes a player who quit or timed out during reconnect.
   */
  public removePlayer(playerId: string): MatchEvent[] {
    const idx = this.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return [];
    const player = this.players[idx];
    const events: MatchEvent[] = [];

    player.connected = false;
    if (!player.eliminated) {
      player.eliminated = true;
      this.world.removePen(playerId, 'quit');
      events.push({
        type: 'pen_eliminated',
        playerId,
        reason: 'quit',
        selfFall: false,
      });
    }

    const connectedRemaining = this.players.filter((p) => p.connected);
    if (connectedRemaining.length === 1 && this.phase !== 'match_over') {
      const last = connectedRemaining[0];
      last.roundsWon = ROUNDS_TO_WIN;
      this.matchWinnerId = last.id;
      this.roundWinnerId = last.id;
      this.phase = 'match_over';
      this.lastEventMessage = `${last.nickname} wins by forfeit!`;
      events.push({ type: 'match_won', winnerId: last.id });
      return events;
    }

    if (this.phase === 'aiming') {
      const alive = this.players.filter((p) => !p.eliminated);
      if (alive.length <= 1) {
        events.push(...this.resolveRoundEnd());
      } else if (this.activeTurnIndex === idx) {
        this.advanceTurn(events);
      }
    }

    return events;
  }

  /**
   * Steps the match simulation forward by `deltaMs`.
   * Uses a fixed 1/60s physics timestep so client offline and server online are identical.
   */
  public update(deltaMs: number): MatchEvent[] {
    const events: MatchEvent[] = [];
    if (this.phase === 'match_over') {
      // Still animate falling pens visually if any
      this.stepPhysicsWithAccumulator(deltaMs, events);
      return events;
    }

    if (this.phase === 'aiming') {
      this.turnTimeLeftMs -= deltaMs;
      if (this.turnTimeLeftMs <= 0) {
        const timedOutPlayer = this.players[this.activeTurnIndex];
        this.lastEventMessage = `${timedOutPlayer.nickname} timed out — turn skipped!`;
        events.push({ type: 'turn_timeout', playerId: timedOutPlayer.id });
        this.advanceTurn(events);
      }
      return events;
    }

    if (this.phase === 'round_over') {
      this.stepPhysicsWithAccumulator(deltaMs, events);
      this.roundOverElapsedMs += deltaMs;
      if (this.roundOverElapsedMs >= ROUND_OVER_DELAY_MS) {
        this.roundNumber += 1;
        this.startRound(false);
        this.lastEventMessage = `Round ${this.roundNumber} — Fight!`;
        events.push({ type: 'turn_changed', playerId: this.getActivePlayerId() });
      }
      return events;
    }

    // phase === 'simulating'
    this.simElapsedMs += deltaMs;
    this.stepPhysicsWithAccumulator(deltaMs, events);

    // Sync eliminated state from physics world
    for (const ev of events) {
      if (ev.type === 'pen_eliminated') {
        const p = this.players.find((pl) => pl.id === ev.playerId);
        if (p) {
          p.eliminated = true;
          this.lastEventMessage = ev.selfFall
            ? `${p.nickname} fell off on their own shot!`
            : ev.reason === 'gap'
              ? `${p.nickname} dropped through the gap!`
              : `${p.nickname} knocked off the desk!`;
        }
      }
    }

    const settled = this.world.isSettled() || this.simElapsedMs >= MAX_SIMULATION_MS;
    if (settled) {
      if (this.simElapsedMs >= MAX_SIMULATION_MS) {
        this.world.forceStopAll();
      }
      const aliveIds = this.world.getAlivePlayerIds();
      if (aliveIds.length <= 1) {
        events.push(...this.resolveRoundEnd());
      } else {
        this.phase = 'aiming';
        this.advanceTurn(events);
      }
    }

    return events;
  }

  public skipRoundOverDelay(): void {
    if (this.phase === 'round_over') {
      this.roundOverElapsedMs = ROUND_OVER_DELAY_MS;
    }
  }

  private stepPhysicsWithAccumulator(deltaMs: number, events: MatchEvent[]): void {
    this.accumulatorMs = Math.min(this.accumulatorMs + deltaMs, PHYSICS_STEP_MS * 6);
    while (this.accumulatorMs >= PHYSICS_STEP_MS) {
      const stepEvents = this.world.step(this.activeShooterId);
      if (stepEvents.length > 0) {
        events.push(...stepEvents);
      }
      this.accumulatorMs -= PHYSICS_STEP_MS;
    }
  }

  private resolveRoundEnd(): MatchEvent[] {
    const events: MatchEvent[] = [];
    const aliveIds = this.world.getAlivePlayerIds();

    if (aliveIds.length === 0) {
      // All remaining pens fell on one shot -> replay the round!
      this.replayedCount += 1;
      this.lastEventMessage = `All pens fell! Replaying Round ${this.roundNumber}!`;
      events.push({ type: 'round_replay', roundNumber: this.roundNumber });
      this.startRound(true);
      events.push({ type: 'turn_changed', playerId: this.getActivePlayerId() });
      return events;
    }

    const winnerId = aliveIds[0];
    const winner = this.players.find((p) => p.id === winnerId)!;
    winner.roundsWon += 1;
    this.roundWinnerId = winnerId;

    if (winner.roundsWon >= ROUNDS_TO_WIN) {
      this.matchWinnerId = winnerId;
      this.phase = 'match_over';
      this.lastEventMessage = `${winner.nickname} wins the match!`;
      events.push({ type: 'round_won', winnerId, roundNumber: this.roundNumber });
      events.push({ type: 'match_won', winnerId });
    } else {
      this.phase = 'round_over';
      this.roundOverElapsedMs = 0;
      this.lastEventMessage = `${winner.nickname} wins Round ${this.roundNumber}!`;
      events.push({ type: 'round_won', winnerId, roundNumber: this.roundNumber });
    }

    return events;
  }

  private advanceTurn(events: MatchEvent[]): void {
    this.activeTurnIndex = this.findNextAliveIndex(this.activeTurnIndex);
    this.turnTimeLeftMs = TURN_DURATION_MS;
    events.push({ type: 'turn_changed', playerId: this.getActivePlayerId() });
  }

  private findNextAliveIndex(currentIndex: number): number {
    const n = this.players.length;
    for (let offset = 1; offset <= n; offset++) {
      const idx = (currentIndex + offset + n) % n;
      if (!this.players[idx].eliminated && this.players[idx].connected) {
        return idx;
      }
    }
    return 0;
  }

  public getSnapshot(): MatchSnapshot {
    return {
      phase: this.phase,
      roundNumber: this.roundNumber,
      roundsToWin: ROUNDS_TO_WIN,
      surfaceId: this.surfaceId,
      activePlayerId: this.getActivePlayerId(),
      turnTimeLeftMs: Math.max(0, Math.ceil(this.turnTimeLeftMs)),
      players: this.players.map((p) => ({ ...p })),
      pens: this.world.getPenStates(),
      roundWinnerId: this.roundWinnerId,
      matchWinnerId: this.matchWinnerId,
      lastEventMessage: this.lastEventMessage,
      replayedCount: this.replayedCount,
    };
  }
}
