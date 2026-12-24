export const BOARD_WIDTH = 640;
export const BOARD_HEIGHT = 900;
export const TURN_DURATION_MS = 20000;
export const ROUNDS_TO_WIN = 2; // Best of 3 rounds
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 5;
export const RECONNECT_GRACE_MS = 30000;
export const PHYSICS_STEP_MS = 1000 / 60;

export const PLAYER_COLORS = [
  { id: 'crimson', name: 'Crimson', hex: '#e63946', light: '#ff7582', dark: '#9e1c27' },
  { id: 'blue', name: 'Cobalt', hex: '#2563eb', light: '#60a5fa', dark: '#1d4ed8' },
  { id: 'emerald', name: 'Emerald', hex: '#10b981', light: '#6ee7b7', dark: '#047857' },
  { id: 'amber', name: 'Amber', hex: '#f59e0b', light: '#fcd34d', dark: '#b45309' },
  { id: 'violet', name: 'Violet', hex: '#8b5cf6', light: '#c4b5fd', dark: '#5b21b6' },
] as const;

export type PlayerColorHex = (typeof PLAYER_COLORS)[number]['hex'];

export type PenTipStyle = 'cone' | 'needle' | 'nib' | 'chisel' | 'wedge' | 'felt' | 'brush' | 'dome' | 'flat';

export interface PenConfig {
  id: string;
  name: string;
  category: string;
  tagline: string;
  mass: number;   // 1-10
  length: number; // 1-10
  grip: number;   // 1-10
  bounce: number; // 1-10
  power: number;  // 1-10
  width: number;  // px in logical board units
  style: string;
  tipStyle: PenTipStyle;
  clip: boolean;
}

export type SoundProfile = 'wood' | 'glass' | 'stone' | 'soft' | 'chalk' | 'plastic' | 'metal';

export interface SurfaceFeature {
  type: 'obstacle' | 'gap' | 'slippery';
  id: string;
  label: string;
  x: number; // normalized 0..1 of BOARD_WIDTH
  y: number; // normalized 0..1 of BOARD_HEIGHT
  width: number;  // normalized 0..1 of BOARD_WIDTH
  height: number; // normalized 0..1 of BOARD_HEIGHT
  angle: number;  // radians
  restitution?: number;
  frictionMultiplier?: number;
  visual: string;
}

export interface SurfaceConfig {
  id: string;
  name: string;
  tagline: string;
  friction: number;
  angularDamping: number;
  bounce: number;
  soundProfile: SoundProfile;
  visuals: {
    baseColor: string;
    secondaryColor: string;
    accentColor: string;
    borderColor: string;
    pattern: string;
  };
  features: SurfaceFeature[];
}

export type SeatEdge = 'bottom' | 'top' | 'left' | 'right' | 'top-left' | 'top-right';

export interface SeatLayout {
  seatIndex: number;
  edge: SeatEdge;
  hudRotationDeg: number; // 0, 90, 180, -90 so controls face active player
  spawnX: number;
  spawnY: number;
  spawnAngle: number; // radians
}

export interface PlayerConfig {
  id: string;
  nickname: string;
  color: string;
  penId: string;
  seatIndex: number;
}

export interface PenState {
  playerId: string;
  penId: string;
  color: string;
  x: number;
  y: number;
  angle: number;
  vx: number;
  vy: number;
  angularVelocity: number;
  lengthPx: number;
  widthPx: number;
  eliminated: boolean;
  eliminatedReason?: 'edge' | 'gap' | 'quit';
  fallProgress: number; // 0..1 visual fall animation
}

export interface ShotInput {
  playerId: string;
  /** Launch direction in radians (direction the pen will travel) */
  angle: number;
  /** Normalized shot power 0.08..1 */
  power: number;
  /** Normalized touch point along pen axis -1 (tail) .. 0 (center) .. +1 (tip) */
  touchOffset: number;
}

export type MatchPhase = 'aiming' | 'simulating' | 'round_over' | 'match_over';

export interface PlayerMatchState {
  id: string;
  nickname: string;
  color: string;
  penId: string;
  seatIndex: number;
  roundsWon: number;
  eliminated: boolean;
  connected: boolean;
}

export interface MatchSnapshot {
  phase: MatchPhase;
  roundNumber: number;
  roundsToWin: number;
  surfaceId: string;
  activePlayerId: string;
  turnTimeLeftMs: number;
  players: PlayerMatchState[];
  pens: PenState[];
  roundWinnerId: string | null;
  matchWinnerId: string | null;
  lastEventMessage: string | null;
  replayedCount: number;
}

export type MatchEvent =
  | { type: 'shot_fired'; playerId: string; power: number; touchOffset: number }
  | { type: 'collision'; intensity: number; kind: 'pen' | 'obstacle'; x: number; y: number }
  | { type: 'pen_eliminated'; playerId: string; reason: 'edge' | 'gap' | 'quit'; selfFall: boolean }
  | { type: 'turn_timeout'; playerId: string }
  | { type: 'turn_changed'; playerId: string }
  | { type: 'round_replay'; roundNumber: number }
  | { type: 'round_won'; winnerId: string; roundNumber: number }
  | { type: 'match_won'; winnerId: string };

export type OnlineRoomPhase = 'lobby' | 'pen_select' | 'playing' | 'results';

export interface OnlinePlayerInfo {
  id: string;
  nickname: string;
  color: string;
  penId: string;
  penReady: boolean;
  isHost: boolean;
  connected: boolean;
  seatIndex: number;
}

export interface OnlineRoomState {
  code: string;
  phase: OnlineRoomPhase;
  surfaceId: string; // concrete surface id or 'random' in lobby
  resolvedSurfaceId: string;
  hostId: string;
  players: OnlinePlayerInfo[];
}
