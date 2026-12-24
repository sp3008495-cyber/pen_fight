import Matter from 'matter-js';
import { computePenPhysics, getPenById, getSurfaceById, type PenPhysicsParams } from './config.js';
import { getSeatLayouts } from './seats.js';
import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  PHYSICS_STEP_MS,
  type MatchEvent,
  type PenState,
  type PlayerConfig,
  type ShotInput,
  type SurfaceConfig,
  type SurfaceFeature,
} from './types.js';

interface ManagedPen {
  playerId: string;
  penId: string;
  color: string;
  body: Matter.Body;
  params: PenPhysicsParams;
  eliminated: boolean;
  eliminatedReason?: 'edge' | 'gap' | 'quit';
  fallProgress: number;
}

const STOP_LINEAR_SPEED = 0.14;
const STOP_ANGULAR_SPEED = 0.014;
const MAX_LINEAR_SPEED = 42;
const MAX_ANGULAR_SPEED = 0.65;

export class PenPhysicsWorld {
  private engine: Matter.Engine;
  private surface: SurfaceConfig;
  private pens: Map<string, ManagedPen> = new Map();
  private obstacleBodies: Matter.Body[] = [];
  private pendingEvents: MatchEvent[] = [];

  constructor(surfaceId: string, players: PlayerConfig[]) {
    this.surface = getSurfaceById(surfaceId);
    this.engine = Matter.Engine.create({
      gravity: { x: 0, y: 0, scale: 0 },
      positionIterations: 8,
      velocityIterations: 6,
    });

    this.setupSurfaceObstacles();
    this.setupPens(players);
    this.setupCollisionListener();
  }

  private setupSurfaceObstacles(): void {
    for (const feature of this.surface.features) {
      if (feature.type !== 'obstacle') continue;
      const cx = feature.x * BOARD_WIDTH;
      const cy = feature.y * BOARD_HEIGHT;
      const w = feature.width * BOARD_WIDTH;
      const h = feature.height * BOARD_HEIGHT;
      const body = Matter.Bodies.rectangle(cx, cy, w, h, {
        isStatic: true,
        angle: feature.angle,
        restitution: feature.restitution ?? this.surface.bounce,
        friction: 0.15,
        label: `obstacle:${feature.id}`,
      });
      this.obstacleBodies.push(body);
      Matter.Composite.add(this.engine.world, body);
    }
  }

  private setupPens(players: PlayerConfig[]): void {
    const seats = getSeatLayouts(players.length);
    players.forEach((player, idx) => {
      const seat = seats[player.seatIndex] ?? seats[idx];
      const penCfg = getPenById(player.penId);
      const params = computePenPhysics(penCfg);
      const combinedRestitution = Math.min(0.96, (params.restitution + this.surface.bounce) * 0.55);

      const body = Matter.Bodies.rectangle(
        seat.spawnX,
        seat.spawnY,
        params.lengthPx,
        params.widthPx,
        {
          angle: seat.spawnAngle,
          restitution: combinedRestitution,
          friction: 0.12,
          frictionStatic: 0.2,
          frictionAir: 0, // We apply custom top-down Coulomb + viscous surface friction
          chamfer: { radius: Math.min(params.widthPx * 0.42, 7) },
          label: `pen:${player.id}`,
        }
      );

      Matter.Body.setMass(body, params.mass);
      // Set realistic rod moment of inertia: I = m * (L^2 + W^2) / 12
      const inertia = (params.mass * (params.lengthPx * params.lengthPx + params.widthPx * params.widthPx)) / 12;
      Matter.Body.setInertia(body, inertia);

      this.pens.set(player.id, {
        playerId: player.id,
        penId: penCfg.id,
        color: player.color,
        body,
        params,
        eliminated: false,
        fallProgress: 0,
      });

      Matter.Composite.add(this.engine.world, body);
    });
  }

  private setupCollisionListener(): void {
    Matter.Events.on(this.engine, 'collisionStart', (event) => {
      for (const pair of event.pairs) {
        const { bodyA, bodyB } = pair;
        const dvx = bodyA.velocity.x - bodyB.velocity.x;
        const dvy = bodyA.velocity.y - bodyB.velocity.y;
        const relSpeed = Math.hypot(dvx, dvy);
        if (relSpeed < 0.8) continue;

        const isObstacle =
          bodyA.label.startsWith('obstacle:') || bodyB.label.startsWith('obstacle:');
        const intensity = Math.min(1, relSpeed / 22);
        const midX = (bodyA.position.x + bodyB.position.x) * 0.5;
        const midY = (bodyA.position.y + bodyB.position.y) * 0.5;

        this.pendingEvents.push({
          type: 'collision',
          intensity,
          kind: isObstacle ? 'obstacle' : 'pen',
          x: midX,
          y: midY,
        });
      }
    });
  }

