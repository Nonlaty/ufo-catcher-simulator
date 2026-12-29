import { plush as p, type PlushCase, type PlushCount } from './plushParams';

export const plushPatterns = [
  { offset: 0, yaw: 0, mass: 1, friction: 1 },
  { offset: .003, yaw: Math.PI / 60, mass: 1, friction: 1 },
  { offset: -.003, yaw: -Math.PI / 60, mass: 1, friction: 1 },
  { offset: 0, yaw: 0, mass: 1.2, friction: .9 },
  { offset: 0, yaw: 0, mass: .8, friction: 1.1 },
] as const;

export interface PlushTrial { caseId: PlushCase; pattern: number }
export function plushTrials(): PlushTrial[] {
  return (['A','B','C'] as const).flatMap(caseId => plushPatterns.map((_, pattern) => ({ caseId, pattern })));
}

export interface PlushCommand {
  x: number; z: number; y: 'hold' | 'down' | 'up'; targetY?: number;
  open: boolean; torque: number;
}

// All transitions use simulation time and measured head height, independent of the renderer.
export class PlushScenario {
  private t = 0;
  private phase: 'prepare' | 'move' | 'descend' | 'close' | 'lift' | 'hold' | 'release' | 'recover' = 'prepare';
  private phaseTime = 0;
  private liftStart = 0;
  private releasedAt: number | null = null;
  private landedAt: number | null = null;
  private initialY = 0;
  private initialX = 0;
  private maxCompression = 0;
  private gripCompression = 0;
  private maxJoint = 0;
  private maxSpeed = 0;
  private maxResidual = 0;
  private maxHorizontal = 0;
  private faults = 0;
  private held = true;
  private openAngles:number[]=[];
  private minimumAngles:number[]=[Infinity,Infinity,Infinity];
  private fallHorizontal:number|null=null;
  private maxLift=0;
  private grasped=false;
  private sideContact = false;
  private stableBefore = false;
  private initialContactDepthMm = 0;
  private preparationContactDepthMm = 0;
  private landed = false;
  private recovery:number|null = null;
  private latest?: import('../core/types').PlushStepMetrics;
  readonly x: number;
  readonly z: number;
  get prepared() { return this.phase!=='prepare'; }
  constructor(readonly trial: PlushTrial) {
    const off = trial.caseId === 'C' ? -.04 : 0;
    this.x = off + (trial.caseId === 'C' ? -.02 : 0) + plushPatterns[trial.pattern].offset;
    this.z = plushPatterns[trial.pattern].offset;
  }
  private next(phase: typeof this.phase) { this.phase = phase; this.phaseTime = 0; }
  command(): PlushCommand {
    const cmd: PlushCommand = { x: this.x, z: this.z, y: 'hold', open: true, torque: p.torque };
    if (this.phase === 'descend') { cmd.y = 'down'; cmd.targetY = p.headMin; }
    if (this.phase === 'close') cmd.open = false;
    if (this.phase === 'lift' || this.phase === 'hold') {
      cmd.open = false; cmd.y = 'up'; cmd.targetY = this.liftStart + (this.trial.caseId==='C'?.04:p.lift);
      if (this.trial.caseId === 'B') {
        const height = (this.latest?.headY ?? this.liftStart) - this.liftStart;
        const blend = 1 / (1 + Math.exp(-(height - .075) / .012));
        cmd.torque = p.torque + (p.releaseTorque - p.torque) * blend;
      }
    }
    if (this.phase === 'release' || this.phase === 'recover') {
      cmd.open = true; cmd.torque = p.releaseTorque;
      if (this.trial.caseId === 'C') { cmd.y = 'up'; cmd.targetY = this.liftStart + .04; }
    }
    return cmd;
  }
  observe(m: import('../core/types').PlushStepMetrics, dt: number): import('../core/types').PlushResult | null {
    this.latest = m; this.t += dt; this.phaseTime += dt;
    this.maxCompression = Math.max(this.maxCompression, m.compressionMm);
    if (this.phase==='close'||this.phase==='lift'||this.phase==='hold')
      this.gripCompression=Math.max(this.gripCompression,m.compressionMm);
    this.maxJoint = Math.max(this.maxJoint, m.jointDevMm);
    this.maxSpeed = Math.max(this.maxSpeed, m.speed);
    this.maxResidual = Math.max(this.maxResidual, Math.abs(m.nonContactResidualN));
    this.sideContact ||= m.sideContact;
    if (this.phase==='lift'||this.phase==='hold') {
      this.maxLift=Math.max(this.maxLift,(m.com.y-this.initialY)*1000);
      this.grasped ||= m.enclosed&&m.com.y>=this.initialY+.075;
    }
    if (this.phase==='prepare') this.openAngles=[...m.hingeAngles];
    if (this.phase==='close'||this.phase==='lift'||this.phase==='hold')
      this.minimumAngles=this.minimumAngles.map((a,i)=>Math.min(a,m.hingeAngles[i]));
    if (!m.finite || m.speed > 1.5 || m.jointDevMm > 5) this.faults++;
    if (this.phase === 'prepare' && this.phaseTime >= p.prepSeconds) {
      this.initialY = m.com.y; this.initialX = m.com.x;
      this.initialContactDepthMm=m.initialContactDepthMm; this.preparationContactDepthMm=m.contactDepthMm;
      this.stableBefore = m.speed < .03 && m.contactDepthMm <= .5; this.next('move');
    } else if (this.phase === 'move' && this.phaseTime >= .3) this.next('descend');
    else if (this.phase === 'descend' && (m.stopped || m.headY <= p.headMin + .002 || this.phaseTime > 4)) this.next('close');
    else if (this.phase === 'close' && this.phaseTime >= .7) { this.liftStart = m.headY; this.next('lift'); }
    else if (this.phase === 'lift') {
      if (this.trial.caseId==='B' && this.releasedAt===null && m.headY>=this.liftStart+.075) this.releasedAt=this.t;
      if (this.releasedAt!==null) this.maxHorizontal=Math.max(this.maxHorizontal,Math.hypot(m.velocity.x,m.velocity.z));
      if (this.releasedAt!==null && this.fallHorizontal===null && m.velocity.y<0 && m.com.y>this.initialY+.01)
        this.fallHorizontal=Math.hypot(m.velocity.x,m.velocity.z);
      const height=this.trial.caseId==='C'?.04:p.lift;
      if (m.headY >= this.liftStart + height - .002 || this.phaseTime > 2.5) {
        if (this.trial.caseId === 'C') this.next('release');
        else this.next('hold');
      }
    } else if (this.phase === 'hold') {
      this.held &&= m.com.y >= .1 && m.enclosed;
      if (this.phaseTime >= (this.trial.caseId === 'A' ? 3 : .1)) {
        if (this.trial.caseId === 'A') return this.finish(m);
        this.next('recover');
      }
    }
    if (this.phase === 'recover') {
      if (this.fallHorizontal===null && m.velocity.y<0 && m.com.y>this.initialY+.01)
        this.fallHorizontal=Math.hypot(m.velocity.x,m.velocity.z);
      if (m.com.y <= this.initialY + .01 && this.landedAt === null) {
        this.landedAt = this.t; this.landed = this.releasedAt !== null && this.t - this.releasedAt <= 1.5;
      }
      if (this.landedAt === null) this.maxHorizontal = Math.max(this.maxHorizontal, Math.hypot(m.velocity.x,m.velocity.z));
      if (this.landedAt !== null && this.t - this.landedAt >= 2) {
        this.recovery = m.recoveryRatio; return this.finish(m);
      }
      if (this.phaseTime > 4) return this.finish(m);
    }
    if (this.phase === 'release' && this.phaseTime >= 1.5) return this.finish(m);
    return this.t > 15 ? this.finish(m) : null;
  }
  private finish(m: import('../core/types').PlushStepMetrics): import('../core/types').PlushResult {
    const moveMm = (this.initialX - m.com.x) * 1000;
    const checks: Record<string, boolean> = { noFaults: this.faults === 0, initialClear: this.initialContactDepthMm===0, stableBefore: this.stableBefore,
      clawsCloseInward:this.openAngles.length===3&&this.minimumAngles.every((a,i)=>a<this.openAngles[i]-.01) };
    if (this.trial.caseId === 'A') Object.assign(checks, { held: this.held, compressionBand: this.gripCompression >= 3 && this.gripCompression <= 12 });
    if (this.trial.caseId === 'B') Object.assign(checks, { lifted:this.grasped, landed: this.landed,
      horizontalSpeed: this.fallHorizontal!==null&&this.fallHorizontal<=1, recovered: (this.recovery??0) >= .9 });
    if (this.trial.caseId === 'C') Object.assign(checks, { moved: moveMm >= 15 || m.com.x < p.shieldX, clawContact: this.sideContact });
    return { ...this.trial, passed: Object.values(checks).every(Boolean), checks, finalCom: m.com,
      values: { maxCompressionMm: this.maxCompression, gripCompressionMm:this.gripCompression, maxJointDevMm: this.maxJoint, maxSpeed: this.maxSpeed,
        initialContactDepthMm:this.initialContactDepthMm,preparationContactDepthMm:this.preparationContactDepthMm,
        maxNonContactResidualN: this.maxResidual, horizontalSpeed: this.maxHorizontal,
        fallInitialHorizontalSpeed:this.fallHorizontal, maxLiftMm:this.maxLift, recoveryRatio: this.recovery,
        ...Object.fromEntries(this.openAngles.map((a,i)=>['openAngle'+i,a])),
        ...Object.fromEntries(this.minimumAngles.map((a,i)=>['minAngle'+i,Number.isFinite(a)?a:null])),
        moveMm, faultSteps: this.faults, elapsedSec: this.t } };
  }
}

export const stressTrial = (count: PlushCount) => ({ count, seconds: 60, cycleSeconds: 8 });
