import crypto from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import {
  MAX_PLAYERS,
  MIN_PLAYERS,
  PENS,
  PHYSICS_STEP_MS,
  PLAYER_COLORS,
  PenFightMatch,
  RECONNECT_GRACE_MS,
  SURFACES,
  getRandomSurface,
  type MatchEvent,
  type OnlinePlayerInfo,
  type OnlineRoomPhase,
  type OnlineRoomState,
  type PlayerConfig,
  type ShotInput,
} from '@pen-fight/shared';

interface RoomPlayer extends OnlinePlayerInfo {
  socketId: string | null;
  sessionToken: string;
  disconnectTimer: NodeJS.Timeout | null;
}

interface Room {
  code: string;
  phase: OnlineRoomPhase;
  surfaceId: string; // surface id or 'random'
  resolvedSurfaceId: string;
  hostId: string;
  players: RoomPlayer[];
  match: PenFightMatch | null;
  tickTimer: NodeJS.Timeout | null;
  tickCounter: number;
  lastTickAt: number;
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateRoomCode(existing: Set<string>): string {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += CODE_CHARS[crypto.randomInt(0, CODE_CHARS.length)];
    }
    if (!existing.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function sanitizeNickname(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().slice(0, 16);
  return trimmed.length > 0 ? trimmed : fallback;
}

export class RoomManager {
  private io: Server;
  private rooms = new Map<string, Room>();
  private socketToRoom = new Map<string, { code: string; playerId: string }>();
  private reconnectGraceMs: number;

  constructor(io: Server, reconnectGraceMs = RECONNECT_GRACE_MS) {
    this.io = io;
    this.reconnectGraceMs = reconnectGraceMs;
  }

  public getRoomCount(): number {
    return this.rooms.size;
  }

  public destroyAll(): void {
    for (const room of this.rooms.values()) {
      this.cleanupRoom(room);
    }
    this.rooms.clear();
    this.socketToRoom.clear();
  }

  public attachSocket(socket: Socket): void {
    socket.on(
      'room:create',
      (
        payload: { nickname?: string; color?: string },
        ack?: (res: {
          ok: boolean;
          error?: string;
          code?: string;
          playerId?: string;
          sessionToken?: string;
          room?: OnlineRoomState;
        }) => void
      ) => {
        this.leaveCurrentRoom(socket, false);
        const code = generateRoomCode(new Set(this.rooms.keys()));
        const playerId = crypto.randomUUID();
        const sessionToken = crypto.randomBytes(16).toString('hex');
        const chosenColor = this.pickAvailableColor([], payload?.color);

        const player: RoomPlayer = {
          id: playerId,
          nickname: sanitizeNickname(payload?.nickname, 'Player 1'),
          color: chosenColor,
          penId: PENS[0].id,
          penReady: false,
          isHost: true,
          connected: true,
          seatIndex: 0,
          socketId: socket.id,
          sessionToken,
          disconnectTimer: null,
        };

        const room: Room = {
          code,
          phase: 'lobby',
          surfaceId: SURFACES[0].id,
          resolvedSurfaceId: SURFACES[0].id,
          hostId: playerId,
          players: [player],
          match: null,
          tickTimer: null,
          tickCounter: 0,
          lastTickAt: Date.now(),
        };

        this.rooms.set(code, room);
        this.socketToRoom.set(socket.id, { code, playerId });
        socket.join(code);

        const state = this.serializeRoom(room);
        ack?.({ ok: true, code, playerId, sessionToken, room: state });
        this.io.to(code).emit('room:state', state);
      }
    );

    socket.on(
      'room:join',
      (
        payload: { code?: string; nickname?: string; color?: string },
        ack?: (res: {
          ok: boolean;
          error?: string;
          code?: string;
          playerId?: string;
          sessionToken?: string;
          room?: OnlineRoomState;
        }) => void
      ) => {
        const code = String(payload?.code ?? '').trim().toUpperCase();
        const room = this.rooms.get(code);
        if (!room) {
          ack?.({ ok: false, error: 'Room not found. Check the 6-character code.' });
          return;
        }
        if (room.phase !== 'lobby') {
          ack?.({ ok: false, error: 'Match already in progress.' });
          return;
        }
        if (room.players.length >= MAX_PLAYERS) {
          ack?.({ ok: false, error: `Room is full (max ${MAX_PLAYERS} players).` });
          return;
        }

        this.leaveCurrentRoom(socket, false);
        const playerId = crypto.randomUUID();
        const sessionToken = crypto.randomBytes(16).toString('hex');
        const chosenColor = this.pickAvailableColor(room.players, payload?.color);

        const player: RoomPlayer = {
          id: playerId,
          nickname: sanitizeNickname(payload?.nickname, `Player ${room.players.length + 1}`),
          color: chosenColor,
          penId: PENS[room.players.length % PENS.length].id,
          penReady: false,
          isHost: false,
          connected: true,
          seatIndex: room.players.length,
          socketId: socket.id,
          sessionToken,
          disconnectTimer: null,
        };

        room.players.push(player);
        this.reindexSeats(room);
        this.socketToRoom.set(socket.id, { code, playerId });
        socket.join(code);

        const state = this.serializeRoom(room);
        ack?.({ ok: true, code, playerId, sessionToken, room: state });
        this.io.to(code).emit('room:state', state);
        this.io.to(code).emit('room:notice', { message: `${player.nickname} joined the room.` });
      }
    );

    socket.on(
      'room:reconnect',
      (
        payload: { code?: string; sessionToken?: string },
        ack?: (res: {
          ok: boolean;
          error?: string;
          playerId?: string;
          room?: OnlineRoomState;
          snapshot?: ReturnType<PenFightMatch['getSnapshot']> | null;
        }) => void
      ) => {
        const code = String(payload?.code ?? '').trim().toUpperCase();
        const room = this.rooms.get(code);
        if (!room) {
          ack?.({ ok: false, error: 'Room expired or closed.' });
          return;
        }
        const player = room.players.find((p) => p.sessionToken === payload?.sessionToken);
        if (!player) {
          ack?.({ ok: false, error: 'Session expired (30s reconnect window passed).' });
          return;
        }

        if (player.disconnectTimer) {
          clearTimeout(player.disconnectTimer);
          player.disconnectTimer = null;
        }
        if (player.socketId && player.socketId !== socket.id) {
          this.socketToRoom.delete(player.socketId);
        }

        player.socketId = socket.id;
        player.connected = true;
        room.match?.setPlayerConnected(player.id, true);
        this.socketToRoom.set(socket.id, { code, playerId: player.id });
        socket.join(code);

        const state = this.serializeRoom(room);
        const snapshot = room.match ? room.match.getSnapshot() : null;
        ack?.({ ok: true, playerId: player.id, room: state, snapshot });
        this.io.to(code).emit('room:state', state);
        this.io.to(code).emit('room:notice', { message: `${player.nickname} reconnected!` });
      }
    );

    socket.on('room:update_profile', (payload: { nickname?: string; color?: string }) => {
      const ctx = this.getSocketContext(socket);
      if (!ctx || ctx.room.phase !== 'lobby') return;
      const { room, player } = ctx;
      if (payload.nickname !== undefined) {
        player.nickname = sanitizeNickname(payload.nickname, player.nickname);
      }
      if (payload.color !== undefined) {
        const taken = room.players.some((p) => p.id !== player.id && p.color === payload.color);
        if (!taken && PLAYER_COLORS.some((c) => c.hex === payload.color)) {
          player.color = payload.color;
        }
      }
      this.io.to(room.code).emit('room:state', this.serializeRoom(room));
    });

    socket.on('room:set_surface', (payload: { surfaceId?: string }) => {
      const ctx = this.getSocketContext(socket);
      if (!ctx || ctx.player.id !== ctx.room.hostId) return;
      if (ctx.room.phase !== 'lobby' && ctx.room.phase !== 'pen_select') return;
      const surfaceId = String(payload?.surfaceId ?? '');
      if (surfaceId === 'random' || SURFACES.some((s) => s.id === surfaceId)) {
        ctx.room.surfaceId = surfaceId;
        ctx.room.resolvedSurfaceId =
          surfaceId === 'random' ? getRandomSurface().id : surfaceId;
        this.io.to(ctx.room.code).emit('room:state', this.serializeRoom(ctx.room));
      }
    });

    socket.on('room:start_pen_select', () => {
      const ctx = this.getSocketContext(socket);
      if (!ctx || ctx.player.id !== ctx.room.hostId) return;
      const { room } = ctx;
      if (room.phase !== 'lobby') return;
      if (room.players.length < MIN_PLAYERS) return;

      room.resolvedSurfaceId =
        room.surfaceId === 'random' ? getRandomSurface().id : room.surfaceId;
      room.phase = 'pen_select';
      for (const p of room.players) {
        p.penReady = false;
      }
      this.io.to(room.code).emit('room:state', this.serializeRoom(room));
    });

    socket.on('room:select_pen', (payload: { penId?: string; ready?: boolean }) => {
      const ctx = this.getSocketContext(socket);
      if (!ctx || ctx.room.phase !== 'pen_select') return;
      const { room, player } = ctx;
      if (payload.penId && PENS.some((p) => p.id === payload.penId)) {
        player.penId = payload.penId;
      }
      if (typeof payload.ready === 'boolean') {
        player.penReady = payload.ready;
      }
      this.io.to(room.code).emit('room:state', this.serializeRoom(room));

      // Start match automatically when all connected players are ready and at least 2 players exist
      const connected = room.players.filter((p) => p.connected);
      if (connected.length >= MIN_PLAYERS && connected.every((p) => p.penReady)) {
        this.startMatch(room);
      }
    });

    socket.on('room:force_start_match', () => {
      const ctx = this.getSocketContext(socket);
      if (!ctx || ctx.player.id !== ctx.room.hostId || ctx.room.phase !== 'pen_select') return;
      if (ctx.room.players.filter((p) => p.connected).length < MIN_PLAYERS) return;
      this.startMatch(ctx.room);
    });

    socket.on('match:shot', (payload: { angle?: number; power?: number; touchOffset?: number }) => {
      const ctx = this.getSocketContext(socket);
      if (!ctx || ctx.room.phase !== 'playing' || !ctx.room.match) return;
      const { room, player } = ctx;
      if (
        typeof payload?.angle !== 'number' ||
        typeof payload?.power !== 'number' ||
        typeof payload?.touchOffset !== 'number' ||
        !Number.isFinite(payload.angle) ||
        !Number.isFinite(payload.power) ||
        !Number.isFinite(payload.touchOffset)
      ) {
        return;
      }

      const shot: ShotInput = {
        playerId: player.id,
        angle: payload.angle,
        power: payload.power,
        touchOffset: payload.touchOffset,
      };
      const match = room.match!;
      const events = match.submitShot(shot);
      if (events.length > 0) {
        this.broadcastMatchEvents(room, events);
        this.io.to(room.code).emit('match:snapshot', match.getSnapshot());
      }
    });

    socket.on('room:rematch', (payload?: { goToLobby?: boolean }) => {
      const ctx = this.getSocketContext(socket);
      if (!ctx || ctx.room.phase !== 'results') return;
      const { room } = ctx;
      if (room.players.filter((p) => p.connected).length < MIN_PLAYERS) {
        this.io.to(room.code).emit('room:notice', {
          message: 'Need at least 2 players for a rematch.',
        });
        return;
      }
      this.stopMatchLoop(room);
      room.match = null;
      if (payload?.goToLobby) {
        room.phase = 'lobby';
      } else {
        room.resolvedSurfaceId =
          room.surfaceId === 'random' ? getRandomSurface().id : room.surfaceId;
        room.phase = 'pen_select';
        for (const p of room.players) {
          p.penReady = false;
        }
      }
      this.io.to(room.code).emit('room:state', this.serializeRoom(room));
    });

    socket.on('room:leave', () => {
      this.leaveCurrentRoom(socket, true);
    });

    socket.on('disconnect', () => {
      this.handleDisconnect(socket);
    });
  }

  private startMatch(room: Room): void {
    this.stopMatchLoop(room);
    const configs: PlayerConfig[] = room.players.map((p, idx) => ({
      id: p.id,
      nickname: p.nickname,
      color: p.color,
      penId: p.penId,
      seatIndex: idx,
    }));

    room.phase = 'playing';
    room.match = new PenFightMatch(configs, room.resolvedSurfaceId);
    for (const p of room.players) {
      if (!p.connected) {
        room.match.setPlayerConnected(p.id, false);
      }
    }

    this.io.to(room.code).emit('room:state', this.serializeRoom(room));
    this.io.to(room.code).emit('match:snapshot', room.match.getSnapshot());

    room.tickCounter = 0;
    room.lastTickAt = Date.now();
    room.tickTimer = setInterval(() => {
      if (!room.match) return;
      const now = Date.now();
      const dt = Math.min(100, Math.max(1, now - room.lastTickAt));
      room.lastTickAt = now;

      const events = room.match.update(dt);
      if (events.length > 0) {
        this.broadcastMatchEvents(room, events);
      }

      room.tickCounter++;
      const snap = room.match.getSnapshot();
      // Broadcast at 30Hz (every 2 ticks) or immediately when events occur
      if (events.length > 0 || room.tickCounter % 2 === 0) {
        this.io.to(room.code).emit('match:snapshot', snap);
      }

      if (snap.phase === 'match_over' && room.phase === 'playing') {
        room.phase = 'results';
        this.stopMatchLoop(room);
        this.io.to(room.code).emit('room:state', this.serializeRoom(room));
        this.io.to(room.code).emit('match:snapshot', snap);
      }
    }, PHYSICS_STEP_MS);
  }

  private broadcastMatchEvents(room: Room, events: MatchEvent[]): void {
    this.io.to(room.code).emit('match:events', events);
  }

  private handleDisconnect(socket: Socket): void {
    const mapping = this.socketToRoom.get(socket.id);
    if (!mapping) return;
    this.socketToRoom.delete(socket.id);

    const room = this.rooms.get(mapping.code);
    if (!room) return;
    const player = room.players.find((p) => p.id === mapping.playerId);
    if (!player) return;

    player.socketId = null;
    player.connected = false;
    room.match?.setPlayerConnected(player.id, false);

    this.io.to(room.code).emit('room:state', this.serializeRoom(room));
    this.io.to(room.code).emit('room:notice', {
      message: `${player.nickname} disconnected. Waiting 30s to reconnect...`,
    });

    if (player.disconnectTimer) clearTimeout(player.disconnectTimer);
    player.disconnectTimer = setTimeout(() => {
      this.permanentlyRemovePlayer(room, player.id, 'timed out');
    }, this.reconnectGraceMs);
  }

  private leaveCurrentRoom(socket: Socket, explicitQuit: boolean): void {
    const mapping = this.socketToRoom.get(socket.id);
    if (!mapping) return;
    this.socketToRoom.delete(socket.id);
    socket.leave(mapping.code);

    const room = this.rooms.get(mapping.code);
    if (!room) return;
    this.permanentlyRemovePlayer(room, mapping.playerId, explicitQuit ? 'left the room' : 'switched rooms');
  }

  private permanentlyRemovePlayer(room: Room, playerId: string, reason: string): void {
    const idx = room.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return;
    const [removed] = room.players.splice(idx, 1);
    if (removed.disconnectTimer) {
      clearTimeout(removed.disconnectTimer);
      removed.disconnectTimer = null;
    }

    if (room.players.length === 0) {
      this.cleanupRoom(room);
      this.rooms.delete(room.code);
      return;
    }

    // Reassign host if the host left
    let hostMigratedTo: string | null = null;
    if (room.hostId === playerId) {
      const nextHost = room.players.find((p) => p.connected) ?? room.players[0];
      room.hostId = nextHost.id;
      for (const p of room.players) {
        p.isHost = p.id === nextHost.id;
      }
      hostMigratedTo = nextHost.nickname;
    }

    this.reindexSeats(room);

    if (room.match && room.phase === 'playing') {
      const events = room.match.removePlayer(playerId);
      if (events.length > 0) {
        this.broadcastMatchEvents(room, events);
      }
      const snap = room.match.getSnapshot();
      this.io.to(room.code).emit('match:snapshot', snap);
      if (snap.phase === 'match_over') {
        room.phase = 'results';
        this.stopMatchLoop(room);
      }
    } else if (room.phase === 'pen_select') {
      if (room.players.length < MIN_PLAYERS) {
        room.phase = 'lobby';
      } else {
        const connected = room.players.filter((p) => p.connected);
        if (connected.length >= MIN_PLAYERS && connected.every((p) => p.penReady)) {
          this.startMatch(room);
        }
      }
    }

    const msg = hostMigratedTo
      ? `${removed.nickname} ${reason}. ${hostMigratedTo} is now the host.`
      : `${removed.nickname} ${reason}.`;
    this.io.to(room.code).emit('room:state', this.serializeRoom(room));
    this.io.to(room.code).emit('room:notice', { message: msg });
  }

  private getSocketContext(socket: Socket): { room: Room; player: RoomPlayer } | null {
    const mapping = this.socketToRoom.get(socket.id);
    if (!mapping) return null;
    const room = this.rooms.get(mapping.code);
    if (!room) return null;
    const player = room.players.find((p) => p.id === mapping.playerId);
    if (!player) return null;
    return { room, player };
  }

  private pickAvailableColor(existing: RoomPlayer[], preferred?: string): string {
    const used = new Set(existing.map((p) => p.color));
    if (preferred && !used.has(preferred) && PLAYER_COLORS.some((c) => c.hex === preferred)) {
      return preferred;
    }
    const available = PLAYER_COLORS.find((c) => !used.has(c.hex));
    return available ? available.hex : PLAYER_COLORS[existing.length % PLAYER_COLORS.length].hex;
  }

  private reindexSeats(room: Room): void {
    room.players.forEach((p, idx) => {
      p.seatIndex = idx;
    });
  }

  private stopMatchLoop(room: Room): void {
    if (room.tickTimer) {
      clearInterval(room.tickTimer);
      room.tickTimer = null;
    }
  }

  private cleanupRoom(room: Room): void {
    this.stopMatchLoop(room);
    for (const p of room.players) {
      if (p.disconnectTimer) {
        clearTimeout(p.disconnectTimer);
        p.disconnectTimer = null;
      }
    }
  }

  private serializeRoom(room: Room): OnlineRoomState {
    return {
      code: room.code,
      phase: room.phase,
      surfaceId: room.surfaceId,
      resolvedSurfaceId: room.resolvedSurfaceId,
      hostId: room.hostId,
      players: room.players.map((p) => ({
        id: p.id,
        nickname: p.nickname,
        color: p.color,
        penId: p.penId,
        penReady: p.penReady,
        isHost: p.isHost,
        connected: p.connected,
        seatIndex: p.seatIndex,
      })),
    };
  }
}
