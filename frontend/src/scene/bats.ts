/**
 * A bat that crosses the sky now and then, purely for atmosphere. Only one is ever in the air. The artwork
 * is a transparent video of a bat flapping in place, facing left, so this supplies the travel.
 */

interface Bat {
  /** Seconds since it set off. */
  age: number;
  duration: number;
  fromX: number;
  toX: number;
  y: number;
  /** Width and height of the video frame as drawn; the bat's wingspan is about three quarters of it. */
  size: number;
  bobHeight: number;
  bobSpeed: number;
  bobPhase: number;
  /** The artwork faces left, so a mirrored bat flies left to right. */
  mirrored: boolean;
}

/** Seconds from one bat leaving to the next setting off, before the quality setting's frequency is applied. */
const GAP_S = { min: 5, max: 12 };

const rand = (min: number, max: number) => min + Math.random() * (max - min);

export class BatFlight {
  private bat: Bat | null = null;
  private nextFlightIn = rand(2, 5);

  constructor(private readonly video: HTMLVideoElement) {}

  /** `frequency` scales how often it flies (1 = normal); 0 stops flights and clears the sky. */
  update(dt: number, width: number, height: number, frequency: number): void {
    if (frequency <= 0) {
      this.bat = null;
    } else if (this.bat) {
      this.bat.age += dt;
      if (this.bat.age >= this.bat.duration) {
        this.bat = null;
        this.nextFlightIn = rand(GAP_S.min, GAP_S.max) / frequency;
      }
    } else {
      this.nextFlightIn -= dt;
      if (this.nextFlightIn <= 0) this.bat = this.launch(width, height);
    }
    // Only decode the video while the bat is in the air.
    if (this.bat && this.video.paused) void this.video.play().catch(() => undefined);
    else if (!this.bat && !this.video.paused) this.video.pause();
  }

  draw(ctx: CanvasRenderingContext2D): void {
    const bat = this.bat;
    if (!bat || this.video.readyState < 2) return;
    const t = bat.age / bat.duration;
    const x = bat.fromX + (bat.toX - bat.fromX) * t;
    const swing = bat.age * bat.bobSpeed + bat.bobPhase;
    const y = bat.y + Math.sin(swing) * bat.bobHeight;
    // Leans into each rise and dip.
    const tilt = -Math.cos(swing) * 0.12;
    ctx.save();
    ctx.translate(x, y);
    if (bat.mirrored) ctx.scale(-1, 1);
    ctx.rotate(tilt);
    ctx.drawImage(this.video, -bat.size / 2, -bat.size / 2, bat.size, bat.size);
    ctx.restore();
  }

  /** Across the sky at a random height, mostly right to left, the way the artwork faces. */
  private launch(width: number, height: number): Bat {
    const mirrored = Math.random() < 0.3;
    const size = height * rand(0.15, 0.24);
    const enter = width + size / 2;
    const leave = -size / 2;
    // Speed follows the scene's height, so it crosses a phone and a monitor at the same pace.
    const speed = height * rand(0.22, 0.34);
    return {
      age: 0,
      duration: (enter - leave) / speed,
      fromX: mirrored ? leave : enter,
      toX: mirrored ? enter : leave,
      y: height * rand(0.1, 0.42),
      size,
      bobHeight: height * rand(0.01, 0.03),
      bobSpeed: rand(1.4, 2.6),
      bobPhase: rand(0, Math.PI * 2),
      mirrored,
    };
  }
}
