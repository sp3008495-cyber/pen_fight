import {
  PENS,
  PLAYER_COLORS,
  PenFightMatch,
  SURFACES,
  getPenById,
  getRandomSurface,
  getSeatLayouts,
  getSurfaceById,
  type MatchEvent,
  type MatchSnapshot,
  type OnlineRoomState,
  type PenConfig,
  type PlayerConfig,
  type ShotInput,
} from '@pen-fight/shared';
import { AudioFeedback } from './audio.js';
import { TouchAimController } from './input.js';
import { OnlineClient } from './network.js';
import { PenFightRenderer, drawPenArt } from './renderer.js';

type ScreenId =
  | 'home'
  | 'offline_setup'
  | 'online_entry'
  | 'online_lobby'
  | 'pen_select'
  | 'match'
  | 'results';

interface OfflinePlayerDraft {
  id: string;
  nickname: string;
  color: string;
  penId: string;
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
}

export class PenFightApp {
  private root: HTMLElement;
  private audio = new AudioFeedback();
  private online: OnlineClient;

  private screen: ScreenId = 'home';
  private mode: 'offline' | 'online' = 'offline';
  private errorMessage = '';
  private noticeMessage = '';
  private noticeTimer: number | null = null;
  private installPrompt: BeforeInstallPromptEvent | null = null;

  // Offline setup state
  private offlineCount = 2;
  private offlinePlayers: OfflinePlayerDraft[] = PLAYER_COLORS.map((c, idx) => ({
    id: `offline-${idx + 1}`,
    nickname: `Player ${idx + 1}`,
    color: c.hex,
    penId: PENS[idx % PENS.length].id,
  }));
  private offlineSurfaceChoice = SURFACES[0].id; // or 'random'
  private offlineResolvedSurface = SURFACES[0].id;
  private offlinePenSelectIndex = 0;

  // Online state
  private onlineNickname = 'Player';
  private onlineColor: string = PLAYER_COLORS[0].hex;
  private joinCodeInput = '';
  private roomState: OnlineRoomState | null = null;
  private onlineConnected = false;

  // Active match runtime
  private localMatch: PenFightMatch | null = null;
  private latestSnapshot: MatchSnapshot | null = null;
  private renderer: PenFightRenderer | null = null;
  private input: TouchAimController | null = null;
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private lastTickSecond = -1;
  private resizeListener: (() => void) | null = null;

  constructor(root: HTMLElement) {
    this.root = root;

    this.online = new OnlineClient({
      onRoomState: (room) => {
        this.roomState = room;
        this.errorMessage = '';
        if (this.mode === 'online') {
          if (room.phase === 'lobby' && this.screen !== 'online_lobby') {
            this.stopMatchLoop();
            this.go('online_lobby');
          } else if (room.phase === 'pen_select' && this.screen !== 'pen_select') {
            this.stopMatchLoop();
            this.go('pen_select');
          } else if (room.phase === 'playing' && this.screen !== 'match') {
            this.go('match');
          } else if (room.phase === 'results' && this.screen !== 'results') {
            this.stopMatchLoop();
            this.go('results');
          } else if (this.screen !== 'match') {
            this.renderScreen();
          }
        }
      },
      onSnapshot: (snap) => {
        this.latestSnapshot = snap;
        if (this.screen === 'match') {
          this.updateMatchHudDom(snap);
        }
      },
      onEvents: (events) => {
        this.handleMatchEvents(events);
      },
      onNotice: (msg) => {
        this.showNotice(msg);
      },
      onConnectionChange: (connected) => {
        this.onlineConnected = connected;
        if (this.mode === 'online' && this.screen !== 'match') {
          this.renderScreen();
        }
      },
    });

    window.addEventListener('beforeinstallprompt', (ev) => {
      ev.preventDefault();
      this.installPrompt = ev as BeforeInstallPromptEvent;
      if (this.screen === 'home') this.renderScreen();
    });

    // Deep-link support: ?room=ABCDEF jumps straight to Join Online with code pre-filled
    const params = new URLSearchParams(window.location.search);
    const inviteCode = params.get('room');
    if (inviteCode && /^[A-Za-z0-9]{6}$/.test(inviteCode.trim())) {
      this.mode = 'online';
      this.joinCodeInput = inviteCode.trim().toUpperCase();
      this.screen = 'online_entry';
    }

    this.renderScreen();

    // Attempt automatic reconnect if user refreshed mid-match within 30 seconds
    if (!inviteCode && this.online.getSavedSession()) {
      this.online.tryReconnectSaved().then((res) => {
        if (res.ok && res.room) {
          this.mode = 'online';
          this.roomState = res.room;
          if (res.snapshot) this.latestSnapshot = res.snapshot;
          if (res.room.phase === 'playing') this.go('match');
          else if (res.room.phase === 'pen_select') this.go('pen_select');
          else if (res.room.phase === 'results') this.go('results');
          else this.go('online_lobby');
        }
      });
    }
  }

  private go(next: ScreenId): void {
    if (this.screen === 'match' && next !== 'match') {
      this.stopMatchLoop();
    }
    this.errorMessage = '';
    this.screen = next;
    this.renderScreen();
  }