  public getSurface(): SurfaceConfig {
    return this.surface;
  }

  public applyShot(shot: ShotInput): boolean {
    const managed = this.pens.get(shot.playerId);
    if (!managed || managed.eliminated) return false;

    const clampedPower = Math.max(0.08, Math.min(1, shot.power));
    const clampedOffset = Math.max(-1, Math.min(1, shot.touchOffset));

    // Quadratic-ish curve gives crisp fine control at low power and punchy full flicks
    const powerCurve = 0.22 + 0.78 * Math.pow(clampedPower, 1.15);
    const impulseMag = managed.params.maxImpulse * powerCurve;
    const jx = Math.cos(shot.angle) * impulseMag;
    const jy = Math.sin(shot.angle) * impulseMag;

    // Linear velocity change: dv = J / m
    const dvx = jx / managed.params.mass;
    const dvy = jy / managed.params.mass;

    // Compute world lever arm vector r from pen COM to touch point along pen axis
    const halfLen = managed.params.lengthPx * 0.5;
    const leverDist = clampedOffset * halfLen * 0.92;
    const rx = Math.cos(managed.body.angle) * leverDist;
    const ry = Math.sin(managed.body.angle) * leverDist;

    // 2D cross product r x J = rx*jy - ry*jx -> angular impulse
    // Scaled so touching near the tip/tail produces lively, intuitive Pen Fight spin,
    // while touching the center (offset ~ 0) drives straight with virtually zero rotation.
    const torqueImpulse = (rx * jy - ry * jx) * 1.55 * managed.params.spinMultiplier;
    const dw = torqueImpulse / Math.max(1, managed.body.inertia);

    const newVx = clamp(managed.body.velocity.x + dvx, -MAX_LINEAR_SPEED, MAX_LINEAR_SPEED);
    const newVy = clamp(managed.body.velocity.y + dvy, -MAX_LINEAR_SPEED, MAX_LINEAR_SPEED);
    const newW = clamp(managed.body.angularVelocity + dw, -MAX_ANGULAR_SPEED, MAX_ANGULAR_SPEED);

    Matter.Body.setVelocity(managed.body, { x: newVx, y: newVy });
    Matter.Body.setAngularVelocity(managed.body, newW);

    return true;
  }

  public removePen(playerId: string, reason: 'edge' | 'gap' | 'quit' = 'quit'): boolean {
    const managed = this.pens.get(playerId);
    if (!managed || managed.eliminated) return false;
    managed.eliminated = true;
    managed.eliminatedReason = reason;
    managed.fallProgress = reason === 'quit' ? 1 : 0.05;
    Matter.Composite.remove(this.engine.world, managed.body);
    return true;
  }

  /**
   * Advances physics by one fixed step (1/60s) and returns any events generated during this tick.
   */
  public step(activeShooterId: string | null): MatchEvent[] {
    this.pendingEvents = [];

    // Apply top-down surface friction + slippery zone modifiers before stepping
    for (const managed of this.pens.values()) {
      if (managed.eliminated) {
        if (managed.fallProgress < 1) {
          managed.fallProgress = Math.min(1, managed.fallProgress + 0.065);
        }
        continue;
      }

      const body = managed.body;
      const zoneMultiplier = this.getFrictionMultiplierAt(body.position.x, body.position.y);
      const effFriction = this.surface.friction * managed.params.gripFactor * zoneMultiplier;
      const effAngDamp = this.surface.angularDamping * managed.params.gripFactor * zoneMultiplier;

      // Viscous + Coulomb-style linear drag so pens decelerate crisply to a stop
      const speed = Math.hypot(body.velocity.x, body.velocity.y);
      if (speed > 0.0001) {
        const viscousScale = Math.max(0, 1 - effFriction * 0.52);
        const coulombDecel = effFriction * 2.1;
        const nextSpeed = Math.max(0, speed * viscousScale - coulombDecel);
        const ratio = nextSpeed / speed;
        Matter.Body.setVelocity(body, {
          x: clamp(body.velocity.x * ratio, -MAX_LINEAR_SPEED, MAX_LINEAR_SPEED),
          y: clamp(body.velocity.y * ratio, -MAX_LINEAR_SPEED, MAX_LINEAR_SPEED),
        });
      }

      // Angular damping
      const angSpeed = Math.abs(body.angularVelocity);
      if (angSpeed > 0.0001) {
        const angScale = Math.max(0, 1 - effAngDamp * 0.65);
        const angDecel = effAngDamp * 0.032;
        const nextAng = Math.max(0, angSpeed * angScale - angDecel);
        Matter.Body.setAngularVelocity(body, Math.sign(body.angularVelocity) * nextAng);
      }
    }

    Matter.Engine.update(this.engine, PHYSICS_STEP_MS);

    // Check center-of-mass elimination (board edges + surface gaps)
    for (const managed of this.pens.values()) {
      if (managed.eliminated) continue;
      const { x, y } = managed.body.position;
      let reason: 'edge' | 'gap' | null = null;

      if (x < 0 || x > BOARD_WIDTH || y < 0 || y > BOARD_HEIGHT) {
        reason = 'edge';
      } else if (this.isPointInGap(x, y)) {
        reason = 'gap';
      }

      if (reason) {
        managed.eliminated = true;
        managed.eliminatedReason = reason;
        managed.fallProgress = 0.05;
        Matter.Composite.remove(this.engine.world, managed.body);
        this.pendingEvents.push({
          type: 'pen_eliminated',
          playerId: managed.playerId,
          reason,
          selfFall: managed.playerId === activeShooterId,
        });
      }
    }

    return this.pendingEvents;
  }

