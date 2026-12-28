import { common as c, type Pose } from './commonParams';
import type { CaseId, ContactDistanceSample, CraneCommand, PhysicsStepMetrics, ScenarioResult } from '../core/types';
import type { Strength } from './engineTuning';

export const cases: CaseId[] = ['A','B','C','D','E'];
export interface Trial { caseId: CaseId; pattern: number; strength: Strength }
export const suiteTrials = (): Trial[] => [
  { caseId: 'A', pattern: 0, strength: 1 }, { caseId: 'A', pattern: 0, strength: 1 },
  ...cases.flatMap(caseId => Array.from({ length: 5 }, (_, pattern) =>
    (caseId === 'A' ? [0,1,2] as const : caseId === 'C' ? [2] as const : [1] as const).map(strength => ({ caseId, pattern, strength })) ).flat()),
];
const yaw = (p: Pose) => {
  const q = p.rotation;
  return Math.atan2(2*(q.w*q.y+q.x*q.z),1-2*(q.y*q.y+q.z*q.z));
};
const angle = (a: Pose,b: Pose) => {
  const p=a.rotation,q=b.rotation;
  return 2*Math.acos(Math.min(1,Math.abs(p.x*q.x+p.y*q.y+p.z*q.z+p.w*q.w)));
};
const dist = (a: Pose,b: Pose) => Math.hypot(a.position.x-b.position.x,a.position.y-b.position.y,a.position.z-b.position.z);
const deg = 180/Math.PI;
function point(p: Pose, v: {x:number;y:number;z:number}) {
  const q=p.rotation, tx=2*(q.y*v.z-q.z*v.y), ty=2*(q.z*v.x-q.x*v.z), tz=2*(q.x*v.y-q.y*v.x);
  return { x:p.position.x+v.x+q.w*tx+q.y*tz-q.z*ty,
    y:p.position.y+v.y+q.w*ty+q.z*tx-q.x*tz, z:p.position.z+v.z+q.w*tz+q.x*ty-q.y*tx };
}
function tiltAngle(a: Pose, b: Pose) {
  const av=point(a,{x:0,y:1,z:0}), bv=point(b,{x:0,y:1,z:0});
  const dot=(av.x-a.position.x)*(bv.x-b.position.x)+(av.y-a.position.y)*(bv.y-b.position.y)+(av.z-a.position.z)*(bv.z-b.position.z);
  return Math.acos(Math.max(-1,Math.min(1,dot)))*deg;
}
function comDist(a: Pose,b: Pose) {
  const p=point(a,c.boxCom), q=point(b,c.boxCom);
  return Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z);
}

