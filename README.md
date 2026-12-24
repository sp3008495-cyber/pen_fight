# Pen Fight
**[Play Live Here](https://pen-fight-9xsl.onrender.com/)**
The classic top-down school-desk pen flicking game for smartphones and tablets, built with **TypeScript**, **HTML5 Canvas**, **Matter.js**, **Node.js**, **Socket.IO**, and an installable **offline-first PWA**.

## Features

- **2–5 Players in Every Mode**
  - **Play Offline (Pass & Play)**: Share one phone or tablet placed flat between players. No internet, login, or server required after first load. Each player sits at a fixed edge with their HUD and 20-second turn timer rotated to face them—with no board rotation during shots.
  - **Play Online (Private Rooms)**: Create a 6-character private room and share an invite link (`/?room=CODE`). Authoritative Node.js + Socket.IO server runs the exact same shared Matter.js physics engine. Supports **30-second reconnect**, automatic **host migration** when the host leaves, and graceful player quits.
- **Tactile Flick & Spin Physics**
  - Drag back from any point on your pen to aim and set power, then release.
  - Touching the **center** shoots straight; touching near either **end** imparts realistic torque and whip spin.
  - Center-of-mass elimination off desk edges or into surface gaps, self-elimination on your own shot, automatic **round replay** if all remaining pens fall on one shot, and **Best of 3** rounds.
- **20 Original Balanced Pens** (`shared/config/pens.json`)
  - Ballpoint, Gel, Fountain, Marker, Highlighter, Sketch Pen, Metal, Bamboo, Mechanical Pencil, Multicolour Clicker, Mini, Jumbo, Calligraphy Brush, Carpenter Pencil, Capacitive Stylus, Feather Quill, Chalk Stick, Wax Crayon, UV Secret Pen, and Brass Bolt Pen.
  - Every pen is drawn procedurally in Canvas code and balanced across `mass`, `length`, `grip`, `bounce`, and `power`.
- **10 Distinct Surfaces** (`shared/config/surfaces.json`)
  - Wooden Desk (*Spiral Notebook obstacle*), Glass Table, Classroom Bench (*Center Drop Gap*), Marble Slab, Woven Carpet, Chalkboard (*Chalk Duster obstacle*), Plastic Table, Metal Tray (*Partial Raised Rim bumpers*), Frozen Ice (*Slick Melt Patch*), and Rough Concrete.
- **Procedural Audio, Haptics & Installable PWA**
  - Web Audio API surface-specific collision acoustics and Vibration API haptics with persistent toggles.
  - Service Worker (`client/public/sw.js`) pre-caches every built JS, CSS, manifest, and icon asset for full airplane-mode offline play.

## Project Structure

```text
pen-fight/
├── package.json                # Root workspace scripts (build, typecheck, test, start)
├── tsconfig.base.json          # Shared strict TypeScript config
├── shared/                     # Shared physics, rules, and JSON configs (offline + online)
│   ├── config/
│   │   ├── pens.json           # 20 editable pen configs
│   │   └── surfaces.json       # 10 editable surface configs + special features
│   ├── scripts/sync-configs.mjs
│   └── src/
│       ├── types.ts            # Shared types & constants
│       ├── config.ts           # Stat-to-physics mapping
│       ├── seats.ts            # 2-5 player seat edges, HUD rotations & safe spawns
│       ├── physics.ts          # Matter.js world, touch-point spin, surface friction & gaps
│       └── match.ts            # Best-of-3 state machine, 20s timer, all-fall replay
├── server/                     # Authoritative Node.js + Express + Socket.IO server
│   └── src/
│       ├── index.ts            # Express static PWA host + Socket.IO entrypoint
│       └── roomManager.ts      # 6-char rooms, 60Hz sim loop, 30s reconnect, host migration
├── client/                     # Mobile-first Vite + Canvas + PWA frontend
│   ├── public/
│   │   ├── manifest.webmanifest
│   │   ├── sw.js               # Service Worker (auto-injected with built assets)
│   │   └── icons/              # Original SVG + 192px/512px PNG app icons
│   └── src/
│       ├── main.ts             # Bootstrap + Service Worker registration
│       ├── ui.ts               # All 8 mobile screens (Home -> Rematch)
│       ├── renderer.ts         # 60fps Canvas renderer (cached surfaces + 20 pens + aim guide)
│       ├── input.ts            # Touch-first drag-back aiming & touch-offset projection
│       ├── audio.ts            # Procedural Web Audio + Vibration feedback
│       ├── network.ts          # Socket.IO client + sessionStorage 30s auto-reconnect
│       └── styles.css          # Responsive 360px phone -> tablet portrait/landscape CSS
└── tests/
    ├── physics.test.ts         # 20 pens, 10 surfaces, spin, gaps, 20s timer, 2p/5p Best-of-3
    ├── online.test.ts          # 5-client Socket.IO room, shots, reconnect, host migration
    └── server-http.test.ts     # Production server & PWA SW precache 200 OK verification
```

## Local Setup & Development

### Prerequisites
- Node.js 18+ and npm 9+

### Install & Run
```bash
npm install
npm run build
npm start
```
Open `http://localhost:3001` on your computer or phone (over local Wi-Fi using your machine's LAN IP, e.g., `http://192.168.1.x:3001`).

### Live Development Mode (Hot Reload)
Run the server and Vite client in two terminals:
```bash
# Terminal 1 (Authoritative Socket.IO server on :3001)
npm run dev:server

# Terminal 2 (Vite dev server on :5173 with proxy to :3001)
npm run dev:client
```

### Run Tests & Typecheck
```bash
npm run typecheck
npm test
```

## Editing Pens & Surfaces

1. Edit `shared/config/pens.json` or `shared/config/surfaces.json`.
2. Run `npm run build` (which automatically syncs the JSON configs into `shared/src/generated-configs.ts` and rebuilds both client and server).

## Free-Tier Deployment

Because the Express server in `server/` serves both the built PWA (`client/dist`) and Socket.IO WebSockets from a single Node.js process, you can deploy the entire app as **one free web service**—zero CORS headaches and automatic HTTPS (required for PWA install & Service Worker).

### Option A: Render (Free Tier — Simplest)
1. Push this `pen-fight/` directory to a GitHub repository.
2. Create a new **Web Service** on [Render](https://render.com) connected to your repo.
3. Configure:
   - **Runtime**: `Node`
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm start`
   - **Instance Type**: `Free`
4. Click **Deploy**. Render assigns an `https://your-app.onrender.com` URL.
5. Open it on Android/iOS, tap **Add to Home Screen / Install**, and offline mode will work even in airplane mode.

*(Note: Render's free tier sleeps after 15 minutes of inactivity and wakes up in ~30 seconds on the first online request; offline play works instantaneously at any time once installed.)*

### Option B: Fly.io (Free Allowance)
1. Install `flyctl` and run `fly launch` inside `pen-fight/`.
2. Set `PORT=8080` in `fly.toml` (the server automatically reads `process.env.PORT`).
3. Build with `npm install && npm run build` and start with `npm start`, then run `fly deploy`.

### Option C: Split Hosting (Vercel for PWA + Render for Socket.IO)
If you want instant global CDN edge caching for the PWA:
1. Deploy `server/` on Render as above.
2. Deploy `client/` on Vercel with root directory `client`, build command `npm run build --prefix ..`, output directory `dist`, and environment variable `VITE_SERVER_URL=https://your-render-service.onrender.com`.