  private showNotice(msg: string): void {
    this.noticeMessage = msg;
    if (this.noticeTimer) window.clearTimeout(this.noticeTimer);
    const toast = this.root.querySelector<HTMLElement>('.event-toast');
    if (toast) {
      toast.textContent = msg;
      toast.style.display = 'block';
    }
    this.noticeTimer = window.setTimeout(() => {
      this.noticeMessage = '';
      const t = this.root.querySelector<HTMLElement>('.event-toast');
      if (t) t.style.display = 'none';
    }, 2600);
  }

  private toggleButtonsHtml(): string {
    return `
      <button type="button" class="btn btn-icon ${this.audio.soundEnabled ? '' : 'off'}" data-action="toggle-sound" aria-label="Toggle sound">
        ${this.audio.soundEnabled ? 'SFX ON' : 'SFX OFF'}
      </button>
      <button type="button" class="btn btn-icon ${this.audio.vibrationEnabled ? '' : 'off'}" data-action="toggle-vibe" aria-label="Toggle vibration">
        ${this.audio.vibrationEnabled ? 'VIB ON' : 'VIB OFF'}
      </button>
    `;
  }

  private renderScreen(): void {
    switch (this.screen) {
      case 'home':
        this.renderHome();
        break;
      case 'offline_setup':
        this.renderOfflineSetup();
        break;
      case 'online_entry':
        this.renderOnlineEntry();
        break;
      case 'online_lobby':
        this.renderOnlineLobby();
        break;
      case 'pen_select':
        this.renderPenSelect();
        break;
      case 'match':
        this.renderMatchScreen();
        break;
      case 'results':
        this.renderResults();
        break;
    }
  }