  public isSettled(): boolean {
    for (const managed of this.pens.values()) {
      if (managed.eliminated) continue;
      const speed = Math.hypot(managed.body.velocity.x, managed.body.velocity.y);
      if (speed > STOP_LINEAR_SPEED || Math.abs(managed.body.angularVelocity) > STOP_ANGULAR_SPEED) {
        return false;
      }
    }
    return true;
  }

  public forceStopAll(): void {
    for (const managed of this.pens.values()) {
      if (managed.eliminated) continue;
      Matter.Body.setVelocity(managed.body, { x: 0, y: 0 });
      Matter.Body.setAngularVelocity(managed.body, 0);
    }
  }

  public getAlivePlayerIds(): string[] {
    const alive: string[] = [];
    for (const managed of this.pens.values()) {
      if (!managed.eliminated) alive.push(managed.playerId);
    }
    return alive;
  }

  public getPenStates(): PenState[] {
    const result: PenState[] = [];
    for (const managed of this.pens.values()) {
      result.push({
        playerId: managed.playerId,
        penId: managed.penId,
        color: managed.color,
        x: managed.body.position.x,
        y: managed.body.position.y,
        angle: managed.body.angle,
        vx: managed.body.velocity.x,
        vy: managed.body.velocity.y,
        angularVelocity: managed.body.angularVelocity,
        lengthPx: managed.params.lengthPx,
        widthPx: managed.params.widthPx,
        eliminated: managed.eliminated,
        eliminatedReason: managed.eliminatedReason,
        fallProgress: managed.fallProgress,
      });
    }
    return result;
  }

  public getPenState(playerId: string): PenState | undefined {
    const managed = this.pens.get(playerId);
    if (!managed) return undefined;
    return {
      playerId: managed.playerId,
      penId: managed.penId,
      color: managed.color,
      x: managed.body.position.x,
      y: managed.body.position.y,
      angle: managed.body.angle,
      vx: managed.body.velocity.x,
      vy: managed.body.velocity.y,
      angularVelocity: managed.body.angularVelocity,
      lengthPx: managed.params.lengthPx,
      widthPx: managed.params.widthPx,
      eliminated: managed.eliminated,
      eliminatedReason: managed.eliminatedReason,
      fallProgress: managed.fallProgress,
    };
  }

  private getFrictionMultiplierAt(x: number, y: number): number {
    for (const feature of this.surface.features) {
      if (feature.type !== 'slippery') continue;
      if (pointInOrientedRect(x, y, feature)) {
        return feature.frictionMultiplier ?? 0.3;
      }
    }
    return 1;
  }

  private isPointInGap(x: number, y: number): boolean {
    for (const feature of this.surface.features) {
      if (feature.type !== 'gap') continue;
      if (pointInOrientedRect(x, y, feature)) {
        return true;
      }
    }
    return false;
  }
}

function pointInOrientedRect(px: number, py: number, feature: SurfaceFeature): boolean {
  const cx = feature.x * BOARD_WIDTH;
  const cy = feature.y * BOARD_HEIGHT;
  const hw = feature.width * BOARD_WIDTH * 0.5;
  const hh = feature.height * BOARD_HEIGHT * 0.5;
  const dx = px - cx;
  const dy = py - cy;
  const cos = Math.cos(-feature.angle);
  const sin = Math.sin(-feature.angle);
  const lx = dx * cos - dy * sin;
  const ly = dx * sin + dy * cos;
  return Math.abs(lx) <= hw && Math.abs(ly) <= hh;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}
