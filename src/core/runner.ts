import type { FrameSample, GLStats, PhysicsStepMetrics } from './types';

export const MAX_SUBSTEPS = 5;
export const MAX_FRAME_DT = 0.05;

export class FixedRunner {
  hz: 120 | 240 = 120;
  private accumulator = 0;
  private time = 0;
  private previous: number | null = null;
  private frame = 0;
  private focused = true;
  private running = false;

  constructor(
    private readonly update: (time: number, dt: number) => PhysicsStepMetrics | undefined,
    private readonly render: (alpha: number) => number,
    private readonly gl: () => GLStats,
    private readonly sample: (sample: FrameSample) => void,
  ) {}

  private resetClock = () => { this.previous = null; this.accumulator = 0; };
  private blur = () => { this.focused = false; this.resetClock(); };
  private focus = () => { this.focused = true; this.resetClock(); };
  private visibility = () => { this.resetClock(); };
  private tick = (now: number) => {
    if (!this.running) return;
    this.frame = requestAnimationFrame(this.tick);
    if (document.hidden || !this.focused) { this.resetClock(); return; }
    const previous = this.previous;
    this.previous = now;
    const frameMs = previous === null ? 0 : Math.max(0, now - previous);
    this.accumulator += Math.min(frameMs / 1000, MAX_FRAME_DT);
    const dt = 1 / this.hz;
    let substeps = 0;
    const physicsSteps: PhysicsStepMetrics[] = [];
    while (this.accumulator >= dt && substeps < MAX_SUBSTEPS) {
      this.time += dt;
      const measurement = this.update(this.time, dt);
      if (measurement) physicsSteps.push(measurement);
      this.accumulator -= dt;
      substeps++;
    }
    const hitLimit = substeps === MAX_SUBSTEPS;
    // Drop whole overdue steps while retaining the fractional interpolation remainder.
    if (hitLimit && this.accumulator >= dt) this.accumulator %= dt;
    const renderMs = this.render(this.accumulator/dt);
    if (frameMs > 0) this.sample({ frameMs, renderMs, substeps, hitLimit, gl: this.gl(), physicsSteps });
  };
  setHz(hz: 120 | 240) { this.hz = hz; this.resetClock(); }
  start() {
    if (this.running) return;
    this.running = true;
    window.addEventListener('blur', this.blur);
    window.addEventListener('focus', this.focus);
    document.addEventListener('visibilitychange', this.visibility);
    this.frame = requestAnimationFrame(this.tick);
  }
  dispose() {
    this.running = false;
    cancelAnimationFrame(this.frame);
    window.removeEventListener('blur', this.blur);
    window.removeEventListener('focus', this.focus);
    document.removeEventListener('visibilitychange', this.visibility);
  }
}