  private bindCommonToggles(): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-action="toggle-sound"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.audio.setSoundEnabled(!this.audio.soundEnabled);
        this.audio.unlock();
        if (this.screen === 'match') {
          btn.textContent = this.audio.soundEnabled ? 'SFX ON' : 'SFX OFF';
          btn.classList.toggle('off', !this.audio.soundEnabled);
        } else {
          this.renderScreen();
        }
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-action="toggle-vibe"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.audio.setVibrationEnabled(!this.audio.vibrationEnabled);
        if (this.audio.vibrationEnabled) this.audio.vibrate(20);
        if (this.screen === 'match') {
          btn.textContent = this.audio.vibrationEnabled ? 'VIB ON' : 'VIB OFF';
          btn.classList.toggle('off', !this.audio.vibrationEnabled);
        } else {
          this.renderScreen();
        }
      });
    });
  }

  /* ==================== 1. HOME SCREEN ==================== */
  private renderHome(): void {
    this.root.innerHTML = `
      <div class="screen screen-home">
        <div class="screen-inner">
          <div class="top-bar">
            <span class="badge">OFFLINE PWA + ONLINE ROOMS</span>
            <div class="icon-row">${this.toggleButtonsHtml()}</div>
          </div>

          <div class="hero">
            <img src="/icons/icon.svg" alt="Pen Fight logo" class="hero-logo" />
            <h1>PEN FIGHT</h1>
            <p>Flick your pen, spin opponents off the desk, and be the last pen standing. Best of 3 rounds for 2–5 players.</p>
          </div>

          <div class="home-actions">
            <button type="button" class="btn btn-primary" id="btn-play-offline">
              Play Offline
            </button>
            <button type="button" class="btn btn-secondary" id="btn-play-online">
              Play Online
            </button>
            ${
              this.installPrompt
                ? `<button type="button" class="btn btn-sm" id="btn-install-pwa">Install App for Airplane Mode</button>`
                : ''
            }
          </div>

          <div class="card">
            <div class="card-title">How to Play</div>
            <div style="font-size:0.86rem; color:var(--text-muted); line-height:1.45;">
              1. Drag back from any point on your pen to aim &amp; set power.<br/>
              2. Touch the <strong>center</strong> for a straight shot, or an <strong>end</strong> for whip spin.<br/>
              3. Knock rivals off the edge (or into gaps) — don't fall off yourself!
            </div>
          </div>
        </div>
      </div>
    `;

    this.bindCommonToggles();
    this.root.querySelector('#btn-play-offline')?.addEventListener('click', () => {
      this.audio.unlock();
      this.mode = 'offline';
      this.go('offline_setup');
    });
    this.root.querySelector('#btn-play-online')?.addEventListener('click', () => {
      this.audio.unlock();
      this.mode = 'online';
      this.go('online_entry');
    });
    this.root.querySelector('#btn-install-pwa')?.addEventListener('click', async () => {
      if (!this.installPrompt) return;
      await this.installPrompt.prompt();
      this.installPrompt = null;
      this.renderScreen();
    });
  }

  /* ==================== 2. OFFLINE SETUP SCREEN ==================== */
  private renderOfflineSetup(): void {
    const activeDrafts = this.offlinePlayers.slice(0, this.offlineCount);
    const seats = getSeatLayouts(this.offlineCount);

    this.root.innerHTML = `
      <div class="screen">
        <div class="screen-inner">
          <div class="top-bar">
            <button type="button" class="btn btn-sm" id="btn-back-home">Back</button>
            <h2>Offline Pass &amp; Play</h2>
            <div class="icon-row">${this.toggleButtonsHtml()}</div>
          </div>

          <div class="card">
            <div class="card-title">Players (2–5 on One Device)</div>
            <div class="seg-row">
              ${[2, 3, 4, 5]
                .map(
                  (n) => `
                <button type="button" class="seg-btn ${this.offlineCount === n ? 'active' : ''}" data-count="${n}">
                  ${n} Players
                </button>`
                )
                .join('')}
            </div>

            <div style="display:flex; flex-direction:column; gap:8px; margin-top:4px;">
              ${activeDrafts
                .map(
                  (p, idx) => `
                <div class="player-row">
                  <span class="color-dot" style="background:${p.color};"></span>
                  <input
                    class="input-field"
                    type="text"
                    maxlength="16"
                    value="${escapeAttr(p.nickname)}"
                    data-player-idx="${idx}"
                    aria-label="Player ${idx + 1} nickname"
                  />
                  <span class="badge">${seats[idx]?.edge.toUpperCase() ?? 'SEAT'}</span>
                </div>`
                )
                .join('')}
            </div>
          </div>

          <div class="card">
            <div class="card-title">Desk Surface</div>
            ${this.renderSurfacePickerHtml(this.offlineSurfaceChoice, true)}
          </div>

          <button type="button" class="btn btn-primary" id="btn-offline-pens">
            Choose Pens (${this.offlineCount} Players)
          </button>
        </div>
      </div>
    `;

    this.bindCommonToggles();
    this.root.querySelector('#btn-back-home')?.addEventListener('click', () => this.go('home'));

    this.root.querySelectorAll<HTMLButtonElement>('[data-count]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.offlineCount = Number(btn.dataset.count);
        this.renderScreen();
      });
    });

    this.root.querySelectorAll<HTMLInputElement>('[data-player-idx]').forEach((input) => {
      input.addEventListener('input', () => {
        const idx = Number(input.dataset.playerIdx);
        this.offlinePlayers[idx].nickname = input.value.trim() || `Player ${idx + 1}`;
      });
    });

    this.bindSurfacePicker((surfaceId) => {
      this.offlineSurfaceChoice = surfaceId;
      this.renderScreen();
    });

    this.root.querySelector('#btn-offline-pens')?.addEventListener('click', () => {
      this.offlineResolvedSurface =
        this.offlineSurfaceChoice === 'random'
          ? getRandomSurface().id
          : this.offlineSurfaceChoice;
      this.offlinePenSelectIndex = 0;
      this.go('pen_select');
    });
  }

  /* ==================== 3. ONLINE CREATE / JOIN SCREEN ==================== */
  private renderOnlineEntry(): void {
    this.root.innerHTML = `
      <div class="screen">
        <div class="screen-inner" style="max-width:520px;">
          <div class="top-bar">
            <button type="button" class="btn btn-sm" id="btn-back-home">Back</button>
            <h2>Play Online</h2>
            <div class="icon-row">${this.toggleButtonsHtml()}</div>
          </div>

          ${this.errorMessage ? `<div class="error-banner">${escapeHtml(this.errorMessage)}</div>` : ''}

          <div class="card">
            <div class="card-title">Your Profile (No Login Needed)</div>
            <input
              id="online-nickname"
              class="input-field"
              type="text"
              maxlength="16"
              placeholder="Enter nickname"
              value="${escapeAttr(this.onlineNickname)}"
            />
            <div class="color-picker">
              ${PLAYER_COLORS.map(
                (c) => `
                <button
                  type="button"
                  class="color-swatch ${this.onlineColor === c.hex ? 'selected' : ''}"
                  style="background:${c.hex};"
                  data-color="${c.hex}"
                  aria-label="${c.name}"
                ></button>`
              ).join('')}
            </div>
          </div>

          <div class="card">
            <div class="card-title">Host a Private Room</div>
            <button type="button" class="btn btn-primary" id="btn-create-room">
              Create Private Room
            </button>
          </div>

          <div class="card">
            <div class="card-title">Join Friend's Room</div>
            <div style="display:flex; gap:8px;">
              <input
                id="join-code"
                class="input-field"
                type="text"
                maxlength="6"
                placeholder="6-CHAR CODE"
                style="text-transform:uppercase; letter-spacing:0.15em; font-weight:800;"
                value="${escapeAttr(this.joinCodeInput)}"
              />
              <button type="button" class="btn btn-secondary" id="btn-join-room">Join</button>
            </div>
          </div>
        </div>
      </div>
    `;

    this.bindCommonToggles();
    this.root.querySelector('#btn-back-home')?.addEventListener('click', () => this.go('home'));

    const nickEl = this.root.querySelector<HTMLInputElement>('#online-nickname');
    nickEl?.addEventListener('input', () => {
      this.onlineNickname = nickEl.value;
    });

    const codeEl = this.root.querySelector<HTMLInputElement>('#join-code');
    codeEl?.addEventListener('input', () => {
      this.joinCodeInput = codeEl.value.toUpperCase();
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.onlineColor = btn.dataset.color || PLAYER_COLORS[0].hex;
        this.renderScreen();
      });
    });

    this.root.querySelector('#btn-create-room')?.addEventListener('click', async () => {
      const nick = this.onlineNickname.trim() || 'Player 1';
      const res = await this.online.createRoom(nick, this.onlineColor);
      if (!res.ok) {
        this.errorMessage = res.error || 'Could not connect to server.';
        this.renderScreen();
      } else if (res.room) {
        this.roomState = res.room;
        this.go('online_lobby');
      }
    });

    this.root.querySelector('#btn-join-room')?.addEventListener('click', async () => {
      const code = this.joinCodeInput.trim().toUpperCase();
      if (code.length !== 6) {
        this.errorMessage = 'Enter a valid 6-character room code.';
        this.renderScreen();
        return;
      }
      const nick = this.onlineNickname.trim() || 'Player';
      const res = await this.online.joinRoom(code, nick, this.onlineColor);
      if (!res.ok) {
        this.errorMessage = res.error || 'Could not join room.';
        this.renderScreen();
      } else if (res.room) {
        this.roomState = res.room;
        this.go('online_lobby');
      }
    });
  }

  /* ==================== 4. ONLINE LOBBY SCREEN ==================== */
  private renderOnlineLobby(): void {
    const room = this.roomState;
    if (!room) {
      this.go('online_entry');
      return;
    }
    const isHost = room.hostId === this.online.playerId;
    const shareUrl = `${window.location.origin}/?room=${room.code}`;

    this.root.innerHTML = `
      <div class="screen">
        <div class="screen-inner">
          <div class="top-bar">
            <button type="button" class="btn btn-sm btn-danger" id="btn-leave-room">Leave</button>
            <h2>Room Lobby</h2>
            <div class="icon-row">${this.toggleButtonsHtml()}</div>
          </div>

          <div class="room-code-box">
            <div class="card-title">Private Room Code</div>
            <div class="room-code">${room.code}</div>
            <div style="display:flex; gap:8px; flex-wrap:wrap; justify-content:center;">
              <button type="button" class="btn btn-sm" id="btn-copy-code">Copy Code</button>
              <button type="button" class="btn btn-sm btn-secondary" id="btn-copy-link">Copy Invite Link</button>
            </div>
          </div>

          <div class="card">
            <div class="card-title">Players (${room.players.length}/5) — ${this.onlineConnected ? 'Connected' : 'Reconnecting...'}</div>
            ${room.players
              .map(
                (p) => `
              <div class="player-row">
                <span class="color-dot" style="background:${p.color};"></span>
                <span style="flex:1; font-weight:700;">
                  ${escapeHtml(p.nickname)} ${p.id === this.online.playerId ? '(You)' : ''}
                </span>
                ${p.isHost ? `<span class="badge">HOST</span>` : ''}
                ${!p.connected ? `<span class="badge" style="background:rgba(239,68,68,0.25); color:#fecaca;">OFFLINE</span>` : ''}
              </div>`
              )
              .join('')}
          </div>

          <div class="card">
            <div class="card-title">Desk Surface ${isHost ? '(Host Picks)' : '(Chosen by Host)'}</div>
            ${this.renderSurfacePickerHtml(room.surfaceId, isHost)}
          </div>

          ${
            isHost
              ? `<button type="button" class="btn btn-primary" id="btn-lobby-next" ${room.players.length < 2 ? 'disabled' : ''}>
                  ${room.players.length < 2 ? 'Waiting for at least 2 players...' : 'Next: Select Pens'}
                </button>`
              : `<div class="card" style="text-align:center; color:var(--text-muted); font-weight:700;">
                  Waiting for host to start pen selection...
                </div>`
          }
          <div class="event-toast" style="display:${this.noticeMessage ? 'block' : 'none'};">${escapeHtml(this.noticeMessage)}</div>
        </div>
      </div>
    `;

    this.bindCommonToggles();
    this.root.querySelector('#btn-leave-room')?.addEventListener('click', () => {
      this.online.leaveRoom();
      this.roomState = null;
      this.go('home');
    });

    this.root.querySelector('#btn-copy-code')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(room.code).catch(() => {});
      this.showNotice(`Copied code ${room.code}`);
    });

    this.root.querySelector('#btn-copy-link')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(shareUrl).catch(() => {});
      this.showNotice('Invite link copied!');
    });

    if (isHost) {
      this.bindSurfacePicker((surfaceId) => {
        this.online.setSurface(surfaceId);
      });
      this.root.querySelector('#btn-lobby-next')?.addEventListener('click', () => {
        this.online.startPenSelect();
      });
    }
  }

  /* ==================== 5. PEN SELECT SCREEN (20 PENS) ==================== */
  private renderPenSelect(): void {
    const isOffline = this.mode === 'offline';
    const surface = getSurfaceById(
      isOffline ? this.offlineResolvedSurface : this.roomState?.resolvedSurfaceId || SURFACES[0].id
    );

    let currentColor: string = PLAYER_COLORS[0].hex;
    let currentPenId: string = PENS[0].id;
    let headerSubtitle = '';
    let onlineMeReady = false;
    let isOnlineHost = false;

    if (isOffline) {
      const p = this.offlinePlayers[this.offlinePenSelectIndex];
      currentColor = p.color;
      currentPenId = p.penId;
      headerSubtitle = `${p.nickname}'s Pen`;
    } else if (this.roomState) {
      const me = this.roomState.players.find((p) => p.id === this.online.playerId);
      currentColor = me?.color || PLAYER_COLORS[0].hex;
      currentPenId = me?.penId || PENS[0].id;
      onlineMeReady = Boolean(me?.penReady);
      isOnlineHost = this.roomState.hostId === this.online.playerId;
      const readyCount = this.roomState.players.filter((p) => p.penReady).length;
      headerSubtitle = `${readyCount}/${this.roomState.players.length} Ready`;
    }

    const activeOfflinePlayers = this.offlinePlayers.slice(0, this.offlineCount);

    this.root.innerHTML = `
      <div class="screen">
        <div class="screen-inner">
          <div class="top-bar">
            <button type="button" class="btn btn-sm" id="btn-pen-back">Back</button>
            <h2>Pick Your Pen</h2>
            <span class="badge">${escapeHtml(surface.name)}</span>
          </div>

          ${
            isOffline
              ? `<div class="pen-tabs">
                  ${activeOfflinePlayers
                    .map(
                      (p, idx) => `
                    <button type="button" class="pen-tab ${idx === this.offlinePenSelectIndex ? 'active' : ''}" data-offline-tab="${idx}">
                      <span class="color-dot" style="width:14px;height:14px;background:${p.color};"></span>
                      ${escapeHtml(p.nickname)}: ${escapeHtml(getPenById(p.penId).name)}
                    </button>`
                    )
                    .join('')}
                </div>`
              : `<div class="card" style="flex-direction:row; align-items:center; justify-content:space-between; padding:10px 14px;">
                  <span style="font-weight:700;">${escapeHtml(headerSubtitle)}</span>
                  <div style="display:flex; gap:8px;">
                    <button type="button" class="btn btn-sm ${onlineMeReady ? 'btn-success' : 'btn-primary'}" id="btn-online-ready">
                      ${onlineMeReady ? 'Ready ✓' : 'Lock In Pen'}
                    </button>
                    ${
                      isOnlineHost
                        ? `<button type="button" class="btn btn-sm btn-secondary" id="btn-force-start">Start Now</button>`
                        : ''
                    }
                  </div>
                </div>`
          }

          <div class="pen-grid">
            ${PENS.map((pen) => this.renderPenCardHtml(pen, pen.id === currentPenId)).join('')}
          </div>

          ${
            isOffline
              ? `<div style="display:flex; gap:10px; position:sticky; bottom:6px;">
                  ${
                    this.offlinePenSelectIndex < this.offlineCount - 1
                      ? `<button type="button" class="btn btn-secondary" style="flex:1;" id="btn-next-player-pen">
                          Next: ${escapeHtml(this.offlinePlayers[this.offlinePenSelectIndex + 1].nickname)}
                        </button>`
                      : ''
                  }
                  <button type="button" class="btn btn-primary" style="flex:1;" id="btn-start-offline-match">
                    Start Match
                  </button>
                </div>`
              : ''
          }
        </div>
      </div>
    `;

    // Render crisp procedural pen previews on each mini-canvas
    this.root.querySelectorAll<HTMLCanvasElement>('canvas[data-pen-preview]').forEach((cv) => {
      const pen = getPenById(cv.dataset.penPreview || PENS[0].id);
      const ctx = cv.getContext('2d');
      if (!ctx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      cv.width = 160 * dpr;
      cv.height = 44 * dpr;
      ctx.scale(dpr, dpr);
      ctx.save();
      ctx.translate(80, 22);
      const previewLen = 58 + pen.length * 7.2;
      const previewWid = Math.max(8, Math.min(18, pen.width * 0.78));
      drawPenArt(ctx, pen, currentColor, previewLen, previewWid);
      ctx.restore();
    });

    this.root.querySelector('#btn-pen-back')?.addEventListener('click', () => {
      if (isOffline) this.go('offline_setup');
      else {
        this.online.leaveRoom();
        this.roomState = null;
        this.go('home');
      }
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-offline-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.offlinePenSelectIndex = Number(btn.dataset.offlineTab);
        this.renderScreen();
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-pen-id]').forEach((card) => {
      card.addEventListener('click', () => {
        const penId = card.dataset.penId!;
        if (isOffline) {
          this.offlinePlayers[this.offlinePenSelectIndex].penId = penId;
          this.renderScreen();
        } else {
          this.online.selectPen(penId, onlineMeReady);
          // Optimistically update local roomState for snappy UI
          const me = this.roomState?.players.find((p) => p.id === this.online.playerId);
          if (me) me.penId = penId;
          this.renderScreen();
        }
      });
    });

    this.root.querySelector('#btn-next-player-pen')?.addEventListener('click', () => {
      this.offlinePenSelectIndex = Math.min(this.offlineCount - 1, this.offlinePenSelectIndex + 1);
      this.renderScreen();
    });

    this.root.querySelector('#btn-start-offline-match')?.addEventListener('click', () => {
      this.startOfflineMatch();
    });

    this.root.querySelector('#btn-online-ready')?.addEventListener('click', () => {
      this.online.selectPen(currentPenId, !onlineMeReady);
    });

    this.root.querySelector('#btn-force-start')?.addEventListener('click', () => {
      this.online.forceStartMatch();
    });
  }

  private renderPenCardHtml(pen: PenConfig, selected: boolean): string {
    const bar = (label: string, val: number) => `
      <div class="stat-row">
        <span>${label}</span>
        <div class="stat-bar"><div class="stat-fill" style="width:${val * 10}%;"></div></div>
        <span>${val}</span>
      </div>`;

    return `
      <button type="button" class="pen-card ${selected ? 'selected' : ''}" data-pen-id="${pen.id}">
        <canvas class="pen-preview-canvas" data-pen-preview="${pen.id}" width="160" height="44"></canvas>
        <div class="pen-name">${escapeHtml(pen.name)}</div>
        <div class="pen-cat">${escapeHtml(pen.category)}</div>
        <div class="stat-list">
          ${bar('Mass', pen.mass)}
          ${bar('Length', pen.length)}
          ${bar('Grip', pen.grip)}
          ${bar('Bounce', pen.bounce)}
          ${bar('Power', pen.power)}
        </div>
      </button>
    `;
  }

  /* ==================== 6. MATCH SCREEN ==================== */
  private startOfflineMatch(): void {
    const players: PlayerConfig[] = this.offlinePlayers.slice(0, this.offlineCount).map((p, idx) => ({
      id: p.id,
      nickname: p.nickname,
      color: p.color,
      penId: p.penId,
      seatIndex: idx,
    }));
    this.localMatch = new PenFightMatch(players, this.offlineResolvedSurface);
    this.latestSnapshot = this.localMatch.getSnapshot();
    this.go('match');
  }

  private renderMatchScreen(): void {
    const snap = this.latestSnapshot;
    if (!snap) {
      this.root.innerHTML = `<div class="screen"><div class="screen-inner"><p>Loading match...</p></div></div>`;
      return;
    }

    const seats = getSeatLayouts(snap.players.length);
    const surface = getSurfaceById(snap.surfaceId);

    this.root.innerHTML = `
      <div class="match-screen">
        <canvas id="game-canvas" class="match-canvas"></canvas>

        <div class="match-round-pill" id="hud-round">
          Round ${snap.roundNumber} · Best of 3 · ${escapeHtml(surface.name)}
        </div>

        <div class="match-controls-corner">
          ${this.toggleButtonsHtml()}
          <button type="button" class="btn btn-icon btn-danger" id="btn-quit-match">Exit</button>
        </div>

        ${snap.players
          .map((p, idx) => {
            const seat = seats[p.seatIndex] ?? seats[idx];
            const seatClass =
              this.mode === 'offline'
                ? `seat-${seat.edge}`
                : seat.edge === 'top'
                  ? 'seat-top-upright'
                  : `seat-${seat.edge}`;
            // In online mode, keep all edge labels upright for the local user
            const extraStyle =
              this.mode === 'online'
                ? seat.edge === 'top-left' || seat.edge === 'top-right'
                  ? 'transform:translateX(-50%);'
                  : seat.edge === 'left' || seat.edge === 'right'
                    ? 'transform:translateY(-50%);'
                    : ''
                : '';
            return `
              <div class="seat-hud ${seatClass}" data-seat-player="${p.id}" style="${extraStyle}">
                <span class="color-dot" style="width:12px;height:12px;background:${p.color};"></span>
                <span>${escapeHtml(p.nickname)}</span>
                <span data-score="${p.id}">★${p.roundsWon}</span>
                <span class="timer-chip" data-timer="${p.id}" style="display:none;">20s</span>
              </div>
            `;
          })
          .join('')}

        <div class="event-toast" style="display:none;"></div>
      </div>
    `;

    this.bindCommonToggles();
    this.root.querySelector('#btn-quit-match')?.addEventListener('click', () => {
      this.stopMatchLoop();
      if (this.mode === 'online') {
        this.online.leaveRoom();
        this.roomState = null;
      } else {
        this.localMatch = null;
      }
      this.go('home');
    });

    const canvas = this.root.querySelector<HTMLCanvasElement>('#game-canvas')!;
    this.renderer = new PenFightRenderer(canvas);
    this.renderer.resize();

    this.resizeListener = () => this.renderer?.resize();
    window.addEventListener('resize', this.resizeListener);

    this.input = new TouchAimController(
      canvas,
      (cx, cy) => this.renderer!.screenToWorld(cx, cy),
      () => {
        const current = this.latestSnapshot;
        if (!current || current.phase !== 'aiming') return null;
        if (this.mode === 'online' && current.activePlayerId !== this.online.playerId) {
          return null;
        }
        return current.pens.find((p) => p.playerId === current.activePlayerId) ?? null;
      },
      (shot: ShotInput) => {
        if (this.mode === 'offline' && this.localMatch) {
          const evs = this.localMatch.submitShot(shot);
          this.handleMatchEvents(evs);
        } else if (this.mode === 'online') {
          this.online.sendShot({
            angle: shot.angle,
            power: shot.power,
            touchOffset: shot.touchOffset,
          });
        }
      },
      () => this.audio.unlock()
    );

    this.updateMatchHudDom(snap);
    this.lastFrameMs = performance.now();
    this.lastTickSecond = -1;

    const loop = (now: number) => {
      const dt = Math.min(50, Math.max(1, now - this.lastFrameMs));
      this.lastFrameMs = now;

      if (this.mode === 'offline' && this.localMatch) {
        const events = this.localMatch.update(dt);
        if (events.length > 0) this.handleMatchEvents(events);
        this.latestSnapshot = this.localMatch.getSnapshot();
        this.updateMatchHudDom(this.latestSnapshot);
        if (this.latestSnapshot.phase === 'match_over') {
          this.renderer?.render(this.latestSnapshot, null, now, dt);
          this.stopMatchLoop();
          window.setTimeout(() => this.go('results'), 900);
          return;
        }
      }

      if (this.latestSnapshot && this.renderer) {
        const aimState = this.input?.drag.active ? this.input.drag : null;
        this.renderer.render(this.latestSnapshot, aimState, now, dt);
      }

      this.rafId = requestAnimationFrame(loop);
    };

    this.rafId = requestAnimationFrame(loop);
  }

  private updateMatchHudDom(snap: MatchSnapshot): void {
    const roundEl = this.root.querySelector<HTMLElement>('#hud-round');
    if (roundEl) {
      const surface = getSurfaceById(snap.surfaceId);
      roundEl.textContent = `Round ${snap.roundNumber} · Best of 3 · ${surface.name}`;
    }

    const secsLeft = Math.ceil(snap.turnTimeLeftMs / 1000);
    if (snap.phase === 'aiming' && secsLeft <= 5 && secsLeft > 0 && secsLeft !== this.lastTickSecond) {
      this.lastTickSecond = secsLeft;
      this.audio.playTick();
    } else if (secsLeft > 5) {
      this.lastTickSecond = -1;
    }

    for (const p of snap.players) {
      const hud = this.root.querySelector<HTMLElement>(`[data-seat-player="${p.id}"]`);
      if (!hud) continue;
      const isActive = snap.phase === 'aiming' && snap.activePlayerId === p.id;
      hud.classList.toggle('active', isActive);
      hud.classList.toggle('eliminated', p.eliminated);

      const scoreEl = hud.querySelector<HTMLElement>(`[data-score="${p.id}"]`);
      if (scoreEl) scoreEl.textContent = `★${p.roundsWon}`;

      const timerEl = hud.querySelector<HTMLElement>(`[data-timer="${p.id}"]`);
      if (timerEl) {
        if (isActive) {
          timerEl.style.display = 'inline-block';
          timerEl.textContent = `${secsLeft}s`;
          timerEl.classList.toggle('urgent', secsLeft <= 5);
        } else {
          timerEl.style.display = 'none';
        }
      }
    }
  }

  private handleMatchEvents(events: MatchEvent[]): void {
    const surface = getSurfaceById(this.latestSnapshot?.surfaceId || SURFACES[0].id);
    for (const ev of events) {
      switch (ev.type) {
        case 'shot_fired':
          this.audio.playFlick(ev.power, surface.soundProfile);
          break;
        case 'collision':
          this.audio.playCollision(ev.intensity, surface.soundProfile, ev.kind === 'obstacle');
          this.renderer?.addSpark(ev.x, ev.y, ev.intensity);
          break;
        case 'pen_eliminated': {
          this.audio.playFall();
          const p = this.latestSnapshot?.players.find((pl) => pl.id === ev.playerId);
          if (p) {
            this.showNotice(
              ev.selfFall
                ? `${p.nickname} fell off on their own shot!`
                : ev.reason === 'gap'
                  ? `${p.nickname} fell into the gap!`
                  : `${p.nickname} knocked off!`
            );
          }
          break;
        }
        case 'turn_timeout': {
          const p = this.latestSnapshot?.players.find((pl) => pl.id === ev.playerId);
          if (p) this.showNotice(`${p.nickname} timed out — turn skipped!`);
          break;
        }
        case 'round_replay':
          this.showNotice(`All pens fell! Replaying Round ${ev.roundNumber}!`);
          break;
        case 'round_won': {
          this.audio.playWin(false);
          const p = this.latestSnapshot?.players.find((pl) => pl.id === ev.winnerId);
          if (p) this.showNotice(`${p.nickname} wins Round ${ev.roundNumber}!`);
          break;
        }
        case 'match_won': {
          this.audio.playWin(true);
          const p = this.latestSnapshot?.players.find((pl) => pl.id === ev.winnerId);
          if (p) this.showNotice(`${p.nickname} wins the Match!`);
          break;
        }
      }
    }
  }

  private stopMatchLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.resizeListener) {
      window.removeEventListener('resize', this.resizeListener);
      this.resizeListener = null;
    }
    this.input?.destroy();
    this.input = null;
    this.renderer = null;
  }

  /* ==================== 7 & 8. RESULTS + REMATCH SCREEN ==================== */
  private renderResults(): void {
    const snap = this.latestSnapshot;
    const sorted = [...(snap?.players ?? [])].sort((a, b) => b.roundsWon - a.roundsWon);
    const winner = sorted[0];
    const surface = getSurfaceById(snap?.surfaceId || SURFACES[0].id);

    this.root.innerHTML = `
      <div class="screen">
        <div class="screen-inner" style="max-width:520px; justify-content:center; min-height:100%;">
          <div class="hero">
            <span class="badge">MATCH COMPLETE · ${escapeHtml(surface.name.toUpperCase())}</span>
            <h1>${winner ? `${escapeHtml(winner.nickname)} Wins!` : 'Match Over'}</h1>
            <p>Best of 3 Rounds</p>
          </div>

          <div class="card">
            <div class="card-title">Final Standings</div>
            ${sorted
              .map(
                (p, idx) => `
              <div class="podium-row ${idx === 0 ? 'winner' : ''}">
                <div style="display:flex; align-items:center; gap:10px;">
                  <span style="font-weight:900; width:20px;">#${idx + 1}</span>
                  <span class="color-dot" style="background:${p.color};"></span>
                  <div>
                    <div style="font-weight:800;">${escapeHtml(p.nickname)}</div>
                    <div style="font-size:0.76rem; color:var(--text-muted);">${escapeHtml(getPenById(p.penId).name)}</div>
                  </div>
                </div>
                <span style="font-weight:900; color:#fde047;">★ ${p.roundsWon}</span>
              </div>`
              )
              .join('')}
          </div>

          <div style="display:flex; flex-direction:column; gap:10px;">
            <button type="button" class="btn btn-primary" id="btn-rematch-quick">
              ${this.mode === 'offline' ? 'Rematch (Same Pens)' : 'Rematch (Pick Pens)'}
            </button>
            <button type="button" class="btn btn-secondary" id="btn-rematch-setup">
              ${this.mode === 'offline' ? 'Change Pens / Surface' : 'Back to Room Lobby'}
            </button>
            <button type="button" class="btn" id="btn-results-home">Home</button>
          </div>
        </div>
      </div>
    `;

    this.root.querySelector('#btn-rematch-quick')?.addEventListener('click', () => {
      if (this.mode === 'offline') {
        if (this.offlineSurfaceChoice === 'random') {
          this.offlineResolvedSurface = getRandomSurface().id;
        }
        this.startOfflineMatch();
      } else {
        this.online.requestRematch(false);
      }
    });

    this.root.querySelector('#btn-rematch-setup')?.addEventListener('click', () => {
      if (this.mode === 'offline') {
        this.go('offline_setup');
      } else {
        this.online.requestRematch(true);
      }
    });

    this.root.querySelector('#btn-results-home')?.addEventListener('click', () => {
      if (this.mode === 'online') {
        this.online.leaveRoom();
        this.roomState = null;
      } else {
        this.localMatch = null;
      }
      this.go('home');
    });
  }

  /* ==================== HELPERS ==================== */
  private renderSurfacePickerHtml(selectedId: string, interactive: boolean): string {
    const randomCard = `
      <button type="button" class="surface-card ${selectedId === 'random' ? 'selected' : ''}" data-surface-id="random" ${interactive ? '' : 'disabled'}>
        <div class="surface-swatch" style="background:linear-gradient(90deg,#c9965b,#274736,#c9ecfa,#7a3b42);"></div>
        <div class="surface-name">Random Surface</div>
        <div class="surface-tag">Surprise desk every match</div>
      </button>
    `;

    const cards = SURFACES.map((s) => {
      const featureBadge =
        s.features.length > 0 ? `<span class="badge">${escapeHtml(s.features[0].label)}</span>` : '';
      return `
        <button type="button" class="surface-card ${selectedId === s.id ? 'selected' : ''}" data-surface-id="${s.id}" ${interactive ? '' : 'disabled'}>
          <div class="surface-swatch" style="background:${s.visuals.baseColor}; border-color:${s.visuals.borderColor};"></div>
          <div class="surface-name">${escapeHtml(s.name)}</div>
          <div class="surface-tag">${escapeHtml(s.tagline)}</div>
          ${featureBadge}
        </button>
      `;
    }).join('');

    return `<div class="surface-grid">${randomCard}${cards}</div>`;
  }

  private bindSurfacePicker(onSelect: (surfaceId: string) => void): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-surface-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        onSelect(btn.dataset.surfaceId!);
      });
    });
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str: string): string {
  return escapeHtml(str);
}
