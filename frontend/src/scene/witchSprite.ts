import { ASSETS } from '../config/assets';

/** How much of the previous picture stays in each new one. Calms the flame without ghosting her. */
const FRAME_BLEND = 0.55;
const HAVE_CURRENT_DATA = 2;
const PROBE_SIZE = 16;
/** Past this far behind schedule, the jump is skipped rather than played late. */
const JUMP_LATE_S = 1;
const JUMP_SEEK_TOLERANCE_S = 0.25;

export type WitchStage = 'ready' | 'airborne' | 'falling' | 'gone';

const { jump: JUMP } = ASSETS.witch;

/**
 * Copies the witch videos onto a canvas at her on-screen size. Showing the large video directly makes
 * its fine detail shimmer as she moves, because the browser shrinks it again on every frame.
 * She crouches on the jump's first frame, plays the jump once when told to, then stays on the loop
 * until a crash switches her to the fall.
 * Until a video delivers a picture she is drawn from the still, so she is never missing.
 */
export class WitchSprite {
  private readonly canvas: HTMLCanvasElement;
  private readonly loop: HTMLVideoElement;
  private readonly jump: HTMLVideoElement;
  private readonly fall: HTMLVideoElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly previous = document.createElement('canvas');
  private readonly previousCtx: CanvasRenderingContext2D;
  private readonly still = new Image();
  private active: HTMLVideoElement;
  private artHeight = 1;
  private artTop = 0;
  private lastFrame = -1;
  private hasPrevious = false;
  private hasPicture = false;
  private videoHasPicture = false;

  constructor(canvas: HTMLCanvasElement, loop: HTMLVideoElement, jump: HTMLVideoElement, fall: HTMLVideoElement) {
    this.canvas = canvas;
    this.loop = loop;
    this.jump = jump;
    this.fall = fall;
    this.active = loop;
    this.ctx = canvas.getContext('2d')!;
    this.previousCtx = this.previous.getContext('2d')!;
    this.still.src = ASSETS.witch.still;
  }

  /** True while the jump video is showing, including the crouch before take-off. */
  get jumping(): boolean {
    return this.active === this.jump;
  }

  /** False if the fall video is not available, so the scene can fall back to tumbling the current picture. */
  get fallShowing(): boolean {
    return this.active === this.fall;
  }

  /** The broom only catches fire part-way through the jump. */
  get flameLit(): boolean {
    return !this.jumping || this.jump.currentTime >= JUMP.flameS;
  }

  /** Takes the size of the artwork. The canvas is taller by the jump's padding. */
  resize(width: number, height: number): void {
    this.artHeight = Math.max(1, Math.round(height));
    this.artTop = Math.round(height * JUMP.padding.top);
    for (const target of [this.canvas, this.previous]) {
      target.width = Math.max(1, Math.round(width));
      target.height = Math.max(1, Math.round(height * (1 + JUMP.padding.top + JUMP.padding.bottom)));
    }
    this.lastFrame = -1;
    this.hasPrevious = false;
    this.hasPicture = false;
  }

  /** jumpMs is how long ago the jump was due to start. */
  update(stage: WitchStage, jumpMs: number, animated: boolean): void {
    this.direct(stage, jumpMs, animated);

    if (!this.videoIsDrawable()) {
      if (!this.hasPicture) this.drawStill();
      return;
    }
    if (this.active.seeking) return;
    const frame = Math.floor(this.active.currentTime * ASSETS.witch.fps);
    if (frame === this.lastFrame) return;
    this.lastFrame = frame;
    this.drawFrame();
  }

