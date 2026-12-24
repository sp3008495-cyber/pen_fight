import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io as createClient, type Socket } from 'socket.io-client';
import { createPenFightServer, type CreatedServer } from '../server/src/index.js';
import type { MatchSnapshot, OnlineRoomState } from '../shared/src/index.js';

interface TestClient {
  socket: Socket;
  playerId: string;
  sessionToken: string;
  latestRoom: OnlineRoomState | null;
  latestSnapshot: MatchSnapshot | null;
}

function connectClient(url: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = createClient(url, { transports: ['websocket'], forceNew: true });
    s.once('connect', () => resolve(s));
    s.once('connect_error', reject);
  });
}

function waitFor<T>(predicate: () => T | null | undefined | false, timeoutMs = 4000): Promise<T> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const val = predicate();
      if (val) {
        clearInterval(timer);
        resolve(val);
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error('waitFor timed out'));
      }
    }, 25);
  });
}

describe('Online Multiplayer Socket.IO Server', () => {
  let server: CreatedServer;
  let url: string;
  const openSockets: Socket[] = [];

  beforeAll(async () => {
    // Use short 800ms reconnect grace in test so we can verify both reconnect and timeout
    server = createPenFightServer({ reconnectGraceMs: 800 });
    const port = await server.start(0);
    url = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    for (const s of openSockets) {
      if (s.connected) s.disconnect();
    }
    await server.close();
  });

  async function spawnClient(): Promise<TestClient> {
    const socket = await connectClient(url);
    openSockets.push(socket);
    const tc: TestClient = {
      socket,
      playerId: '',
      sessionToken: '',
      latestRoom: null,
      latestSnapshot: null,
    };
    socket.on('room:state', (room: OnlineRoomState) => {
      tc.latestRoom = room;
    });
    socket.on('match:snapshot', (snap: MatchSnapshot) => {
      tc.latestSnapshot = snap;
    });
    return tc;
  }

  it('allows 5 devices to join one 6-char room, select pens, play shots, reconnect, and migrate host', async () => {
    const clients = await Promise.all([
      spawnClient(),
      spawnClient(),
      spawnClient(),
      spawnClient(),
      spawnClient(),
    ]);

    // Host creates room
    const createRes = await new Promise<{
      ok: boolean;
      code: string;
      playerId: string;
      sessionToken: string;
    }>((resolve) => {
      clients[0].socket.emit('room:create', { nickname: 'HostOne' }, resolve);
    });
    expect(createRes.ok).toBe(true);
    expect(createRes.code).toHaveLength(6);
    clients[0].playerId = createRes.playerId;
    clients[0].sessionToken = createRes.sessionToken;

    // 4 more devices join the room (total 5)
    for (let i = 1; i < 5; i++) {
      const joinRes = await new Promise<{
        ok: boolean;
        playerId: string;
        sessionToken: string;
      }>((resolve) => {
        clients[i].socket.emit(
          'room:join',
          { code: createRes.code, nickname: `Friend${i + 1}` },
          resolve
        );
      });
      expect(joinRes.ok).toBe(true);
      clients[i].playerId = joinRes.playerId;
      clients[i].sessionToken = joinRes.sessionToken;
    }

    await waitFor(() => clients[4].latestRoom?.players.length === 5);

    // 6th player should be rejected (max 5)
    const extra = await spawnClient();
    const extraRes = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      extra.socket.emit('room:join', { code: createRes.code, nickname: 'Sixth' }, resolve);
    });
    expect(extraRes.ok).toBe(false);
    extra.socket.disconnect();

    // Host sets surface and moves to pen select
    clients[0].socket.emit('room:set_surface', { surfaceId: 'glass-table' });
    clients[0].socket.emit('room:start_pen_select');
    await waitFor(() => clients[4].latestRoom?.phase === 'pen_select');

    // All 5 players choose different pens and ready up
    const penIds = ['ballpoint', 'gel', 'metal', 'sketch', 'bolt-action'];
    clients.forEach((c, idx) => {
      c.socket.emit('room:select_pen', { penId: penIds[idx], ready: true });
    });

    // Match should start automatically and broadcast snapshot to all 5 clients
    await waitFor(() => clients.every((c) => c.latestSnapshot?.phase === 'aiming'));
    expect(clients[0].latestSnapshot!.pens.length).toBe(5);
    expect(clients[0].latestSnapshot!.surfaceId).toBe('glass-table');

    // Active player fires a shot
    const activeId = clients[0].latestSnapshot!.activePlayerId;
    const activeClient = clients.find((c) => c.playerId === activeId)!;
    activeClient.socket.emit('match:shot', { angle: -Math.PI / 2, power: 0.45, touchOffset: 0.5 });

    // Confirm server advances physics (simulating or next player's turn)
    await waitFor(
      () =>
        clients[0].latestSnapshot!.phase === 'simulating' ||
        clients[0].latestSnapshot!.activePlayerId !== activeId
    );

    // Test reconnect within grace window for client 2
    const reconnectTarget = clients[2];
    reconnectTarget.socket.disconnect();
    await waitFor(() => clients[0].latestRoom?.players.find((p) => p.id === reconnectTarget.playerId)?.connected === false);

    const newSocket = await connectClient(url);
    openSockets.push(newSocket);
    const reconRes = await new Promise<{ ok: boolean; playerId?: string; snapshot?: MatchSnapshot | null }>((resolve) => {
      newSocket.emit(
        'room:reconnect',
        { code: createRes.code, sessionToken: reconnectTarget.sessionToken },
        resolve
      );
    });
    expect(reconRes.ok).toBe(true);
    expect(reconRes.playerId).toBe(reconnectTarget.playerId);
    expect(reconRes.snapshot).toBeTruthy();
    reconnectTarget.socket = newSocket;

    // Test host leaving -> host migrates to next player
    clients[0].socket.emit('room:leave');
    await waitFor(() => clients[1].latestRoom && clients[1].latestRoom.hostId !== clients[0].playerId);
    expect(clients[1].latestRoom!.players.length).toBe(4);
    expect(clients[1].latestRoom!.hostId).toBe(clients[1].playerId);

    // Cleanly leave remaining clients
    for (let i = 1; i < 5; i++) {
      clients[i].socket.emit('room:leave');
    }
    await waitFor(() => server.roomManager.getRoomCount() === 0);
  });
});