export class ScenarioRun {
  private time = 0;
  private initial: Pose | null = null;
  private depthStreak = 0;
  private penetrations = 0;
  private flyaways = 0;
  private joint = 0;
  private depth = 0;
  private bounce = 0;
  private lowest = Infinity;
  private sumSq = 0;
  private count = 0;
  private dropped = false;
  private ghost = false;
  private contactSeen = false;
  private friction: number | null = null;
  private final: Pose | null = null;
  private stepTimes: number[] = [];
  private frictionPairs: Record<string,number> = {};
  private firstContactY: number | null = null;
  private lowestHead = Infinity;
  private maxTilt = 0;
  private maxYaw = 0;
  private maxSlip = 0;
  private peakForce = 0;
  private peakForceMagnitude = 0;
  private peakForceVector = { x: 0, y: 0, z: 0 };
  private preparationDepth = 0;
  private preparationStreak = 0;
  private preparationPenetrations = 0;
  private audit = new Map<string, ScenarioResult['contactDistanceAudit'][number]>();
  private cornerTarget: { x:number; z:number } | null = null;
  private stableDuration = 0;
  private preparationStable = false;
  private rawDepthSamples = 0;
  private solverDepthSamples = 0;
  private distanceDisagreements = 0;
  private downwardImpulseNs = 0;
  private stopForceN: number | null = null;
  private descentFinished = false;
  constructor(readonly trial: Trial) {}
  command(): CraneCommand {
    const { caseId: id, strength } = this.trial;
    const t = Math.max(0,this.time-.5);
    const cmd: CraneCommand = { x: 0,z: 0,y: 'hold',left: c.openAngle,right: c.openAngle,strength };
    if (id === 'C') return { ...cmd, ...(this.cornerTarget ?? {x:.245,z:.006}), targetY: .34,
      y: this.time < 1.6 ? 'hold' : this.time < 3.6 ? 'down' : 'up' };
    if (this.time < .5 || id === 'E') return cmd;
    if (id === 'B') { cmd.x = .105; cmd.z = .015; }
    if (id === 'D') { cmd.x = .068; cmd.z = -.082; }
    if (id === 'A') { cmd.y = 'down'; cmd.left = 0; cmd.right = 0; }
    else {
      cmd.y = t < 1.5 ? 'hold' : t < 4 ? 'down' : t < 5.1 ? 'hold' : 'up';
      if (id === 'B' || id === 'D') cmd.targetY = .44;
      if (t >= 4) cmd.left = 0;
    }
    return cmd;
  }
  observe(m: PhysicsStepMetrics, dt: number): ScenarioResult | null {
    const descending = this.command().y === 'down';
    if (descending && !this.descentFinished) {
      this.downwardImpulseNs += Math.max(0,m.forceY)*dt;
      if (m.stopped) { this.stopForceN=m.filteredForceY; this.descentFinished=true; }
    }
    this.time += dt;
    if (this.trial.caseId === 'C' && this.time < 1) {
      const speed=Math.hypot(m.velocity.x,m.velocity.y,m.velocity.z);
      this.stableDuration = speed < .001 && m.angularSpeed < .02 ? this.stableDuration+dt : 0;
    }
    if (this.trial.caseId === 'C' && !this.cornerTarget && this.time+1e-8 >= 1) {
      this.preparationStable=this.stableDuration >= .2;
      // Aim 15 mm inside the overhanging corner. Compensate for the open left tip.
      const corner=point(m.box,{x:c.boxHalf.x-.015,y:c.boxHalf.y,z:c.boxHalf.z-.015});
      this.cornerTarget={x:corner.x+.158,z:corner.z};
    }
    const preparationSec = this.trial.caseId === 'C' ? 1.6 : .5;
    const preparing=this.time+1e-8 < preparationSec;
    const phase=preparing ? 'preparation' : 'test';
    for (const sample of m.contactAudit) {
      if (sample.contactDist !== null && sample.contactDist < -.003) this.rawDepthSamples++;
      if (sample.solverContactDist !== null && sample.solverContactDist < -.003) this.solverDepthSamples++;
      if (sample.contactDist !== null && sample.contactDist < -.003 && (sample.currentDist ?? 0) >= -.003) this.distanceDisagreements++;
      const key=phase+':'+sample.pair;
      const entry=this.audit.get(key) ?? { phase, pair:sample.pair, contactWorst:null, solverWorst:null, currentWorst:null };
      const worse=(previous: ContactDistanceSample | null, field: 'contactDist'|'solverContactDist'|'currentDist') =>
        sample[field] !== null && (previous?.[field] == null || sample[field]! < previous[field]!) ? sample : previous;
      entry.contactWorst=worse(entry.contactWorst,'contactDist');
      entry.solverWorst=worse(entry.solverWorst,'solverContactDist');
      entry.currentWorst=worse(entry.currentWorst,'currentDist');
      this.audit.set(key,entry);
    }
    if (preparing) {
      this.preparationDepth=Math.max(this.preparationDepth,m.maxDepth);
      this.preparationStreak=m.penetration ? this.preparationStreak+1 : 0;
      if (this.preparationStreak===5) this.preparationPenetrations++;
      if (m.tipCrossing) this.preparationPenetrations++;
      return null;
    }
    if (!this.initial) { this.initial = m.box; this.lowest = point(m.box,c.boxCom).y; }
    this.final = m.box;
    this.stepTimes.push(m.stepMs);
    this.depthStreak = m.penetration ? this.depthStreak+1 : 0;
    if (m.tipCrossing) this.penetrations++;
    if (this.depthStreak === 5) this.penetrations++;
    if (m.flyaway) this.flyaways++;
    this.joint = Math.max(this.joint,m.jointDev);
    this.depth = Math.max(this.depth,m.maxDepth);
    if (m.maxForce >= this.peakForce) { this.peakForce=m.maxForce; this.peakForceVector=m.contactForce; }
    this.peakForceMagnitude=Math.max(this.peakForceMagnitude,m.forceMagnitude);
    if (m.friction !== null) this.friction = m.friction;
    Object.assign(this.frictionPairs,m.frictionPairs);
    if (this.firstContactY === null && m.forceY > .1) this.firstContactY=m.headY;
    if (this.firstContactY !== null && !m.stopped) this.lowestHead=Math.min(this.lowestHead,m.headY);
    if (this.firstContactY !== null && m.stopped) this.lowestHead=Math.min(this.lowestHead,m.headY);
    this.maxTilt=Math.max(this.maxTilt,tiltAngle(this.initial,m.box));
    const dyaw=yaw(m.box)-yaw(this.initial);
    this.maxYaw=Math.max(this.maxYaw,Math.abs(Math.atan2(Math.sin(dyaw),Math.cos(dyaw)))*deg);
    const pivot={ x:0,y:-c.boxHalf.y,z:c.barZ };
    const p=point(this.initial,pivot), q=point(m.box,pivot);
    this.maxSlip=Math.max(this.maxSlip,Math.hypot(p.x-q.x,p.z-q.z));
    this.contactSeen ||= m.contacts > 0;
    this.lowest = Math.min(this.lowest,point(m.box,c.boxCom).y);
    if (m.stopped) this.bounce = Math.max(this.bounce,m.velocity.y);
    if (m.box.position.y < .10) this.dropped = true;
    const t = this.time-preparationSec;
    if (this.trial.caseId === 'B' && t >= 1.5 && t < 4 && m.stopped && !this.contactSeen) this.ghost = true;
    if (this.trial.caseId === 'E' && t <= 10) { this.sumSq += comDist(this.initial,m.box)**2; this.count++; }
    const duration = this.trial.caseId === 'E' ? 10 : this.trial.caseId === 'A' ? 3 : 6.2;
    if (t+1e-8 < duration) return null;
    const initial = this.initial, final = this.final;
    const tilt = angle(initial,final)*deg;
    const yawChange = Math.abs(Math.atan2(Math.sin(yaw(final)-yaw(initial)),Math.cos(yaw(final)-yaw(initial))))*deg;
    const drop = point(initial,c.boxCom).y-this.lowest;
    const slip = this.maxSlip;
    const push = this.firstContactY !== null && Number.isFinite(this.lowestHead) ? Math.max(0,this.firstContactY-this.lowestHead) : 0;
    const rms = Math.sqrt(this.sumSq/Math.max(1,this.count));
    this.stepTimes.sort((a,b)=>a-b);
    const checks: Record<string, boolean> = { penetration: this.penetrations === 0, preparationPenetration: this.preparationPenetrations === 0, joint: this.joint <= .001, flyaway: this.flyaways === 0 };
    if (this.trial.caseId === 'A') { checks.stopped = m.stopped && this.firstContactY !== null; checks.bounce = this.bounce <= .015; }
    if (this.trial.caseId === 'B') { checks.noGhost = !this.ghost; checks.contact = this.contactSeen; }
    if (this.trial.caseId === 'C') { checks.stableBeforePress=this.preparationStable; checks.tilt = this.maxTilt >= 15; checks.drop = drop >= .015 || this.dropped; }
    if (this.trial.caseId === 'D') { checks.yaw = this.maxYaw >= 15; checks.slip = slip <= .015; }
    if (this.trial.caseId === 'E') { checks.rms = rms <= .0003; checks.noDrop = !this.dropped; }
    return { ...this.trial, passed: Object.values(checks).every(Boolean), checks, frictionPairs:this.frictionPairs,
      contactDistanceAudit:[...this.audit.values()], values: {
      durationSec: t, penetrationEvents: this.penetrations, maxDepthMm: this.depth*1000,
      preparationMaxDepthMm:this.preparationDepth*1000, preparationPenetrationEvents:this.preparationPenetrations,
      rawDepthSamples:this.rawDepthSamples, solverDepthSamples:this.solverDepthSamples, distanceDisagreements:this.distanceDisagreements,
      maxJointDevMm: this.joint*1000, flyawaySteps: this.flyaways, bounceMmPerSec: this.bounce*1000,
      jointSevere: this.joint > .003,
      pushMm: push*1000, downwardImpulseNs:this.downwardImpulseNs, stopForceN:this.stopForceN,
      dropMm:drop*1000, rotationDeg: tilt, tiltMaxDeg:this.maxTilt, yawDeg: yawChange, yawMaxDeg:this.maxYaw, slipMm: slip*1000, rmsMm: rms*1000,
      friction: this.friction, ghost: this.ghost, contact: this.contactSeen,
      forceY: m.forceY, normalImpulse: m.normalImpulse,
      peakForceN: this.peakForce, peakForceMagnitudeN: this.peakForceMagnitude,
      peakContactForceX: this.peakForceVector.x, peakContactForceY: this.peakForceVector.y, peakContactForceZ: this.peakForceVector.z,
      finalX: final.position.x, finalY: final.position.y, finalZ: final.position.z,
      stepAvgMs: this.stepTimes.reduce((a,b)=>a+b,0)/this.stepTimes.length,
      stepP95Ms: this.stepTimes[Math.ceil(this.stepTimes.length*.95)-1],
      stepMaxMs: this.stepTimes.at(-1) ?? 0,
    } };
  }
}