  private direct(stage: WitchStage, jumpMs: number, animated: boolean): void {
    const { loop, jump, fall } = this;
    if (stage === 'falling' && !fall.error && (this.fallShowing || fall.readyState >= HAVE_CURRENT_DATA)) {
      this.use(fall);
      loop.pause();
      jump.pause();
      if (animated) this.play(fall);
      else fall.pause();
      return;
    }
    if (stage !== 'falling') {
      // Rewound as soon as she is out of sight, so the next crash starts on the first frame.
      fall.pause();
      if (fall.currentTime !== 0 && !fall.seeking) fall.currentTime = 0;
    }
    if (!animated) {
      this.use(loop);
      loop.pause();
      jump.pause();
    } else if (stage === 'ready') {
      if (jump.error || jump.readyState < HAVE_CURRENT_DATA) {
        this.use(loop);
        this.play(loop);
        return;
      }
      this.use(jump);
      for (const video of [jump, loop]) {
        video.pause();
        if (video.currentTime !== 0 && !video.seeking) video.currentTime = 0;
      }
    } else if (stage === 'airborne') {
      const jumpS = jumpMs / 1000;
      if (this.jumping && jump.currentTime < JUMP.endS && jumpS < JUMP.endS + JUMP_LATE_S) {
        if (!jump.paused) return;
        if (Math.abs(jump.currentTime - jumpS) > JUMP_SEEK_TOLERANCE_S) jump.currentTime = jumpS;
        this.play(jump);
        return;
      }
      this.use(loop);
      jump.pause();
      this.play(loop);
    } else {
      if (stage === 'gone') loop.pause();
      // A crash right at the end of the jump must not run on into the video's hard cut.
      if (this.jumping && jump.currentTime >= JUMP.endS) jump.pause();
    }
  }

  private use(video: HTMLVideoElement): void {
    if (video === this.active) return;
    if (this.active === this.fall) this.hasPrevious = false;
    this.active = video;
    this.lastFrame = -1;
    this.videoHasPicture = false;
  }

  private play(video: HTMLVideoElement): void {
    // A blocked autoplay just leaves her on the current frame, which still works.
    if (video.paused) void video.play().catch(() => undefined);
  }

  private drawFrame(): void {
    const { ctx, canvas, previous, previousCtx, artHeight, artTop } = this;
    const { width } = canvas;
    // Only the loop's flame needs calming, and blending into the fall would ghost her flying pose.
    const blend = this.hasPrevious && this.active === this.loop;
    ctx.clearRect(0, 0, width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    // Adding weighted layers gives a true average, including the transparent areas.
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = blend ? 1 - FRAME_BLEND : 1;
    if (this.jumping) {
      // The jump is squashed compared with the loop. Stretching it stops her popping taller at the
      // handover, and keeps her the same size throughout.
      const { stretch } = JUMP;
      ctx.drawImage(
        this.jump,
        stretch.offsetX * width,
        artTop + stretch.offsetY * artHeight,
        stretch.scaleX * width,
        stretch.scaleY * artHeight,
      );
    } else {
      ctx.drawImage(this.active, 0, artTop, width, artHeight);
    }
    if (blend) {
      ctx.globalAlpha = FRAME_BLEND;
      ctx.drawImage(previous, 0, 0);
    }

    previousCtx.globalCompositeOperation = 'copy';
    previousCtx.drawImage(canvas, 0, 0);
    this.hasPrevious = true;
    this.hasPicture = true;
  }

  private videoIsDrawable(): boolean {
    if (this.active.readyState < HAVE_CURRENT_DATA) return false;
    if (this.videoHasPicture) return true;
    // Checked on a separate tiny canvas, because reading pixels back would slow the visible one.
    try {
      const probe = document.createElement('canvas');
      probe.width = probe.height = PROBE_SIZE;
      const ctx = probe.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(this.active, 0, 0, PROBE_SIZE, PROBE_SIZE);
      this.videoHasPicture = ctx.getImageData(0, 0, PROBE_SIZE, PROBE_SIZE).data.some((value, i) => i % 4 === 3 && value > 0);
    } catch {
      // A cross-origin video can be drawn but not read, so there is nothing to check.
      this.videoHasPicture = true;
    }
    return this.videoHasPicture;
  }

  private drawStill(): void {
    if (!this.still.complete || !this.still.naturalWidth) return;
    this.hasPicture = true;
    const { ctx, canvas } = this;
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(this.still, 0, this.artTop, canvas.width, this.artHeight);
  }
}
