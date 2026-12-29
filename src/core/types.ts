import type { Pose, VisualPart, Vec3 } from '../config/commonParams';
import type { Strength } from '../config/engineTuning';

export const PHYSICS_NA = 'N/A (Task 1+)' as const;
export type EngineId = 'rapier' | 'jolt';
export type TestSuiteId = 't1' | 't2';

export interface PlushStepMetrics {
  stepMs: number; com: Vec3; centers: Vec3[]; velocity: Vec3; headY: number; stopped: boolean;
  compressionMm: number; jointDevMm: number; speed: number; maxPartSpeed: number; finite: boolean;
  enclosed: boolean; sideContact: boolean; clawContact: boolean; recoveryRatio: number;
  initialContactDepthMm: number; contactDepthMm: number;
  forceY: number; filteredForceY: number; nonContactResidualN: number;
  hingeAngles: number[];
}
export interface PlushResult {
  caseId: import('../config/plushParams').PlushCase; pattern: number; passed: boolean;
  checks: Record<string, boolean>; finalCom: Vec3; values: Record<string, number|null>;
}
export interface PlushAdapter {
  reset(pattern: number, count: import('../config/plushParams').PlushCount, offsetX: number): void;
  command(command: import('../config/plushScenarios').PlushCommand): void;
  captureRest():void;
  step(dt: number): void; measure(): PlushStepMetrics; poses(): Record<string, import('../config/commonParams').Pose>;
  parts(): import('../config/commonParams').VisualPart[]; auditInfo(): Record<string, unknown>; dispose(): void;
}

export interface PhysicsAdapter {
  step(dt: number): void;
  dispose(): void;
  reset(pattern: number, caseId: CaseId): void;
  command(command: CraneCommand, dt: number): void;
  poses(): Record<string, Pose>;
  parts(): VisualPart[];
  measure(): PhysicsStepMetrics;
  parameters(): Record<string, number | string>;
  auditInfo?(): Record<string, unknown>;
}
export type CaseId = 'A' | 'B' | 'C' | 'D' | 'E';
export interface CraneCommand {
  x: number; z: number; y: 'hold' | 'down' | 'up';
  left: number; right: number; strength: Strength;
  targetY?: number;
}
export interface PhysicsStepMetrics {
  stepMs: number; penetration: boolean; maxDepth: number; jointDev: number;
  flyaway: boolean; forceY: number; friction: number | null; contacts: number;
  forceMagnitude: number; maxForce: number; contactForce: Vec3; normalImpulse: number;
  filteredForceY: number;
  tipCrossing: boolean;
  frictionPairs: Record<string, number>;
  box: Pose; velocity: Vec3; angularSpeed: number; headY: number;
  commandedY: number; stopped: boolean;
  contactAudit: ContactDistanceSample[];
}

export interface ContactDistanceSample {
  pair: string; step: number; timeSec: number;
  contactDist: number | null; solverContactDist: number | null; currentDist: number | null;
  normal: Vec3; solverPoint: Vec3 | null; currentPoint: Vec3 | null;
}
export interface ScenarioResult {
  caseId: CaseId; pattern: number; strength: Strength; passed: boolean;
  checks: Record<string, boolean>; values: Record<string, number | boolean | null>;
  frictionPairs: Record<string, number>;
  contactDistanceAudit: { phase: 'preparation' | 'test'; pair: string;
    contactWorst: ContactDistanceSample | null; solverWorst: ContactDistanceSample | null;
    currentWorst: ContactDistanceSample | null }[];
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
  physicsSteps?: PhysicsStepMetrics[];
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
