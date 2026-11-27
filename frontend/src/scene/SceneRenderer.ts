import { ASSETS } from '../config/assets';
import { flightClock } from '../state/flightClock';
import { fxBus } from '../state/fxBus';
import type { FxEvent } from '../state/fxBus';
import { useGameStore } from '../state/gameStore';
import { useSettingsStore } from '../state/settingsStore';
import type { AnimationQuality } from '../state/settingsStore';
import type { RoundPhase } from '../types/game';
import { floorMultiplier, formatMultiplier } from '../utils/multiplier';
import { BatFlight } from './bats';
import { ParticleSystem } from './particles';
import { ARRIVAL_MS, flightBounds, flightProgress, headingAt, pointAt, smoothstep } from './trajectory';
import type { FlightBounds, Point } from './trajectory';
import { WitchSprite } from './witchSprite';
import type { WitchStage } from './witchSprite';
import { appScale, subscribeToFit } from '../fitToScreen';

export interface SceneElements {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  witch: HTMLCanvasElement | HTMLImageElement;
  witchVideo: HTMLVideoElement | null;
  witchJumpVideo: HTMLVideoElement | null;
  witchFallVideo: HTMLVideoElement | null;
  background: HTMLElement;
  multiplierValue: HTMLElement;
  /** Null where transparent video can't play, which leaves the sky without a bat. */
  batVideo: HTMLVideoElement | null;
}

type WitchMode = 'idle' | 'flying' | 'falling' | 'hidden' | 'returning';

interface QualityProfile {
  capacity: number;
  dprCap: number;
  emitScale: number;
  /** How often a bat flies past, 0 for never. */
  bats: number;
}

const QUALITY: Record<AnimationQuality, QualityProfile> = {
  high: { capacity: 700, dprCap: 2, emitScale: 1, bats: 1 },
  medium: { capacity: 320, dprCap: 1.5, emitScale: 0.55, bats: 0.6 },
  low: { capacity: 110, dprCap: 1, emitScale: 0.22, bats: 0 },
};

const MILESTONES = [2, 5, 10, 25, 50, 100, 250, 500, 1000];
const TRAIL_SAMPLES = 48;
const FALL_DURATION_S = 1.25;
/** Long enough to watch the fall video before she leaves through the bottom of the scene. */
const FILMED_FALL_DURATION_S = 2.2;
/** How much of the filmed fall it takes her to level out from her climbing angle. */
const FILMED_FALL_LEVEL_T = 0.25;
const RETURN_DURATION_S = 0.95;
/** She is lit up white-hot by the blast for this long, which also hides the cut to the fall video. */
const WITCH_BLAST_GLOW_S = 0.28;
const MAX_FRAME_DT = 0.05;
const DEG = Math.PI / 180;
const MAX_CLIMB_DEG = -34;
const FLOAT_SPEED = 0.9;
const FLOAT_HEIGHT_RATIO = 0.005;
const FLOAT_SWAY_SPEED = 0.6;
const FLOAT_SWAY_DEG = 0.5;
const FLOAT_FADE_S = 1.5;
/** She jumps onto the broom this long before take-off, staying in place until the round starts. */
const JUMP_LEAD_MS = 5000;
const TAKEOFF_EASE_MS = 1000;
/** How quickly the background pans after her arrival: most of the way to its right edge after about twice this. */
const BACKGROUND_DRIFT_MS = 9000;
/** How quickly the background settles back into place for the next round. */
const BACKGROUND_RETURN_SPEED = 2.5;

const rand = (min: number, max: number) => min + Math.random() * (max - min);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeOut = (t: number) => 1 - (1 - t) * (1 - t) * (1 - t);

interface Shockwave {
  x: number;
  y: number;
  radius: number;
  alpha: number;
  color: string;
  /** Set for a soft ring that bursts outwards and slows down. Others spread at a steady rate. */
  speed?: number;
}

interface Flash {
  color: string;
  alpha: number;
  /** How quickly it fades, per second. */
  decay: number;
  /** Set for light that spreads from this point. Others tint the whole scene evenly. */
  at?: Point;
}

/**
 * Draws the scene without React. Everything reads the flight clock on each animation frame and
 * writes straight to the canvas or to element transforms, so a running round causes no re-renders.
 */
