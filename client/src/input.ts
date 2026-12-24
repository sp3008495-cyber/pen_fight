import type { PenState, ShotInput } from '@pen-fight/shared';

export interface AimDragState {
  active: boolean;
  pointerId: number;
  playerId: string;
  touchWorldX: number;
  touchWorldY: number;
  currentWorldX: number;
  currentWorldY: number;
  touchOffset: number; // -1..1 along pen axis
  angle: number;       // launch direction
  power: number;       // 0..1
  cancelled: boolean;
}

const MAX_DRAG_PX = 185;
const MIN_DRAG_PX = 14;
const HIT_PADDING_PX = 32;

export class TouchAimController {
  private canvas: HTMLCanvasElement;
  private screenToWorld: (clientX: number, clientY: number) => { x: number; y: number };
  private getControllablePen: () => PenState | null;
  private onShot: (shot: ShotInput) => void;
  private onFirstGesture: () => void;

  public drag: AimDragState = {
    active: false,
    pointerId: -1,
    playerId: '',
    touchWorldX: 0,
    touchWorldY: 0,
    currentWorldX: 0,
    currentWorldY: 0,
    touchOffset: 0,
    angle: 0,
    power: 0,
    cancelled: true,
  };

  constructor(
    canvas: HTMLCanvasElement,
    screenToWorld: (clientX: number, clientY: number) => { x: number; y: number },
    getControllablePen: () => PenState | null,
    onShot: (shot: ShotInput) => void,
    onFirstGesture: () => void
  ) {
    this.canvas = canvas;
    this.screenToWorld = screenToWorld;
    this.getControllablePen = getControllablePen;
    this.onShot = onShot;
    this.onFirstGesture = onFirstGesture;

    this.handlePointerDown = this.handlePointerDown.bind(this);
    this.handlePointerMove = this.handlePointerMove.bind(this);
    this.handlePointerUp = this.handlePointerUp.bind(this);
    this.handlePointerCancel = this.handlePointerCancel.bind(this);

    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('pointermove', this.handlePointerMove);
    canvas.addEventListener('pointerup', this.handlePointerUp);
    canvas.addEventListener('pointercancel', this.handlePointerCancel);
  }

  public destroy(): void {
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerup', this.handlePointerUp);
    this.canvas.removeEventListener('pointercancel', this.handlePointerCancel);
  }

  public cancel(): void {
    this.drag.active = false;
    this.drag.pointerId = -1;
    this.drag.cancelled = true;
  }

  private handlePointerDown(ev: PointerEvent): void {
    this.onFirstGesture();
    if (this.drag.active) return;

    const pen = this.getControllablePen();
    if (!pen || pen.eliminated) return;

    const pt = this.screenToWorld(ev.clientX, ev.clientY);
    // Transform touch point into pen's local coordinates
    const dx = pt.x - pen.x;
    const dy = pt.y - pen.y;
    const cos = Math.cos(-pen.angle);
    const sin = Math.sin(-pen.angle);
    const localX = dx * cos - dy * sin;
    const localY = dx * sin + dy * cos;

    const halfLen = pen.lengthPx * 0.5;
    const halfWid = pen.widthPx * 0.5;

    if (
      Math.abs(localX) > halfLen + HIT_PADDING_PX ||
      Math.abs(localY) > halfWid + HIT_PADDING_PX
    ) {
      return;
    }

    // Clamp touch offset along pen barrel to [-1, 1]
    const touchOffset = Math.max(-1, Math.min(1, localX / Math.max(1, halfLen)));
    const anchorDist = touchOffset * halfLen;
    const anchorX = pen.x + Math.cos(pen.angle) * anchorDist;
    const anchorY = pen.y + Math.sin(pen.angle) * anchorDist;

    this.drag = {
      active: true,
      pointerId: ev.pointerId,
      playerId: pen.playerId,
      touchWorldX: anchorX,
      touchWorldY: anchorY,
      currentWorldX: pt.x,
      currentWorldY: pt.y,
      touchOffset,
      angle: pen.angle,
      power: 0,
      cancelled: true,
    };

    try {
      this.canvas.setPointerCapture(ev.pointerId);
    } catch {
      // ignore if capture unavailable
    }
  }

  private handlePointerMove(ev: PointerEvent): void {
    if (!this.drag.active || ev.pointerId !== this.drag.pointerId) return;
    const pt = this.screenToWorld(ev.clientX, ev.clientY);
    this.drag.currentWorldX = pt.x;
    this.drag.currentWorldY = pt.y;

    // Slingshot: pull back from anchor -> launch in opposite direction
    const pullDx = this.drag.touchWorldX - pt.x;
    const pullDy = this.drag.touchWorldY - pt.y;
    const dist = Math.hypot(pullDx, pullDy);

    if (dist < MIN_DRAG_PX) {
      this.drag.cancelled = true;
      this.drag.power = 0;
    } else {
      this.drag.cancelled = false;
      this.drag.angle = Math.atan2(pullDy, pullDx);
      this.drag.power = Math.min(1, (dist - MIN_DRAG_PX) / (MAX_DRAG_PX - MIN_DRAG_PX));
    }
  }

  private handlePointerUp(ev: PointerEvent): void {
    if (!this.drag.active || ev.pointerId !== this.drag.pointerId) return;
    const { cancelled, playerId, angle, power, touchOffset } = this.drag;
    this.cancel();

    try {
      this.canvas.releasePointerCapture(ev.pointerId);
    } catch {
      // ignore
    }

    if (!cancelled && power >= 0.05) {
      this.onShot({
        playerId,
        angle,
        power: Math.max(0.08, power),
        touchOffset,
      });
    }
  }

  private handlePointerCancel(ev: PointerEvent): void {
    if (ev.pointerId === this.drag.pointerId) {
      this.cancel();
    }
  }
}
