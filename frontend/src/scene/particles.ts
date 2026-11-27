export type SpriteKind = 'gold' | 'amber' | 'violet' | 'smoke' | 'white' | 'plasma' | 'flare' | 'star';

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  growth: number;
  gravity: number;
  drag: number;
  kind: SpriteKind;
  additive: boolean;
  /** Above zero, the particle is drawn as a streak this many seconds of travel long. */
  stretch: number;
  /** Above zero, its brightness flickers at this speed. */
  twinkle: number;
}

const SPRITE_SIZE = 64;

function makeSprite(stops: [number, string][]): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = SPRITE_SIZE;
  canvas.height = SPRITE_SIZE;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(SPRITE_SIZE / 2, SPRITE_SIZE / 2, 0, SPRITE_SIZE / 2, SPRITE_SIZE / 2, SPRITE_SIZE / 2);
  for (const [offset, color] of stops) gradient.addColorStop(offset, color);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, SPRITE_SIZE, SPRITE_SIZE);
  return canvas;
}

/** A four-pointed sparkle with a soft glow behind it. */
function makeStar(): HTMLCanvasElement {
  const canvas = makeSprite([[0, 'rgba(236,215,255,.75)'], [0.3, 'rgba(181,106,255,.22)'], [1, 'rgba(121,41,232,0)']]);
  const ctx = canvas.getContext('2d')!;
  const middle = SPRITE_SIZE / 2;
  const waist = SPRITE_SIZE * 0.045;
  ctx.fillStyle = 'rgba(255,250,255,1)';
  ctx.beginPath();
  ctx.moveTo(middle, 0);
  ctx.quadraticCurveTo(middle + waist, middle - waist, SPRITE_SIZE, middle);
  ctx.quadraticCurveTo(middle + waist, middle + waist, middle, SPRITE_SIZE);
  ctx.quadraticCurveTo(middle - waist, middle + waist, 0, middle);
  ctx.quadraticCurveTo(middle - waist, middle - waist, middle, 0);
  ctx.fill();
  return canvas;
}

/** Pre-rendered glows: drawImage is far cheaper per particle than shadowBlur or new gradients. */
function makeSprites(): Record<SpriteKind, HTMLCanvasElement> {
  return {
    gold: makeSprite([[0, 'rgba(255,245,205,1)'], [0.25, 'rgba(245,185,66,.9)'], [1, 'rgba(245,185,66,0)']]),
    amber: makeSprite([[0, 'rgba(255,220,160,1)'], [0.3, 'rgba(255,138,36,.85)'], [1, 'rgba(255,138,36,0)']]),
    violet: makeSprite([[0, 'rgba(236,215,255,1)'], [0.3, 'rgba(181,106,255,.9)'], [1, 'rgba(121,41,232,0)']]),
    smoke: makeSprite([[0, 'rgba(121,70,210,.5)'], [0.5, 'rgba(70,32,140,.28)'], [1, 'rgba(25,13,50,0)']]),
    white: makeSprite([[0, 'rgba(255,255,255,1)'], [0.35, 'rgba(246,240,255,.6)'], [1, 'rgba(246,240,255,0)']]),
    plasma: makeSprite([[0, 'rgba(255,190,245,.5)'], [0.35, 'rgba(190,70,255,.34)'], [0.7, 'rgba(110,30,230,.12)'], [1, 'rgba(70,20,170,0)']]),
    flare: makeSprite([[0, 'rgba(255,255,255,1)'], [0.16, 'rgba(255,225,255,.95)'], [0.42, 'rgba(205,110,255,.5)'], [1, 'rgba(121,41,232,0)']]),
    star: makeStar(),
  };
}

/** Fixed-capacity pool. Particles are recycled, so long sessions create no garbage. */
export class ParticleSystem {
  private readonly particles: Particle[] = [];
  private readonly sprites = makeSprites();
  private count = 0;
  private capacity: number;

  constructor(capacity: number) {
    this.capacity = capacity;
  }

  setCapacity(capacity: number): void {
    this.capacity = capacity;
    this.count = Math.min(this.count, capacity);
  }

  spawn(init: Omit<Particle, 'life' | 'maxLife' | 'growth' | 'gravity' | 'drag' | 'additive' | 'stretch' | 'twinkle'> & Partial<Particle> & { life: number }): void {
    if (this.count >= this.capacity) return;
    const slot = this.particles[this.count] ?? ({} as Particle);
    this.particles[this.count] = slot;
    this.count += 1;
    slot.x = init.x;
    slot.y = init.y;
    slot.vx = init.vx;
    slot.vy = init.vy;
    slot.life = init.life;
    slot.maxLife = init.life;
    slot.size = init.size;
    slot.growth = init.growth ?? 0;
    slot.gravity = init.gravity ?? 0;
    slot.drag = init.drag ?? 0;
    slot.kind = init.kind;
    slot.additive = init.additive ?? true;
    slot.stretch = init.stretch ?? 0;
    slot.twinkle = init.twinkle ?? 0;
  }

  clear(): void {
    this.count = 0;
  }

  update(dt: number): void {
    let i = 0;
    while (i < this.count) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        // Swap-remove: order does not matter, and it keeps removal O(1).
        this.count -= 1;
        this.particles[i] = this.particles[this.count];
        this.particles[this.count] = p;
        continue;
      }
      const damping = Math.max(0, 1 - p.drag * dt);
      p.vx *= damping;
      p.vy = p.vy * damping + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.size += p.growth * dt;
      i += 1;
    }
  }

  draw(ctx: CanvasRenderingContext2D): void {
    let composite: GlobalCompositeOperation | null = null;
    for (let i = 0; i < this.count; i += 1) {
      const p = this.particles[i];
      const nextComposite: GlobalCompositeOperation = p.additive ? 'lighter' : 'source-over';
      if (nextComposite !== composite) {
        ctx.globalCompositeOperation = nextComposite;
        composite = nextComposite;
      }
      const t = p.life / p.maxLife;
      const flicker = p.twinkle > 0 ? 0.55 + 0.45 * Math.sin(p.life * p.twinkle) : 1;
      ctx.globalAlpha = Math.min(1, t * 1.6) * flicker;
      const size = Math.max(0.5, p.size);
      if (p.stretch > 0) {
        const length = Math.max(size, Math.hypot(p.vx, p.vy) * p.stretch);
        const angle = Math.atan2(p.vy, p.vx);
        ctx.translate(p.x, p.y);
        ctx.rotate(angle);
        ctx.drawImage(this.sprites[p.kind], -length / 2, -size / 2, length, size);
        ctx.rotate(-angle);
        ctx.translate(-p.x, -p.y);
      } else {
        ctx.drawImage(this.sprites[p.kind], p.x - size / 2, p.y - size / 2, size, size);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
}
