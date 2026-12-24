import type { SoundProfile } from '@pen-fight/shared';

const SOUND_KEY = 'penfight_sound';
const VIBE_KEY = 'penfight_vibe';

export class AudioFeedback {
  private ctx: AudioContext | null = null;
  public soundEnabled: boolean;
  public vibrationEnabled: boolean;

  constructor() {
    this.soundEnabled = this.readBool(SOUND_KEY, true);
    this.vibrationEnabled = this.readBool(VIBE_KEY, true);
  }

  private readBool(key: string, fallback: boolean): boolean {
    try {
      const v = localStorage.getItem(key);
      if (v === null) return fallback;
      return v === '1';
    } catch {
      return fallback;
    }
  }

  public setSoundEnabled(enabled: boolean): void {
    this.soundEnabled = enabled;
    try {
      localStorage.setItem(SOUND_KEY, enabled ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }

  public setVibrationEnabled(enabled: boolean): void {
    this.vibrationEnabled = enabled;
    try {
      localStorage.setItem(VIBE_KEY, enabled ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }

  public unlock(): void {
    if (!this.soundEnabled) return;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  public vibrate(pattern: number | number[]): void {
    if (!this.vibrationEnabled) return;
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(pattern);
      } catch {
        // ignore unsupported vibration
      }
    }
  }

  public playFlick(power: number, profile: SoundProfile): void {
    this.vibrate(Math.round(12 + power * 24));
    if (!this.soundEnabled) return;
    this.unlock();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const baseFreq = profile === 'metal' ? 420 : profile === 'glass' ? 520 : profile === 'soft' ? 180 : 280;
    osc.type = profile === 'soft' ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(baseFreq + power * 180, now);
    osc.frequency.exponentialRampToValueAtTime(90, now + 0.09);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.18 * (0.4 + power * 0.6), now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  public playCollision(intensity: number, profile: SoundProfile, isObstacle: boolean): void {
    if (intensity > 0.35) {
      this.vibrate(Math.round(8 + intensity * 18));
    }
    if (!this.soundEnabled) return;
    this.unlock();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    let freq = 480;
    let duration = 0.07;
    let wave: OscillatorType = 'triangle';

    switch (profile) {
      case 'wood':
        freq = isObstacle ? 240 : 410;
        wave = 'triangle';
        duration = 0.07;
        break;
      case 'glass':
        freq = isObstacle ? 980 : 1240;
        wave = 'sine';
        duration = 0.11;
        break;
      case 'stone':
        freq = isObstacle ? 620 : 880;
        wave = 'triangle';
        duration = 0.06;
        break;
      case 'soft':
        freq = 150;
        wave = 'sine';
        duration = 0.08;
        break;
      case 'chalk':
        freq = 560;
        wave = 'sawtooth';
        duration = 0.05;
        break;
      case 'plastic':
        freq = 690;
        wave = 'square';
        duration = 0.05;
        break;
      case 'metal':
        freq = isObstacle ? 1120 : 1480;
        wave = 'sine';
        duration = 0.16;
        break;
    }

    osc.type = wave;
    osc.frequency.setValueAtTime(freq * (0.9 + Math.random() * 0.2), now);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.45, now + duration);

    const vol = Math.min(0.28, 0.06 + intensity * 0.22);
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.01);
  }

  public playFall(): void {
    this.vibrate([25, 30, 45]);
    if (!this.soundEnabled) return;
    this.unlock();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(460, now);
    osc.frequency.exponentialRampToValueAtTime(110, now + 0.28);

    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.31);
  }

  public playTick(): void {
    if (!this.soundEnabled) return;
    this.unlock();
    if (!this.ctx) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, now);
    gain.gain.setValueAtTime(0.07, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  public playWin(isMatchWin: boolean): void {
    this.vibrate(isMatchWin ? [40, 40, 60, 40, 90] : [35, 30, 50]);
    if (!this.soundEnabled) return;
    this.unlock();
    if (!this.ctx) return;

    const notes = isMatchWin ? [523.25, 659.25, 783.99, 1046.5] : [440, 554.37, 659.25];
    const now = this.ctx.currentTime;

    notes.forEach((freq, i) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      const t = now + i * 0.09;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.15, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + 0.25);
    });
  }
}
