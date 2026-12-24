import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  getPenById,
  getSurfaceById,
  type MatchSnapshot,
  type PenConfig,
  type PenState,
  type SurfaceConfig,
  type SurfaceFeature,
} from '@pen-fight/shared';
import type { AimDragState } from './input.js';

interface ImpactSpark {
  x: number;
  y: number;
  age: number;
  maxAge: number;
  intensity: number;
}

export class PenFightRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private surfaceCache = new Map<string, HTMLCanvasElement>();
  private sparks: ImpactSpark[] = [];

  // Computed transform from logical BOARD_WIDTH x BOARD_HEIGHT into canvas CSS pixels
  public scale = 1;
  public offsetX = 0;
  public offsetY = 0;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.ctx = ctx;
  }

  public resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(200, rect.width);
    const cssH = Math.max(200, rect.height);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    const targetW = Math.round(cssW * this.dpr);
    const targetH = Math.round(cssH * this.dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    // Leave subtle frame margin around desk so falling pens are clearly visible
    const margin = 16;
    const availW = cssW - margin * 2;
    const availH = cssH - margin * 2;
    this.scale = Math.min(availW / BOARD_WIDTH, availH / BOARD_HEIGHT);
    this.offsetX = (cssW - BOARD_WIDTH * this.scale) * 0.5;
    this.offsetY = (cssH - BOARD_HEIGHT * this.scale) * 0.5;
  }

  public screenToWorld(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: (sx - this.offsetX) / this.scale,
      y: (sy - this.offsetY) / this.scale,
    };
  }

  public addSpark(x: number, y: number, intensity: number): void {
    this.sparks.push({ x, y, age: 0, maxAge: 280, intensity });
    if (this.sparks.length > 24) this.sparks.shift();
  }

  public render(
    snapshot: MatchSnapshot,
    aim: AimDragState | null,
    nowMs: number,
    dtMs: number
  ): void {
    const ctx = this.ctx;
    const w = this.canvas.width / this.dpr;
    const h = this.canvas.height / this.dpr;

    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // Outer floor / classroom backdrop
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, w, h);

    // Subtle radial ambient vignette behind desk
    const bgGrad = ctx.createRadialGradient(w * 0.5, h * 0.5, 40, w * 0.5, h * 0.5, Math.max(w, h) * 0.7);
    bgGrad.addColorStop(0, '#1e293b');
    bgGrad.addColorStop(1, '#090d16');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Transform into logical desk coordinates
    ctx.translate(this.offsetX, this.offsetY);
    ctx.scale(this.scale, this.scale);

    // Desk drop shadow onto floor
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
    ctx.shadowBlur = 32;
    ctx.shadowOffsetY = 14;
    ctx.fillStyle = '#000';
    roundRectPath(ctx, 0, 0, BOARD_WIDTH, BOARD_HEIGHT, 18);
    ctx.fill();
    ctx.restore();

    // Draw cached procedural surface + special features
    const surface = getSurfaceById(snapshot.surfaceId);
    const surfaceCanvas = this.getCachedSurface(surface);
    ctx.drawImage(surfaceCanvas, 0, 0);

    // Active player's subtle halo ring on aiming phase
    const activePen = snapshot.pens.find((p) => p.playerId === snapshot.activePlayerId);
    if (snapshot.phase === 'aiming' && activePen && !activePen.eliminated) {
      const pulse = 0.5 + 0.5 * Math.sin(nowMs * 0.006);
      ctx.save();
      ctx.translate(activePen.x, activePen.y);
      ctx.rotate(activePen.angle);
      ctx.strokeStyle = activePen.color;
      ctx.globalAlpha = 0.35 + pulse * 0.4;
      ctx.lineWidth = 4 + pulse * 2.5;
      roundRectPath(
        ctx,
        -activePen.lengthPx * 0.5 - 8,
        -activePen.widthPx * 0.5 - 8,
        activePen.lengthPx + 16,
        activePen.widthPx + 16,
        14
      );
      ctx.stroke();
      ctx.restore();
    }

    // Draw all pens (falling pens shrink & fade out smoothly)
    for (const penState of snapshot.pens) {
      if (penState.eliminated && penState.fallProgress >= 1) continue;
      this.drawPenOnBoard(ctx, penState);
    }

    // Draw aim guide if actively dragging
    if (aim && aim.active && activePen && !activePen.eliminated) {
      this.drawAimGuide(ctx, activePen, aim);
    }

    // Draw collision impact sparks
    this.updateAndDrawSparks(ctx, dtMs);

    ctx.restore();
  }

  private drawPenOnBoard(ctx: CanvasRenderingContext2D, state: PenState): void {
    const cfg = getPenById(state.penId);
    ctx.save();
    ctx.translate(state.x, state.y);
    ctx.rotate(state.angle);

    if (state.eliminated) {
      const s = Math.max(0.15, 1 - state.fallProgress * 0.8);
      ctx.scale(s, s);
      ctx.globalAlpha = Math.max(0, 1 - state.fallProgress);
    }

    // Pen drop shadow
    ctx.save();
    ctx.translate(3, 6);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    roundRectPath(
      ctx,
      -state.lengthPx * 0.5,
      -state.widthPx * 0.5,
      state.lengthPx,
      state.widthPx,
      state.widthPx * 0.45
    );
    ctx.fill();
    ctx.restore();

    drawPenArt(ctx, cfg, state.color, state.lengthPx, state.widthPx);

    // Subtle center-of-mass dot for clarity
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.beginPath();
    ctx.arc(0, 0, 2.4, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  private drawAimGuide(ctx: CanvasRenderingContext2D, pen: PenState, aim: AimDragState): void {
    ctx.save();

    // Touch anchor dot on the pen
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = pen.color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(aim.touchWorldX, aim.touchWorldY, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (aim.cancelled) {
      // Cancel hint ring
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(aim.touchWorldX, aim.touchWorldY, 20, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      return;
    }

    // Color interpolates green -> amber -> red with power
    const hue = Math.round(125 - aim.power * 120);
    const powerColor = `hsl(${hue}, 90%, 55%)`;

    // Pull-back slingshot band
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.lineWidth = 3;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(aim.touchWorldX, aim.touchWorldY);
    ctx.lineTo(aim.currentWorldX, aim.currentWorldY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Finger pull knob
    ctx.fillStyle = powerColor;
    ctx.beginPath();
    ctx.arc(aim.currentWorldX, aim.currentWorldY, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Forward launch trajectory arrow from touch point
    const guideLen = 50 + aim.power * 210;
    const endX = aim.touchWorldX + Math.cos(aim.angle) * guideLen;
    const endY = aim.touchWorldY + Math.sin(aim.angle) * guideLen;

    ctx.strokeStyle = powerColor;
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.setLineDash([12, 10]);
    ctx.beginPath();
    ctx.moveTo(aim.touchWorldX, aim.touchWorldY);
    ctx.lineTo(endX, endY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Arrowhead
    const headLen = 16;
    ctx.fillStyle = powerColor;
    ctx.beginPath();
    ctx.moveTo(endX, endY);
    ctx.lineTo(
      endX - Math.cos(aim.angle - 0.45) * headLen,
      endY - Math.sin(aim.angle - 0.45) * headLen
    );
    ctx.lineTo(
      endX - Math.cos(aim.angle + 0.45) * headLen,
      endY - Math.sin(aim.angle + 0.45) * headLen
    );
    ctx.closePath();
    ctx.fill();

    // Spin cue arc around pen center when touching off-center
    const rx = Math.cos(pen.angle) * aim.touchOffset;
    const ry = Math.sin(pen.angle) * aim.touchOffset;
    const jx = Math.cos(aim.angle);
    const jy = Math.sin(aim.angle);
    const torqueSign = rx * jy - ry * jx;

    if (Math.abs(torqueSign) > 0.16) {
      const spinRadius = Math.max(30, pen.lengthPx * 0.34);
      const startAng = aim.angle - Math.sign(torqueSign) * 0.7;
      const sweep = Math.sign(torqueSign) * (0.65 + Math.min(1, Math.abs(torqueSign)) * 0.9);
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.9)';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(pen.x, pen.y, spinRadius, startAng, startAng + sweep, sweep < 0);
      ctx.stroke();
    }

    // Power % pill near pull point
    const pct = `${Math.round(aim.power * 100)}%`;
    const spinTag = Math.abs(torqueSign) > 0.25 ? ' · SPIN' : ' · STRAIGHT';
    const label = pct + spinTag;
    ctx.font = '700 15px system-ui, -apple-system, sans-serif';
    const textW = ctx.measureText(label).width;
    const pillX = Math.max(12, Math.min(BOARD_WIDTH - textW - 28, aim.currentWorldX - textW * 0.5 - 8));
    const pillY = Math.max(12, Math.min(BOARD_HEIGHT - 36, aim.currentWorldY - 38));

    ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
    roundRectPath(ctx, pillX, pillY, textW + 18, 26, 13);
    ctx.fill();
    ctx.strokeStyle = powerColor;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, pillX + 9, pillY + 13);

    ctx.restore();
  }

  private updateAndDrawSparks(ctx: CanvasRenderingContext2D, dtMs: number): void {
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const sp = this.sparks[i];
      sp.age += dtMs;
      if (sp.age >= sp.maxAge) {
        this.sparks.splice(i, 1);
        continue;
      }
      const t = sp.age / sp.maxAge;
      const alpha = 1 - t;
      const radius = 6 + t * (22 + sp.intensity * 26);

      ctx.save();
      ctx.translate(sp.x, sp.y);
      ctx.strokeStyle = `rgba(253, 224, 71, ${alpha.toFixed(2)})`;
      ctx.lineWidth = 2.5 * (1 - t * 0.5);
      for (let ray = 0; ray < 6; ray++) {
        const a = (ray * Math.PI) / 3 + t * 0.3;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * (radius * 0.4), Math.sin(a) * (radius * 0.4));
        ctx.lineTo(Math.cos(a) * radius, Math.sin(a) * radius);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private getCachedSurface(surface: SurfaceConfig): HTMLCanvasElement {
    const cached = this.surfaceCache.get(surface.id);
    if (cached) return cached;

    const off = document.createElement('canvas');
    off.width = BOARD_WIDTH;
    off.height = BOARD_HEIGHT;
    const ctx = off.getContext('2d')!;

    ctx.save();
    roundRectPath(ctx, 0, 0, BOARD_WIDTH, BOARD_HEIGHT, 16);
    ctx.clip();

    // Base fill
    ctx.fillStyle = surface.visuals.baseColor;
    ctx.fillRect(0, 0, BOARD_WIDTH, BOARD_HEIGHT);

    // Deterministic pseudo-random generator seeded by surface id
    let seed = 1337;
    for (let i = 0; i < surface.id.length; i++) {
      seed = (seed * 31 + surface.id.charCodeAt(i)) >>> 0;
    }
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const pat = surface.visuals.pattern;
    if (pat === 'wood' || pat === 'planks') {
      // Wood grain planks
      const plankCount = pat === 'planks' ? 2 : 5;
      const plankH = BOARD_HEIGHT / plankCount;
      for (let i = 0; i < plankCount; i++) {
        ctx.fillStyle = i % 2 === 0 ? surface.visuals.baseColor : surface.visuals.secondaryColor;
        ctx.fillRect(0, i * plankH, BOARD_WIDTH, plankH);
        ctx.strokeStyle = 'rgba(0,0,0,0.12)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(0, i * plankH);
        ctx.lineTo(BOARD_WIDTH, i * plankH);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(90, 50, 15, 0.14)';
      ctx.lineWidth = 1.5;
      for (let i = 0; i < 42; i++) {
        const y = rand() * BOARD_HEIGHT;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.bezierCurveTo(
          BOARD_WIDTH * 0.33,
          y + (rand() - 0.5) * 18,
          BOARD_WIDTH * 0.66,
          y + (rand() - 0.5) * 18,
          BOARD_WIDTH,
          y + (rand() - 0.5) * 10
        );
        ctx.stroke();
      }
    } else if (pat === 'glass' || pat === 'ice') {
      const grad = ctx.createLinearGradient(0, 0, BOARD_WIDTH, BOARD_HEIGHT);
      grad.addColorStop(0, surface.visuals.baseColor);
      grad.addColorStop(0.5, surface.visuals.secondaryColor);
      grad.addColorStop(1, surface.visuals.baseColor);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, BOARD_WIDTH, BOARD_HEIGHT);

      // Diagonal specular reflection streaks
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.beginPath();
      ctx.moveTo(80, 0);
      ctx.lineTo(220, 0);
      ctx.lineTo(0, 320);
      ctx.lineTo(0, 180);
      ctx.closePath();
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(BOARD_WIDTH, 220);
      ctx.lineTo(BOARD_WIDTH, 390);
      ctx.lineTo(210, BOARD_HEIGHT);
      ctx.lineTo(90, BOARD_HEIGHT);
      ctx.closePath();
      ctx.fill();

      if (pat === 'ice') {
        ctx.strokeStyle = 'rgba(255,255,255,0.55)';
        ctx.lineWidth = 1.4;
        for (let i = 0; i < 14; i++) {
          const sx = rand() * BOARD_WIDTH;
          const sy = rand() * BOARD_HEIGHT;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx + (rand() - 0.5) * 120, sy + (rand() - 0.5) * 120);
          ctx.stroke();
        }
      }
    } else if (pat === 'marble') {
      for (let i = 0; i < 18; i++) {
        ctx.strokeStyle = i % 2 === 0 ? 'rgba(130, 128, 120, 0.22)' : 'rgba(255,255,255,0.45)';
        ctx.lineWidth = 1 + rand() * 3;
        let x = rand() * BOARD_WIDTH;
        let y = rand() * BOARD_HEIGHT;
        ctx.beginPath();
        ctx.moveTo(x, y);
        for (let s = 0; s < 5; s++) {
          x += (rand() - 0.35) * 120;
          y += (rand() - 0.35) * 120;
          ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    } else if (pat === 'carpet') {
      ctx.strokeStyle = 'rgba(0,0,0,0.16)';
      ctx.lineWidth = 2;
      for (let x = 0; x < BOARD_WIDTH; x += 10) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, BOARD_HEIGHT);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      for (let y = 0; y < BOARD_HEIGHT; y += 10) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(BOARD_WIDTH, y);
        ctx.stroke();
      }
      // Woven inner border
      ctx.strokeStyle = surface.visuals.accentColor;
      ctx.lineWidth = 4;
      ctx.setLineDash([12, 8]);
      ctx.strokeRect(24, 24, BOARD_WIDTH - 48, BOARD_HEIGHT - 48);
      ctx.setLineDash([]);
    } else if (pat === 'chalkboard') {
      // Chalk dust smudges
      for (let i = 0; i < 16; i++) {
        const cx = rand() * BOARD_WIDTH;
        const cy = rand() * BOARD_HEIGHT;
        const r = 35 + rand() * 85;
        const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, r);
        g.addColorStop(0, 'rgba(255,255,255,0.07)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
      }
      // Faint chalk doodles
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 2;
      ctx.strokeRect(46, 52, 95, 58);
      ctx.beginPath();
      ctx.arc(BOARD_WIDTH - 90, BOARD_HEIGHT - 95, 34, 0, Math.PI * 2);
      ctx.stroke();
    } else if (pat === 'plastic') {
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      for (let i = 0; i < 240; i++) {
        ctx.fillRect(rand() * BOARD_WIDTH, rand() * BOARD_HEIGHT, 2, 2);
      }
      ctx.strokeStyle = 'rgba(100,116,139,0.18)';
      ctx.lineWidth = 6;
      roundRectPath(ctx, 18, 18, BOARD_WIDTH - 36, BOARD_HEIGHT - 36, 12);
      ctx.stroke();
    } else if (pat === 'metal') {
      const grad = ctx.createLinearGradient(0, 0, BOARD_WIDTH, 0);
      grad.addColorStop(0, '#9aa5b1');
      grad.addColorStop(0.5, '#cbd4dd');
      grad.addColorStop(1, '#8f9ba8');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, BOARD_WIDTH, BOARD_HEIGHT);
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 1;
      for (let y = 0; y < BOARD_HEIGHT; y += 4) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(BOARD_WIDTH, y);
        ctx.stroke();
      }
      // Embossed tray rim crease
      ctx.strokeStyle = 'rgba(30,41,59,0.25)';
      ctx.lineWidth = 4;
      roundRectPath(ctx, 26, 26, BOARD_WIDTH - 52, BOARD_HEIGHT - 52, 20);
      ctx.stroke();
    } else if (pat === 'concrete') {
      for (let i = 0; i < 650; i++) {
        ctx.fillStyle = rand() > 0.5 ? 'rgba(0,0,0,0.11)' : 'rgba(255,255,255,0.10)';
        const sz = 1 + rand() * 3.5;
        ctx.fillRect(rand() * BOARD_WIDTH, rand() * BOARD_HEIGHT, sz, sz);
      }
      ctx.strokeStyle = 'rgba(40,42,40,0.25)';
      ctx.lineWidth = 1.5;
      for (let i = 0; i < 6; i++) {
        let x = rand() * BOARD_WIDTH;
        let y = rand() * BOARD_HEIGHT;
        ctx.beginPath();
        ctx.moveTo(x, y);
        for (let s = 0; s < 4; s++) {
          x += (rand() - 0.5) * 75;
          y += (rand() - 0.5) * 75;
          ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }

    // Draw special surface features
    for (const feature of surface.features) {
      drawSurfaceFeature(ctx, feature);
    }

    // Subtle edge danger highlight (shows exact drop-off perimeter)
    ctx.strokeStyle = surface.visuals.borderColor;
    ctx.lineWidth = 8;
    roundRectPath(ctx, 2, 2, BOARD_WIDTH - 4, BOARD_HEIGHT - 4, 15);
    ctx.stroke();

    ctx.restore();
    this.surfaceCache.set(surface.id, off);
    return off;
  }
}

function drawSurfaceFeature(ctx: CanvasRenderingContext2D, feature: SurfaceFeature): void {
  const cx = feature.x * BOARD_WIDTH;
  const cy = feature.y * BOARD_HEIGHT;
  const w = feature.width * BOARD_WIDTH;
  const h = feature.height * BOARD_HEIGHT;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(feature.angle);

  if (feature.type === 'gap') {
    // Deep shadowed plank gap
    ctx.fillStyle = '#090d16';
    roundRectPath(ctx, -w * 0.5, -h * 0.5, w, h, 8);
    ctx.fill();
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([10, 8]);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = 'rgba(248, 113, 113, 0.75)';
    ctx.font = '700 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('DROP GAP', 0, 0);
  } else if (feature.type === 'slippery') {
    const grad = ctx.createRadialGradient(0, 0, 10, 0, 0, Math.max(w, h) * 0.55);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.72)');
    grad.addColorStop(0.65, 'rgba(125, 211, 252, 0.45)');
    grad.addColorStop(1, 'rgba(56, 189, 248, 0.12)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(0, 0, w * 0.5, h * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = 'rgba(14, 116, 144, 0.85)';
    ctx.font = '700 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('SLICK ICE', 0, 0);
  } else if (feature.visual === 'notebook') {
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 5;
    ctx.fillStyle = '#f8fafc';
    roundRectPath(ctx, -w * 0.5, -h * 0.5, w, h, 6);
    ctx.fill();
    ctx.shadowColor = 'transparent';

    // Ruled blue lines & red margin
    ctx.strokeStyle = '#bfdbfe';
    ctx.lineWidth = 1.2;
    for (let y = -h * 0.38; y < h * 0.44; y += 14) {
      ctx.beginPath();
      ctx.moveTo(-w * 0.44, y);
      ctx.lineTo(w * 0.46, y);
      ctx.stroke();
    }
    ctx.strokeStyle = '#fca5a5';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-w * 0.28, -h * 0.48);
    ctx.lineTo(-w * 0.28, h * 0.48);
    ctx.stroke();

    // Spiral binding rings along left edge
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2.5;
    for (let y = -h * 0.4; y <= h * 0.42; y += 16) {
      ctx.beginPath();
      ctx.arc(-w * 0.5, y, 5, -Math.PI * 0.6, Math.PI * 0.6);
      ctx.stroke();
    }
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 2;
    roundRectPath(ctx, -w * 0.5, -h * 0.5, w, h, 6);
    ctx.stroke();
  } else if (feature.visual === 'eraser') {
    ctx.shadowColor = 'rgba(0,0,0,0.4)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = '#a16207';
    roundRectPath(ctx, -w * 0.5, -h * 0.5, w, h, 6);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = '#475569';
    ctx.fillRect(-w * 0.48, h * 0.16, w * 0.96, h * 0.3);
    ctx.strokeStyle = '#713f12';
    ctx.lineWidth = 2;
    roundRectPath(ctx, -w * 0.5, -h * 0.5, w, h, 6);
    ctx.stroke();
  } else if (feature.visual === 'metal-rim') {
    const grad = ctx.createLinearGradient(-w * 0.5, 0, w * 0.5, 0);
    grad.addColorStop(0, '#475569');
    grad.addColorStop(0.5, '#f1f5f9');
    grad.addColorStop(1, '#475569');
    ctx.fillStyle = grad;
    roundRectPath(ctx, -w * 0.5, -h * 0.5, w, h, 8);
    ctx.fill();
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  ctx.restore();
}

/**
 * Draws any of the 20 original pens centered at (0, 0) pointing toward +X.
 * Used both on the live game board and in the Pen Selection screen previews.
 */
export function drawPenArt(
  ctx: CanvasRenderingContext2D,
  pen: PenConfig,
  playerColor: string,
  lengthPx: number,
  widthPx: number
): void {
  const halfL = lengthPx * 0.5;
  const halfW = widthPx * 0.5;
  const tipLen = Math.min(26, lengthPx * 0.22);
  const barrelStart = -halfL;
  const barrelEnd = halfL - tipLen;
  const barrelW = barrelEnd - barrelStart;

  // Special material base colors (while keeping a bold player-color band/barrel)
  let bodyFill = playerColor;
  let accentFill = '#f8fafc';
  if (pen.style === 'metal') {
    bodyFill = '#94a3b8';
    accentFill = playerColor;
  } else if (pen.style === 'bamboo') {
    bodyFill = '#d6b278';
    accentFill = playerColor;
  } else if (pen.style === 'carpenter') {
    bodyFill = '#d97706';
    accentFill = playerColor;
  } else if (pen.style === 'chalk-stick') {
    bodyFill = '#f1f5f9';
    accentFill = playerColor;
  } else if (pen.style === 'quill') {
    bodyFill = '#fef3c7';
    accentFill = playerColor;
  } else if (pen.style === 'bolt-action') {
    bodyFill = '#b48a3e';
    accentFill = playerColor;
  }

  // Feather plume for quill at tail
  if (pen.style === 'quill') {
    ctx.fillStyle = playerColor;
    ctx.beginPath();
    ctx.ellipse(-halfL * 0.55, 0, halfL * 0.48, halfW * 1.35, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  // Main barrel
  ctx.fillStyle = bodyFill;
  roundRectPath(ctx, barrelStart, -halfW, barrelW + 3, widthPx, Math.min(halfW * 0.7, 5));
  ctx.fill();

  // Top highlight sheen along barrel
  ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
  ctx.fillRect(barrelStart + 4, -halfW + 1.5, barrelW - 6, Math.max(2, widthPx * 0.24));

  // Player color identity band / grip zone
  ctx.fillStyle = pen.style === 'metal' || pen.style === 'bamboo' || pen.style === 'carpenter' || pen.style === 'chalk-stick' || pen.style === 'bolt-action'
    ? accentFill
    : 'rgba(15, 23, 42, 0.28)';
  ctx.fillRect(barrelEnd - barrelW * 0.32, -halfW, barrelW * 0.24, widthPx);

  // Style-specific visual details
  if (pen.style === 'bamboo') {
    ctx.strokeStyle = '#855827';
    ctx.lineWidth = 2;
    for (let x = barrelStart + 18; x < barrelEnd - 12; x += 26) {
      ctx.beginPath();
      ctx.moveTo(x, -halfW);
      ctx.lineTo(x, halfW);
      ctx.stroke();
    }
  } else if (pen.style === 'multicolour') {
    const tabs = ['#ef4444', '#3b82f6', '#22c55e', '#111827'];
    tabs.forEach((c, i) => {
      ctx.fillStyle = c;
      ctx.fillRect(barrelStart + 6 + i * 7, -halfW - 2.5, 5, 3);
    });
  } else if (pen.style === 'crayon') {
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(barrelStart + 12, -halfW, 4, widthPx);
    ctx.fillRect(barrelEnd - 14, -halfW, 4, widthPx);
  } else if (pen.style === 'uv-pen') {
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(barrelStart + 8, -2, barrelW * 0.45, 4);
  }

  // Barrel outline
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1.6;
  roundRectPath(ctx, barrelStart, -halfW, barrelW + 3, widthPx, Math.min(halfW * 0.7, 5));
  ctx.stroke();

  // Tip geometry
  ctx.fillStyle = pen.tipStyle === 'nib' ? '#fbbf24' : pen.tipStyle === 'dome' ? '#1e293b' : '#e2e8f0';
  ctx.beginPath();
  if (pen.tipStyle === 'chisel' || pen.tipStyle === 'wedge') {
    ctx.moveTo(barrelEnd, -halfW * 0.9);
    ctx.lineTo(halfL, -halfW * 0.35);
    ctx.lineTo(halfL, halfW * 0.55);
    ctx.lineTo(barrelEnd, halfW * 0.9);
  } else if (pen.tipStyle === 'flat') {
    ctx.rect(barrelEnd, -halfW * 0.88, tipLen * 0.85, widthPx * 0.88);
  } else if (pen.tipStyle === 'dome') {
    ctx.arc(barrelEnd, 0, halfW * 0.9, -Math.PI * 0.5, Math.PI * 0.5);
  } else if (pen.tipStyle === 'needle' || pen.tipStyle === 'brush') {
    ctx.moveTo(barrelEnd, -halfW * 0.75);
    ctx.lineTo(halfL, 0);
    ctx.lineTo(barrelEnd, halfW * 0.75);
  } else {
    ctx.moveTo(barrelEnd, -halfW * 0.92);
    ctx.lineTo(halfL, 0);
    ctx.lineTo(barrelEnd, halfW * 0.92);
  }
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Ink point dot
  ctx.fillStyle = playerColor;
  ctx.beginPath();
  ctx.arc(halfL - 2, 0, Math.min(2.5, halfW * 0.35), 0, Math.PI * 2);
  ctx.fill();

  // Pocket clip
  if (pen.clip) {
    ctx.fillStyle = '#e2e8f0';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.2;
    roundRectPath(ctx, barrelStart + 6, -halfW - 4, barrelW * 0.42, 4, 2);
    ctx.fill();
    ctx.stroke();
  }
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}
