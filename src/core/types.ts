export const PHYSICS_NA = 'N/A (Task 1+)' as const;

export interface PhysicsAdapter {
  step(dt: number): void;
  dispose(): void;
}

export interface WorkerProbe {
  ok: boolean;
  rounds: number;
  ownershipTransferred: boolean;
  averageMs: number | null;
  maxMs: number | null;
  error?: string;
}

export interface EnvironmentProbe {
  crossOriginIsolated: boolean;
  sharedArrayBuffer: string;
  wasm: {
    url: string;
    status: number | null;
    contentType: string | null;
    mimeCorrect: boolean;
    bytes: number | null;
    path: 'streaming' | 'arrayBuffer-fallback' | 'failed';
    addResult: number | null;
    ok: boolean;
    streamingError?: string;
    error?: string;
  };
  simd: boolean;
  worker: WorkerProbe;
}

export interface GLStats {
  geometries: number;
  textures: number;
  calls: number;
}

export interface FrameSample {
  frameMs: number;
  renderMs: number;
  substeps: number;
  hitLimit: boolean;
  gl: GLStats;
}

export interface LogEntry {
  at: string;
  level: 'info' | 'error';
  message: string;
}

export interface SessionSnapshot {
  sessionId: string;
  startedAt: string;
  elapsedSec: number;
  lastFps: number;
  glGeometries: number;
  glTextures: number;
  completed: boolean;
  logs?: LogEntry[];
}