export class SceneRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly els: SceneElements;
  private readonly particles: ParticleSystem;
  private readonly sprite: WitchSprite | null;
  private readonly bat: BatFlight | null;
  private readonly observer: ResizeObserver;
  /** A new fit scale changes the canvas's resolution even when its layout size stays the same. */
  private readonly unsubscribeFit: () => void;
  private readonly unsubscribe: () => void;
  private raf = 0;
  private lastFrame = 0;
  private width = 1;
  private height = 1;
  private witchWidth = 200;
  private bounds: FlightBounds = flightBounds(1, 1, { x: 0, y: 0 });
  private mode: WitchMode = 'idle';
  private modeTime = 0;
  private floatBlend = 0;
  private lastPhase: RoundPhase = 'WAITING';
  private shownText = '';
  private nextMilestone = 0;
  private emitDebt = 0;
  private smokeDebt = 0;
  private time = 0;
  private flash: Flash | null = null;
  private shockwaves: Shockwave[] = [];
  private witchGlow = 0;
  private fallFrom = { x: 0, y: 0, rotation: 0, scale: 1 };
  private trailFade = 1;
  private lastProgress = 0;
  private backgroundTarget = 0;
  private backgroundDrift = 0;
  /** How much of the background's width is beyond the scene's right edge, in pixels. */
  private backgroundSpare = 0;
  private dpr = 1;
  private quality: AnimationQuality = 'high';
  private witchPos: Point = { x: 0, y: 0 };
  private witchRotation = 0;
  private witchScale = 1;

  constructor(els: SceneElements) {
    this.els = els;
    this.ctx = els.canvas.getContext('2d')!;
    this.quality = useSettingsStore.getState().quality;
    this.particles = new ParticleSystem(QUALITY[this.quality].capacity);
    this.sprite = els.witch instanceof HTMLCanvasElement && els.witchVideo && els.witchJumpVideo && els.witchFallVideo
      ? new WitchSprite(els.witch, els.witchVideo, els.witchJumpVideo, els.witchFallVideo)
      : null;
    this.bat = els.batVideo ? new BatFlight(els.batVideo) : null;
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(els.root);
    this.unsubscribeFit = subscribeToFit(() => this.resize());
    this.resize();
    this.unsubscribe = fxBus.subscribe((event) => this.onFx(event));
    this.raf = requestAnimationFrame(this.frame);
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.observer.disconnect();
    this.unsubscribeFit();
    this.unsubscribe();
  }

  private get reducedMotion(): boolean {
    return useSettingsStore.getState().reducedMotion;
  }

  private get flameLit(): boolean {
    return this.sprite?.flameLit ?? true;
  }

  /** Time since her jump was due to start, negative while it is still to come. */
  private jumpClockMs(now: number): number {
    if (this.mode === 'flying') return JUMP_LEAD_MS + flightClock.elapsedMs(now);
    const { phase, phaseDeadline } = useGameStore.getState();
    return phase === 'COUNTDOWN' && phaseDeadline !== null ? JUMP_LEAD_MS - (phaseDeadline - now) : -1;
  }

  private witchStage(jumpMs: number): WitchStage {
    if (this.mode === 'falling') return 'falling';
    if (this.mode === 'hidden') return 'gone';
    return jumpMs >= 0 ? 'airborne' : 'ready';
  }

  private resize(): void {
    // The scene is drawn in the app's own pixels. When the app is scaled down to fit a small screen
    // (fitToScreen.ts), the page reports the shrunken size, so it is scaled back up here, and the canvas gets
    // the resolution the screen really shows it at.
    const scale = appScale();
    const rect = this.els.root.getBoundingClientRect();
    this.width = Math.max(1, rect.width / scale);
    this.height = Math.max(1, rect.height / scale);
    this.dpr = Math.min(window.devicePixelRatio || 1, QUALITY[this.quality].dprCap) * scale;
    this.els.canvas.width = Math.round(this.width * this.dpr);
    this.els.canvas.height = Math.round(this.height * this.dpr);

    // The background fills the scene's height from its left edge (or its width, cropped top and bottom, on a
    // very wide scene). Her size and resting place come from the picture, so she sits on its wall at any size.
    const { aspect, seat, witchWidth } = ASSETS.background;
    const innerWidth = Math.max(1, this.els.root.clientWidth);
    const innerHeight = Math.max(1, this.els.root.clientHeight);
    const imageHeight = Math.max(innerHeight, innerWidth / aspect);
    const imageTop = (innerHeight - imageHeight) / 2;
    this.backgroundSpare = Math.max(0, imageHeight * aspect - innerWidth);
    this.witchWidth = imageHeight * witchWidth;
    this.els.witch.style.width = `${this.witchWidth}px`;
    this.sprite?.resize(this.witchWidth * this.dpr, (this.witchWidth / ASSETS.witch.aspect) * this.dpr);
    this.bounds = flightBounds(this.width, this.height, {
      x: seat.x * imageHeight * aspect,
      y: imageTop + seat.y * imageHeight,
    });
  }

  private frame = (now: number): void => {
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(MAX_FRAME_DT, this.lastFrame ? (now - this.lastFrame) / 1000 : 0);
    this.lastFrame = now;
    this.time += dt;

    this.applyQuality();
    this.syncPhase();
    // Holding on one frame respects reduced motion, and saves decoding on low quality.
    const jumpMs = this.jumpClockMs(now);
    this.sprite?.update(this.witchStage(jumpMs), jumpMs, !this.reducedMotion && this.quality !== 'low');
    this.updateWitch(dt, now);
    this.updateMultiplier(now);
    this.updateBackground(dt);
    this.emitAmbient(dt);
    this.bat?.update(dt, this.width, this.height, this.reducedMotion ? 0 : QUALITY[this.quality].bats);
    this.particles.update(dt);
    this.render(dt);
  };

  private applyQuality(): void {
    const quality = useSettingsStore.getState().quality;
    if (quality === this.quality) return;
    this.quality = quality;
    this.particles.setCapacity(QUALITY[quality].capacity);
    this.resize();
  }

  private syncPhase(): void {
    const { phase } = useGameStore.getState();
    if (phase === this.lastPhase) return;
    const previous = this.lastPhase;
    this.lastPhase = phase;

    if (phase === 'RUNNING') {
      this.setMode('flying');
      this.trailFade = 1;
      this.nextMilestone = 0;
    } else if (phase === 'CRASHED') {
      if (this.mode === 'flying') this.setMode('falling');
      else if (previous !== 'RUNNING') this.setMode('hidden');
    } else if (phase === 'WAITING' || phase === 'COUNTDOWN') {
      if (this.mode === 'hidden' || this.mode === 'falling') this.setMode('returning');
      else if (this.mode === 'flying') this.setMode('idle');
    }
  }

  private setMode(mode: WitchMode): void {
    this.mode = mode;
    this.modeTime = 0;
    if (mode === 'falling') {
      this.fallFrom = { x: this.witchPos.x, y: this.witchPos.y, rotation: this.witchRotation, scale: this.witchScale };
    }
  }

  private updateWitch(dt: number, now: number): void {
    this.modeTime += dt;
    const reduced = this.reducedMotion;
    // She only hovers once she is on the broom, not while crouching on the ground.
    const grounded = reduced || !this.flameLit;
    const home = pointAt(0, this.bounds);
    let { x, y } = home;
    let rotation = 0;
    let scale = 1;
    let opacity = 1;
    // Faded in, so the hover has no jolt when it starts part-way through a sine wave.
    this.floatBlend = clamp01(this.floatBlend + (grounded ? -dt : dt) / FLOAT_FADE_S);
    const floatStrength = reduced ? 0 : smoothstep(this.floatBlend);
    const floatY = Math.sin(this.time * FLOAT_SPEED) * this.height * FLOAT_HEIGHT_RATIO * floatStrength;
    const floatRotation = Math.sin(this.time * FLOAT_SWAY_SPEED) * FLOAT_SWAY_DEG * DEG * floatStrength;

    switch (this.mode) {
      case 'idle':
        y += floatY;
        rotation = floatRotation;
        break;
      case 'flying': {
        const elapsed = flightClock.elapsedMs(now);
        // Eases her away from the hover. Only her picture is affected, not the multiplier.
        const progress = flightProgress(elapsed) * smoothstep(elapsed / TAKEOFF_EASE_MS);
        this.lastProgress = progress;
        const point = pointAt(progress, this.bounds);
        x = point.x;
        y = point.y;
        rotation = Math.min(0, Math.max(MAX_CLIMB_DEG * DEG, headingAt(progress, this.bounds)) - ASSETS.witch.pitchDeg * DEG);
        scale = 1 - progress * 0.26;
        // She follows the curve exactly. The hover only fades out, so take-off has no jolt, and
        // the video supplies all the life she needs from there.
        const sinceArrival = elapsed - ARRIVAL_MS;
        // Once at the end she hovers again, and the background pans right to keep the journey going.
        const arrived = smoothstep(sinceArrival / (FLOAT_FADE_S * 1000));
        const hover = Math.max(1 - smoothstep(this.modeTime / FLOAT_FADE_S), arrived);
        y += floatY * hover;
        rotation += floatRotation * hover;
        this.backgroundTarget = sinceArrival > 0
          ? (1 - Math.exp(-sinceArrival / BACKGROUND_DRIFT_MS)) * smoothstep(sinceArrival / TAKEOFF_EASE_MS)
          : 0;
        this.emitFlight(dt, progress);
        break;
      }
      case 'falling': {
        const filmed = !reduced && (this.sprite?.fallShowing ?? false);
        const t = clamp01(this.modeTime / (filmed ? FILMED_FALL_DURATION_S : FALL_DURATION_S));
        if (reduced) {
          ({ x, y } = this.fallFrom);
          rotation = this.fallFrom.rotation;
          scale = this.fallFrom.scale;
          opacity = 1 - t;
        } else {
          x = this.fallFrom.x - this.width * 0.05 * t;
          if (filmed) {
            // The video does the flailing, so she only levels out and drops, staying the same size.
            const artAboveAnchor = (this.witchWidth / ASSETS.witch.aspect) * ASSETS.witch.anchor.y * this.fallFrom.scale;
            const drop = this.height + artAboveAnchor - this.fallFrom.y;
            y = this.fallFrom.y - this.height * 0.03 * Math.sin(t * Math.PI) + drop * t * t;
            rotation = this.fallFrom.rotation * (1 - smoothstep(t / FILMED_FALL_LEVEL_T));
            scale = this.fallFrom.scale;
          } else {
            y = this.fallFrom.y - this.height * 0.03 * Math.sin(t * Math.PI * 0.6) + this.height * 0.75 * t * t;
            rotation = this.fallFrom.rotation + t * t * 210 * DEG;
            scale = this.fallFrom.scale * (1 - t * 0.45);
            opacity = 1 - clamp01((t - 0.35) / 0.65);
          }
          if (Math.random() < QUALITY[this.quality].emitScale * dt * 40) {
            this.particles.spawn({
              x, y,
              vx: rand(-30, 30), vy: rand(-50, -10),
              life: rand(0.7, 1.4), size: rand(40, 90), growth: 60,
              kind: 'smoke', additive: false,
            });
          }
        }
        if (t >= 1) this.setMode('hidden');
        break;
      }
      case 'hidden':
        opacity = 0;
        break;
      case 'returning': {
        const t = clamp01(this.modeTime / RETURN_DURATION_S);
        const eased = easeOut(t);
        x = home.x - (grounded ? 0 : this.width * 0.3 * (1 - eased));
        y = home.y + floatY + (grounded ? 0 : this.height * 0.06 * (1 - eased));
        rotation = floatRotation;
        opacity = eased;
        if (t >= 1) this.setMode('idle');
        break;
      }
    }

    this.witchPos = { x, y };
    this.witchRotation = rotation;
    this.witchScale = scale;

    const w = this.witchWidth;
    const h = w / ASSETS.witch.aspect;
    const left = x - w * ASSETS.witch.anchor.x;
    // The sprite's canvas has spare room above the artwork, so her anchor sits lower within it.
    const anchorY = h * ASSETS.witch.anchor.y + (this.sprite ? h * ASSETS.witch.jump.padding.top : 0);
    const top = y - anchorY;
    const el = this.els.witch;
    el.style.transformOrigin = `${(w * ASSETS.witch.anchor.x).toFixed(2)}px ${anchorY.toFixed(2)}px`;
    el.style.transform = `translate3d(${left.toFixed(2)}px,${top.toFixed(2)}px,0) rotate(${rotation.toFixed(4)}rad) scale(${scale.toFixed(4)})`;
    el.style.opacity = opacity.toFixed(3);

    const glow = this.mode === 'falling' && !reduced ? 1 - clamp01(this.modeTime / WITCH_BLAST_GLOW_S) : 0;
    if (glow !== this.witchGlow) {
      this.witchGlow = glow;
      el.style.filter = glow > 0 ? `brightness(${(1 + glow * 3.5).toFixed(2)}) saturate(${(1 - glow * 0.6).toFixed(2)})` : '';
    }
  }

  private tailPoint(): Point {
    const w = this.witchWidth * this.witchScale;
    const h = w / ASSETS.witch.aspect;
    const dx = (ASSETS.witch.tail.x - ASSETS.witch.anchor.x) * w;
    const dy = (ASSETS.witch.tail.y - ASSETS.witch.anchor.y) * h;
    const cos = Math.cos(this.witchRotation);
    const sin = Math.sin(this.witchRotation);
    return { x: this.witchPos.x + dx * cos - dy * sin, y: this.witchPos.y + dx * sin + dy * cos };
  }

  private emitFlight(dt: number, progress: number): void {
    if (this.reducedMotion || !this.flameLit) return;
    const { emitScale } = QUALITY[this.quality];
    const multiplier = flightClock.multiplier();
    const intensity = clamp01(Math.log(multiplier) / Math.log(20));
    const tail = this.tailPoint();
    const heading = this.witchRotation;
    const backX = -Math.cos(heading);
    const backY = -Math.sin(heading);

    this.emitDebt += dt * (45 + intensity * 190) * emitScale;
    while (this.emitDebt >= 1) {
      this.emitDebt -= 1;
      const speed = rand(50, 150) * (1 + intensity);
      this.particles.spawn({
        x: tail.x + rand(-6, 6),
        y: tail.y + rand(-8, 8),
        vx: backX * speed + rand(-22, 22),
        vy: backY * speed + rand(-22, 30),
        life: rand(0.4, 0.95 + intensity * 0.6),
        size: rand(5, 15 + intensity * 12),
        gravity: 40,
        drag: 0.9,
        stretch: 0.05,
        kind: Math.random() < 0.18 + intensity * 0.25 ? 'amber' : 'gold',
      });
    }

    this.smokeDebt += dt * (10 + intensity * 16) * emitScale;
    while (this.smokeDebt >= 1) {
      this.smokeDebt -= 1;
      this.particles.spawn({
        x: tail.x + rand(-10, 10),
        y: tail.y + rand(-10, 10),
        vx: backX * rand(20, 60) + rand(-12, 12),
        vy: backY * rand(20, 60) + rand(-18, 6),
        life: rand(0.8, 1.7),
        size: rand(28, 58),
        growth: 42,
        drag: 0.8,
        kind: 'smoke',
        additive: false,
      });
    }

    // Past 3x, streaks rush past to sell the speed.
    if (multiplier > 3 && Math.random() < dt * (6 + intensity * 26) * emitScale) {
      this.particles.spawn({
        x: this.width + 10,
        y: rand(0, this.height),
        vx: -rand(700, 1300),
        vy: rand(120, 300) * (0.4 + progress),
        life: rand(0.5, 1.1),
        size: rand(3, 7),
        kind: 'white',
      });
    }
  }

  private emitAmbient(dt: number): void {
    if (this.reducedMotion) return;
    const { emitScale } = QUALITY[this.quality];
    // Slow embers keep the idle scene alive. They rise from the ground and from around the witch.
    if (Math.random() < dt * 9 * emitScale) {
      this.particles.spawn({
        x: rand(0, this.width),
        y: this.height + 4,
        vx: rand(-12, 12),
        vy: -rand(18, 52),
        life: rand(3, 7),
        size: rand(3, 8),
        kind: Math.random() < 0.7 ? 'violet' : 'gold',
      });
    }
    if (this.mode === 'idle' && this.flameLit && Math.random() < dt * 16 * emitScale) {
      const tail = this.tailPoint();
      this.particles.spawn({
        x: tail.x + rand(-12, 40),
        y: tail.y + rand(-8, 14),
        vx: rand(-20, 6),
        vy: rand(-14, 16),
        life: rand(0.6, 1.5),
        size: rand(4, 10),
        kind: Math.random() < 0.65 ? 'gold' : 'violet',
      });
      if (Math.random() < 0.3) {
        this.particles.spawn({
          x: tail.x + rand(-10, 20),
          y: tail.y + rand(-6, 12),
          vx: rand(-14, 4),
          vy: rand(-12, 6),
          life: rand(1, 2),
          size: rand(26, 50),
          growth: 18,
          kind: 'smoke',
          additive: false,
        });
      }
    }
  }

  private updateMultiplier(now: number): void {
    const { phase } = useGameStore.getState();
    if (phase !== 'RUNNING' && phase !== 'CRASHED' && phase !== 'SETTLED') return;
    const value = flightClock.multiplier(now);
    const text = formatMultiplier(floorMultiplier(value));
    if (text !== this.shownText) {
      this.shownText = text;
      this.els.multiplierValue.textContent = text;
    }
    if (phase !== 'RUNNING') return;

    const tier = value < 2 ? 'low' : value < 5 ? 'medium' : value < 10 ? 'high' : 'extreme';
    if (this.els.multiplierValue.dataset.tier !== tier) this.els.multiplierValue.dataset.tier = tier;

    while (this.nextMilestone < MILESTONES.length && value >= MILESTONES[this.nextMilestone]) {
      const reached = MILESTONES[this.nextMilestone];
      this.nextMilestone += 1;
      this.celebrateMilestone();
      fxBus.emit({ type: 'milestone', multiplier: reached });
    }
  }

  private celebrateMilestone(): void {
    if (this.reducedMotion) return;
    this.els.multiplierValue.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.09)' }, { transform: 'scale(1)' }],
      { duration: 340, easing: 'ease-out' },
    );
    this.shockwaves.push({ x: this.witchPos.x, y: this.witchPos.y, radius: 18, alpha: 0.45, color: '245,185,66' });
    this.burst(this.witchPos, 22, 'gold', 220);
  }

  private updateBackground(dt: number): void {
    if (this.reducedMotion) {
      this.els.background.style.transform = '';
      return;
    }
    const { phase } = useGameStore.getState();
    // Still until she reaches the end of her path, then the view travels right along the picture,
    // slowing as it nears the far edge. After a crash it holds, and it slides back while betting is open.
    if (phase === 'RUNNING') this.backgroundDrift = this.backgroundTarget;
    else if (phase !== 'CRASHED' && phase !== 'SETTLED') {
      this.backgroundTarget = 0;
      this.backgroundDrift -= this.backgroundDrift * Math.min(1, dt * BACKGROUND_RETURN_SPEED);
    }
    const dx = -this.backgroundDrift * this.backgroundSpare;
    this.els.background.style.transform = `translate3d(${dx.toFixed(1)}px,0,0)`;
  }

  private onFx(event: FxEvent): void {
    if (event.type === 'crash') {
      this.explode();
    } else if (event.type === 'cashOut') {
      this.celebrateCashOut();
    } else if (event.type === 'bettingOpened') {
      this.lastProgress = 0;
      this.trailFade = 0;
      this.shownText = '';
    }
  }

  private burst(at: Point, count: number, kind: 'gold' | 'violet' | 'amber', speed: number): void {
    const total = Math.ceil(count * QUALITY[this.quality].emitScale);
    for (let i = 0; i < total; i += 1) {
      const angle = rand(0, Math.PI * 2);
      const velocity = rand(speed * 0.25, speed);
      this.particles.spawn({
        x: at.x,
        y: at.y,
        vx: Math.cos(angle) * velocity,
        vy: Math.sin(angle) * velocity,
        life: rand(0.5, 1.2),
        size: rand(6, 18),
        gravity: 120,
        drag: 1.6,
        kind,
      });
    }
  }

  private explode(): void {
    const at = this.mode === 'flying' || this.mode === 'falling' ? this.witchPos : pointAt(0, this.bounds);
    if (this.reducedMotion) {
      this.flash = { color: '181,106,255', alpha: 0.12, decay: 0.9 };
      return;
    }
    this.flash = { color: '205,120,255', alpha: 0.6, decay: 2.1, at };

    // Everything scales with the scene, so the blast fills a phone just as it fills a monitor.
    const unit = Math.min(1.35, Math.max(0.5, this.width / 950));
    const { emitScale } = QUALITY[this.quality];
    const outwards = (speed: number) => {
      const angle = rand(0, Math.PI * 2);
      return { x: at.x, y: at.y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed };
    };

    this.shockwaves.push({ x: at.x, y: at.y, radius: 30 * unit, alpha: 0.85, color: '214,160,255', speed: 1150 * unit });

    // Smoke first: particles render in spawn order, so this sits as a hazy backdrop the
    // brighter layers below pop against instead of a dark cloud drawn over them on top.
    for (let i = 0, total = Math.ceil(18 * emitScale); i < total; i += 1) {
      this.particles.spawn({
        ...outwards(rand(30, 150) * unit),
        life: rand(1, 2.2),
        size: rand(90, 170) * unit,
        growth: 55 * unit,
        drag: 1.8,
        gravity: -14,
        kind: 'smoke',
        additive: false,
      });
    }

    // The fireball: soft overlapping puffs that billow out, slow down and burn away.
    for (let i = 0, total = Math.ceil(30 * emitScale); i < total; i += 1) {
      this.particles.spawn({
        ...outwards(rand(60, 560) * unit),
        life: rand(0.35, 0.95),
        size: rand(80, 170) * unit,
        growth: 110 * unit,
        drag: 3.2,
        kind: 'plasma',
      });
    }

    // Fast sparks, drawn as streaks, that arc downwards as they lose speed.
    for (let i = 0, total = Math.ceil(80 * emitScale); i < total; i += 1) {
      const roll = Math.random();
      this.particles.spawn({
        ...outwards(rand(300, 1150) * unit),
        life: rand(0.35, 0.95),
        size: rand(4, 8) * unit,
        gravity: 300 * unit,
        drag: 2.5,
        stretch: 0.06,
        kind: roll < 0.2 ? 'white' : roll < 0.85 ? 'violet' : 'gold',
      });
    }

    // Magic glitter that hangs in the air and twinkles after the blast has gone.
    for (let i = 0, total = Math.ceil(36 * emitScale); i < total; i += 1) {
      this.particles.spawn({
        ...outwards(rand(50, 380) * unit),
        life: rand(0.9, 2.1),
        size: rand(10, 24) * unit,
        gravity: 55 * unit,
        drag: 2.4,
        twinkle: rand(14, 26),
        kind: 'star',
      });
    }

    // The white-hot core goes last so it sits on top, and is never left out at low quality.
    this.particles.spawn({ x: at.x, y: at.y, vx: 0, vy: 0, life: 0.5, size: 150 * unit, growth: 520 * unit, kind: 'plasma' });
    this.particles.spawn({ x: at.x, y: at.y, vx: 0, vy: 0, life: 0.26, size: 120 * unit, growth: 1050 * unit, kind: 'flare' });

    this.els.root.animate(
      [
        { transform: 'translate(0,0)' },
        { transform: 'translate(-7px,5px)' },
        { transform: 'translate(6px,-4px)' },
        { transform: 'translate(-4px,2px)' },
        { transform: 'translate(0,0)' },
      ],
      { duration: 360, easing: 'ease-out' },
    );
  }

  private celebrateCashOut(): void {
    const at = this.witchPos;
    this.flash = { color: '245,185,66', alpha: this.reducedMotion ? 0.06 : 0.16, decay: 0.9 };
    if (this.reducedMotion) return;
    this.shockwaves.push({ x: at.x, y: at.y, radius: 20, alpha: 0.8, color: '245,185,66' });
    this.burst(at, 90, 'gold', 480);
    this.burst(at, 24, 'amber', 300);
  }

  private render(dt: number): void {
    const { ctx } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    // The bat goes first, so the trail, sparks and blasts all pass in front of it.
    this.bat?.draw(ctx);
    this.drawTrail(dt);
    this.particles.draw(ctx);
    this.drawShockwaves(dt);
    if (this.flash) {
      this.drawFlash(this.flash);
      this.flash.alpha -= dt * this.flash.decay;
      if (this.flash.alpha <= 0) this.flash = null;
    }
  }

  private drawFlash({ color, alpha, at }: Flash): void {
    const { ctx } = this;
    if (at) {
      const reach = Math.hypot(this.width, this.height) * 0.75;
      const light = ctx.createRadialGradient(at.x, at.y, 0, at.x, at.y, reach);
      light.addColorStop(0, `rgba(${color},${alpha})`);
      light.addColorStop(0.3, `rgba(${color},${alpha * 0.42})`);
      light.addColorStop(1, `rgba(${color},${alpha * 0.06})`);
      ctx.fillStyle = light;
    } else {
      ctx.fillStyle = `rgba(${color},${alpha})`;
    }
    ctx.fillRect(0, 0, this.width, this.height);
  }

  private drawTrail(dt: number): void {
    const { ctx } = this;
    const { phase } = useGameStore.getState();
    const crashedOrDone = phase === 'CRASHED' || phase === 'SETTLED';
    if (crashedOrDone) this.trailFade = Math.max(0.22, this.trailFade - dt * 0.4);
    const visible = phase === 'RUNNING' || crashedOrDone;
    if (!visible || this.lastProgress <= 0) return;

    const start = pointAt(0, this.bounds);
    const end = pointAt(this.lastProgress, this.bounds);
    const gradient = ctx.createLinearGradient(start.x, start.y, end.x, end.y);
    gradient.addColorStop(0, 'rgba(121,41,232,0)');
    gradient.addColorStop(0.35, 'rgba(181,106,255,.85)');
    gradient.addColorStop(1, 'rgba(245,185,66,1)');

    ctx.beginPath();
    for (let i = 0; i <= TRAIL_SAMPLES; i += 1) {
      const point = pointAt((this.lastProgress * i) / TRAIL_SAMPLES, this.bounds);
      if (i === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    }

    ctx.save();
    ctx.globalAlpha = this.trailFade;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Soft fill under the curve, closed against the start height.
    ctx.save();
    ctx.lineTo(end.x, start.y + this.height * 0.2);
    ctx.lineTo(start.x, start.y + this.height * 0.2);
    ctx.closePath();
    const fill = ctx.createLinearGradient(0, end.y, 0, start.y + this.height * 0.2);
    fill.addColorStop(0, 'rgba(121,41,232,.2)');
    fill.addColorStop(1, 'rgba(121,41,232,0)');
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    for (let i = 0; i <= TRAIL_SAMPLES; i += 1) {
      const point = pointAt((this.lastProgress * i) / TRAIL_SAMPLES, this.bounds);
      if (i === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    }
    ctx.strokeStyle = gradient;
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineWidth = Math.max(9, this.width * 0.009);
    ctx.globalAlpha = this.trailFade * 0.22;
    ctx.stroke();
    ctx.lineWidth = Math.max(3, this.width * 0.0028);
    ctx.globalAlpha = this.trailFade;
    ctx.stroke();
    ctx.restore();
  }

  private drawShockwaves(dt: number): void {
    const { ctx } = this;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    this.shockwaves = this.shockwaves.filter((wave) => {
      if (wave.speed !== undefined) {
        wave.radius += dt * wave.speed;
        wave.speed *= Math.max(0, 1 - dt * 3.2);
        wave.alpha -= dt * 1.5;
      } else {
        wave.radius += dt * Math.max(this.width, 700) * 0.55;
        wave.alpha -= dt * 1.15;
      }
      if (wave.alpha <= 0) return false;
      ctx.beginPath();
      ctx.arc(wave.x, wave.y, wave.radius, 0, Math.PI * 2);
      if (wave.speed !== undefined) {
        // Wide faint strokes under a thin bright one make a soft glowing edge rather than a hard circle.
        for (const [width, strength] of [[34, 0.12], [14, 0.28], [3, 0.8]]) {
          ctx.lineWidth = width * wave.alpha + 1;
          ctx.strokeStyle = `rgba(${wave.color},${wave.alpha * strength})`;
          ctx.stroke();
        }
      } else {
        ctx.strokeStyle = `rgba(${wave.color},${wave.alpha})`;
        ctx.lineWidth = 3 + wave.alpha * 10;
        ctx.stroke();
      }
      return true;
    });
    ctx.restore();
  }
}
