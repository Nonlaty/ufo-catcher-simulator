import { PHYSICS_NA, type FrameSample } from './types';

function summarize(samples: readonly FrameSample[]) {
  const frames = samples.map(s => s.frameMs).sort((a, b) => a - b);
  const total = frames.reduce((sum, n) => sum + n, 0);
  const percentile = (p: number) => frames.length ? frames[Math.max(0, Math.ceil(p * frames.length) - 1)] : null;
  const slowCount = Math.max(1, Math.ceil(frames.length * 0.01));
  const slowMean = frames.slice(-slowCount).reduce((sum, n) => sum + n, 0) / slowCount;
  const long20 = frames.filter(n => n > 20).length;
  const long33 = frames.filter(n => n > 33.3).length;
  const last = samples[samples.length - 1];
  const steps = samples.flatMap(s => s.physicsSteps ?? []);
  const stepTimes = steps.map(s => s.stepMs).sort((a,b) => a-b);
  const framePhysics = samples.filter(s => s.physicsSteps?.length).map(s => s.physicsSteps!.reduce((a,b) => a+b.stepMs,0)).sort((a,b)=>a-b);
  const mean = (a: number[]) => a.length ? a.reduce((s,n)=>s+n,0)/a.length : null;
  return {
    frames: frames.length,
    averageFps: total ? frames.length * 1000 / total : null,
    instantaneousFps: last?.frameMs ? 1000 / last.frameMs : null,
    onePercentLowFps: slowMean ? 1000 / slowMean : null,
    frameMs: { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), max: frames.at(-1) ?? null },
    longFrames: {
      over20: long20, over20Percent: frames.length ? 100 * long20 / frames.length : null,
      over33_3: long33, over33_3Percent: frames.length ? 100 * long33 / frames.length : null,
    },
    maxSubstepsReached: samples.filter(s => s.hitLimit).length,
    renderMs: samples.length ? samples.reduce((sum, s) => sum + s.renderMs, 0) / samples.length : null,
    lastGl: last?.gl ?? null,
    physics: steps.length ? {
      stepMs: { avg: mean(stepTimes), p95: stepTimes[Math.ceil(stepTimes.length*.95)-1], max: stepTimes.at(-1) },
      frameMs: { avg: mean(framePhysics), p95: framePhysics[Math.ceil(framePhysics.length*.95)-1] },
      penetrations: steps.filter(s=>s.penetration).length,
      jointDeviation: steps.reduce((max,s)=>Math.max(max,s.jointDev),0)*1000,
      flyaways: steps.filter(s=>s.flyaway).length,
      lastFriction: steps.at(-1)?.friction ?? null,
    } : { stepMs: PHYSICS_NA, frameMs: PHYSICS_NA, penetrations: PHYSICS_NA, jointDeviation: PHYSICS_NA, flyaways: PHYSICS_NA, lastFriction: null },
  };
}

export class Metrics {
  private all: FrameSample[] = [];
  private recent: FrameSample[] = [];
  private minute: FrameSample[] = [];
  private minutes: { minute: number; stats: ReturnType<typeof summarize> }[] = [];
  private measuredMs = 0;
  private minuteIndex = 0;

  reset() {
    this.all = []; this.recent = []; this.minute = []; this.minutes = [];
    this.measuredMs = 0; this.minuteIndex = 0;
  }
  add(sample: FrameSample) {
    this.all.push(sample);
    this.recent.push(sample);
    if (this.recent.length > 600) this.recent.shift();
    this.minute.push(sample);
    this.measuredMs += sample.frameMs;
    if (this.measuredMs >= (this.minuteIndex + 1) * 60000) {
      this.minutes.push({ minute: ++this.minuteIndex, stats: summarize(this.minute) });
      this.minute = [];
    }
  }
  recentStats() { return summarize(this.recent); }
  report() {
    return {
      session: summarize(this.all),
      recentWindow: this.recentStats(),
      minuteSummaries: [
        ...this.minutes,
        ...(this.minute.length ? [{ minute: this.minuteIndex + 1, stats: summarize(this.minute) }] : []),
      ],
    };
  }
}
