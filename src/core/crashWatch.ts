import type { LogEntry, SessionSnapshot } from './types';

const KEY = 'ufo-task0-session';
const PREVIOUS_KEY = 'ufo-task0-previous';

export class CrashWatch {
  private snapshot: SessionSnapshot | null = null;
  private timer: number | undefined;
  private simulatingCrash = false;
  previous: SessionSnapshot | null = null;

  constructor(private readonly log: (message: string, error?: boolean) => void) {
    try {
      const raw = localStorage.getItem(KEY);
      const saved = raw ? JSON.parse(raw) as SessionSnapshot : null;
      if (saved && saved.completed === false && typeof saved.sessionId === 'string') {
        this.previous = saved;
        localStorage.setItem(PREVIOUS_KEY, JSON.stringify(saved));
      } else {
        const prior = localStorage.getItem(PREVIOUS_KEY);
        this.previous = prior ? JSON.parse(prior) as SessionSnapshot : null;
      }
    } catch (error) { this.log('Session storage read: ' + String(error), true); }
    window.addEventListener('pagehide', this.onPageLeave);
    window.addEventListener('beforeunload', this.onPageLeave);
    window.addEventListener('pageshow', this.onPageShow);
  }

  private updateElapsed() {
    if (!this.snapshot) return;
    this.snapshot.elapsedSec = Math.max(0, Math.floor((Date.now() - Date.parse(this.snapshot.startedAt)) / 1000));
  }

  private onPageLeave = () => {
    if (!this.snapshot || this.timer === undefined || this.simulatingCrash) return;
    this.snapshot.completed = true;
    this.save();
  };

  private onPageShow = (event: PageTransitionEvent) => {
    if (!event.persisted || !this.snapshot || this.timer === undefined || this.simulatingCrash) return;
    this.snapshot.completed = false;
    this.save();
  };

  private save() {
    if (!this.snapshot) return;
    this.updateElapsed();
    try { localStorage.setItem(KEY, JSON.stringify(this.snapshot)); }
    catch (error) { this.log('Session storage write: ' + String(error), true); }
  }
  start() {
    if (this.timer !== undefined) return;
    this.snapshot = {
      sessionId: globalThis.crypto?.randomUUID?.() ?? String(Date.now()),
      startedAt: new Date().toISOString(), elapsedSec: 0, lastFps: 0,
      glGeometries: 0, glTextures: 0, completed: false,
    };
    this.save();
    this.timer = window.setInterval(() => this.save(), 2000);
  }
  update(fps: number | null, geometries: number, textures: number, logs: LogEntry[]) {
    if (!this.snapshot || this.snapshot.completed) return;
    this.updateElapsed();
    this.snapshot.lastFps = fps ?? 0;
    this.snapshot.glGeometries = geometries;
    this.snapshot.glTextures = textures;
    this.snapshot.logs = logs.slice(-30);
  }
  elapsed() { return this.snapshot?.elapsedSec ?? 0; }
  stop() {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    if (this.snapshot) { this.snapshot.completed = true; this.save(); }
  }
  clearPrevious() {
    this.previous = null;
    try { localStorage.removeItem(PREVIOUS_KEY); }
    catch (error) { this.log('Session storage clear: ' + String(error), true); }
  }
  simulateReload() {
    if (!this.snapshot || this.snapshot.completed) this.start();
    this.simulatingCrash = true;
    this.save();
    location.reload();
  }
}
