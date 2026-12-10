// The game world whose state is sent over the wire: a player and a number of bouncing bullets.
// It is deterministic (a seed, no clock), so every transport carries exactly the same states.

export const TICK_HZ = 30;
export const TICK_MS = 1000 / TICK_HZ;
export const WIDTH = 800;
export const HEIGHT = 600;

export interface Input {
  seq: number;
  dx: number;
  dy: number;
  /** The sender's clock in milliseconds. */
  sentAt: number;
}

export interface Bullet {
  id: number;
  x: number;
  y: number;
}

export interface State {
  tick: number;
  /** The newest input applied, and when its sender sent it. */
  ack: number;
  ackSentAt: number;
  px: number;
  py: number;
  bullets: Bullet[];
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Positions travel with one decimal: a tenth of a pixel is more than a screen can show.
const tenth = (value: number) => Math.round(value * 10) / 10;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export class World {
  tick = 0;
  ack = 0;
  ackSentAt = 0;
  px = WIDTH / 2;
  py = HEIGHT - 60;
  readonly count: number;
  private x: Float64Array;
  private y: Float64Array;
  private vx: Float64Array;
  private vy: Float64Array;

  constructor(count: number, seed = 1) {
    const random = mulberry32(seed);
    this.count = count;
    this.x = new Float64Array(count);
    this.y = new Float64Array(count);
    this.vx = new Float64Array(count);
    this.vy = new Float64Array(count);
    for (let i = 0; i < count; i += 1) {
      const angle = random() * Math.PI * 2;
      const speed = 2 + random() * 5; // pixels per tick
      this.x[i] = random() * WIDTH;
      this.y[i] = random() * HEIGHT * 0.6;
      this.vx[i] = Math.cos(angle) * speed;
      this.vy[i] = Math.sin(angle) * speed;
    }
  }

  input(input: Input): void {
    this.px = clamp(this.px + Math.sign(input.dx) * 6, 0, WIDTH);
    this.py = clamp(this.py + Math.sign(input.dy) * 6, 0, HEIGHT);
    if (input.seq > this.ack) {
      this.ack = input.seq;
      this.ackSentAt = input.sentAt;
    }
  }

  /** Moves every bullet one tick and returns what a client needs to draw the world. */
  step(): State {
    this.tick += 1;
    const bullets: Bullet[] = new Array(this.count);
    for (let i = 0; i < this.count; i += 1) {
      let x = this.x[i] + this.vx[i];
      let y = this.y[i] + this.vy[i];
      if (x < 0 || x > WIDTH) { this.vx[i] = -this.vx[i]; x = clamp(x, 0, WIDTH); }
      if (y < 0 || y > HEIGHT) { this.vy[i] = -this.vy[i]; y = clamp(y, 0, HEIGHT); }
      this.x[i] = x;
      this.y[i] = y;
      bullets[i] = { id: i + 1, x: tenth(x), y: tenth(y) };
    }
    return { tick: this.tick, ack: this.ack, ackSentAt: this.ackSentAt, px: tenth(this.px), py: tenth(this.py), bullets };
  }
}

/** Calls `fn` every `ms` milliseconds without drifting: a late call is followed by an earlier one. Returns a stop function. */
export function every(ms: number, fn: () => void): () => void {
  let next = performance.now() + ms;
  let timer: ReturnType<typeof setTimeout>;
  const run = () => {
    fn();
    next += ms;
    if (next < performance.now() - 5 * ms) next = performance.now(); // far behind (the process slept): do not burst
    timer = setTimeout(run, Math.max(0, next - performance.now()));
  };
  timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}
