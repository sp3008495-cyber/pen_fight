import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { Server } from 'socket.io';
import { RoomManager } from './roomManager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface CreatedServer {
  app: express.Express;
  httpServer: http.Server;
  io: Server;
  roomManager: RoomManager;
  start: (port?: number) => Promise<number>;
  close: () => Promise<void>;
}

export function createPenFightServer(options?: {
  reconnectGraceMs?: number;
  staticDir?: string;
}): CreatedServer {
  const app = express();
  app.use(cors());
  app.use(express.json());

  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST'],
    },
    pingInterval: 10000,
    pingTimeout: 8000,
  });

  const roomManager = new RoomManager(io, options?.reconnectGraceMs);

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, rooms: roomManager.getRoomCount() });
  });

  // Serve built client PWA if available
  const defaultStaticDir = path.resolve(__dirname, '../../client/dist');
  const staticDir = options?.staticDir ?? defaultStaticDir;
  if (fs.existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/socket.io') || req.path.startsWith('/api')) {
        next();
        return;
      }
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  io.on('connection', (socket) => {
    roomManager.attachSocket(socket);
  });

  return {
    app,
    httpServer,
    io,
    roomManager,
    start: (port = Number(process.env.PORT) || 3001) =>
      new Promise((resolve) => {
        httpServer.listen(port, () => {
          const addr = httpServer.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : port;
          resolve(actualPort);
        });
      }),
    close: async () => {
      roomManager.destroyAll();
      await new Promise<void>((resolve) => io.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

// Run directly when executed as main entrypoint
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const server = createPenFightServer();
  server.start().then((port) => {
    console.log(`Pen Fight server listening on http://localhost:${port}`);
  });
}
