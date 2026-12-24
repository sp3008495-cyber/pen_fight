import { io, type Socket } from 'socket.io-client';
import type { MatchEvent, MatchSnapshot, OnlineRoomState, ShotInput } from '@pen-fight/shared';

const SESSION_KEY = 'penfight_online_session';

interface SavedSession {
  code: string;
  sessionToken: string;
  playerId: string;
}

export interface NetworkCallbacks {
  onRoomState: (room: OnlineRoomState) => void;
  onSnapshot: (snapshot: MatchSnapshot) => void;
  onEvents: (events: MatchEvent[]) => void;
  onNotice: (message: string) => void;
  onConnectionChange: (connected: boolean) => void;
}

export class OnlineClient {
  private socket: Socket | null = null;
  private callbacks: NetworkCallbacks;
  public playerId: string | null = null;
  public roomCode: string | null = null;
  public sessionToken: string | null = null;

  constructor(callbacks: NetworkCallbacks) {
    this.callbacks = callbacks;
  }

  private ensureSocket(): Socket {
    if (this.socket) return this.socket;

    // Connect to same origin in production, or VITE_SERVER_URL if hosted separately
    const serverUrl =
      (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_SERVER_URL || undefined;

    this.socket = io(serverUrl, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: 12,
      reconnectionDelay: 1000,
    });

    this.socket.on('connect', () => {
      this.callbacks.onConnectionChange(true);
      // Automatically attempt 30-second session reconnect if we were in a room
      if (this.roomCode && this.sessionToken) {
        this.socket?.emit(
          'room:reconnect',
          { code: this.roomCode, sessionToken: this.sessionToken },
          (res: {
            ok: boolean;
            playerId?: string;
            room?: OnlineRoomState;
            snapshot?: MatchSnapshot | null;
            error?: string;
          }) => {
            if (res.ok && res.room) {
              this.playerId = res.playerId ?? this.playerId;
              this.callbacks.onRoomState(res.room);
              if (res.snapshot) {
                this.callbacks.onSnapshot(res.snapshot);
              }
            } else {
              this.clearSession();
              if (res.error) this.callbacks.onNotice(res.error);
            }
          }
        );
      }
    });

    this.socket.on('disconnect', () => {
      this.callbacks.onConnectionChange(false);
    });

    this.socket.on('room:state', (room: OnlineRoomState) => {
      this.roomCode = room.code;
      this.callbacks.onRoomState(room);
    });

    this.socket.on('match:snapshot', (snap: MatchSnapshot) => {
      this.callbacks.onSnapshot(snap);
    });

    this.socket.on('match:events', (events: MatchEvent[]) => {
      this.callbacks.onEvents(events);
    });

    this.socket.on('room:notice', (payload: { message: string }) => {
      if (payload?.message) this.callbacks.onNotice(payload.message);
    });

    return this.socket;
  }

  public getSavedSession(): SavedSession | null {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as SavedSession;
    } catch {
      return null;
    }
  }

  private saveSession(code: string, sessionToken: string, playerId: string): void {
    this.roomCode = code;
    this.sessionToken = sessionToken;
    this.playerId = playerId;
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ code, sessionToken, playerId }));
    } catch {
      // ignore
    }
  }

  public clearSession(): void {
    this.roomCode = null;
    this.sessionToken = null;
    this.playerId = null;
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore
    }
  }

  public async createRoom(
    nickname: string,
    color: string
  ): Promise<{ ok: boolean; error?: string; room?: OnlineRoomState }> {
    const socket = this.ensureSocket();
    return new Promise((resolve) => {
      socket.emit(
        'room:create',
        { nickname, color },
        (res: {
          ok: boolean;
          error?: string;
          code?: string;
          playerId?: string;
          sessionToken?: string;
          room?: OnlineRoomState;
        }) => {
          if (res.ok && res.code && res.sessionToken && res.playerId) {
            this.saveSession(res.code, res.sessionToken, res.playerId);
          }
          resolve(res);
        }
      );
    });
  }

  public async joinRoom(
    code: string,
    nickname: string,
    color: string
  ): Promise<{ ok: boolean; error?: string; room?: OnlineRoomState }> {
    const socket = this.ensureSocket();
    return new Promise((resolve) => {
      socket.emit(
        'room:join',
        { code: code.trim().toUpperCase(), nickname, color },
        (res: {
          ok: boolean;
          error?: string;
          code?: string;
          playerId?: string;
          sessionToken?: string;
          room?: OnlineRoomState;
        }) => {
          if (res.ok && res.code && res.sessionToken && res.playerId) {
            this.saveSession(res.code, res.sessionToken, res.playerId);
          }
          resolve(res);
        }
      );
    });
  }

  public async tryReconnectSaved(): Promise<{
    ok: boolean;
    room?: OnlineRoomState;
    snapshot?: MatchSnapshot | null;
  }> {
    const saved = this.getSavedSession();
    if (!saved) return { ok: false };
    const socket = this.ensureSocket();
    return new Promise((resolve) => {
      socket.emit(
        'room:reconnect',
        { code: saved.code, sessionToken: saved.sessionToken },
        (res: {
          ok: boolean;
          playerId?: string;
          room?: OnlineRoomState;
          snapshot?: MatchSnapshot | null;
        }) => {
          if (res.ok && res.room) {
            this.saveSession(saved.code, saved.sessionToken, res.playerId ?? saved.playerId);
            resolve({ ok: true, room: res.room, snapshot: res.snapshot });
          } else {
            this.clearSession();
            resolve({ ok: false });
          }
        }
      );
    });
  }

  public setSurface(surfaceId: string): void {
    this.socket?.emit('room:set_surface', { surfaceId });
  }

  public startPenSelect(): void {
    this.socket?.emit('room:start_pen_select');
  }

  public selectPen(penId: string, ready: boolean): void {
    this.socket?.emit('room:select_pen', { penId, ready });
  }

  public forceStartMatch(): void {
    this.socket?.emit('room:force_start_match');
  }

  public sendShot(shot: Omit<ShotInput, 'playerId'>): void {
    this.socket?.emit('match:shot', shot);
  }

  public requestRematch(goToLobby = false): void {
    this.socket?.emit('room:rematch', { goToLobby });
  }

  public leaveRoom(): void {
    this.socket?.emit('room:leave');
    this.clearSession();
  }

  public disconnect(): void {
    this.leaveRoom();
    this.socket?.disconnect();
    this.socket = null;
  }
}
