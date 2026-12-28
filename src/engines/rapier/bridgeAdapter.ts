import type * as R from '@dimforge/rapier3d-simd';
import { axisAngle, common as c, identity, zero, type Pose, type Quat, type Shape, type Vec3, type VisualPart } from '../../config/commonParams';
import { tuning, type Stage, type ClawThickness } from '../../config/engineTuning';
import type { CaseId, ContactDistanceSample, CraneCommand, PhysicsAdapter, PhysicsStepMetrics } from '../../core/types';
import type { RapierModule } from './loader';

const box = (x: number, y: number, z: number, radius = 0): Shape => ({ kind: 'box', half: { x, y, z }, radius });
const mul = (a: Quat, b: Quat): Quat => ({
  x: a.w*b.x+a.x*b.w+a.y*b.z-a.z*b.y, y: a.w*b.y-a.x*b.z+a.y*b.w+a.z*b.x,
  z: a.w*b.z+a.x*b.y-a.y*b.x+a.z*b.w, w: a.w*b.w-a.x*b.x-a.y*b.y-a.z*b.z,
});
const rotate = (v: Vec3, q: Quat): Vec3 => {
  const r = mul(mul(q, { ...v, w: 0 }), { x: -q.x, y: -q.y, z: -q.z, w: q.w });
  return { x: r.x, y: r.y, z: r.z };
};
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x+b.x, y: a.y+b.y, z: a.z+b.z });
const distance = (a: Vec3, b: Vec3) => Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z);
const inverse = (q: Quat): Quat => ({ x:-q.x,y:-q.y,z:-q.z,w:q.w });
const local = (p: Vec3, frame: Pose) => rotate({ x:p.x-frame.position.x,y:p.y-frame.position.y,z:p.z-frame.position.z },inverse(frame.rotation));
function crossesBox(a: Vec3, b: Vec3, half: Vec3) {
  const inside = (p: Vec3) => Math.abs(p.x)<half.x && Math.abs(p.y)<half.y && Math.abs(p.z)<half.z;
  if (inside(a) || inside(b)) return false;
  let lo=0, hi=1;
  for (const k of ['x','y','z'] as const) {
    const d=b[k]-a[k];
    if (Math.abs(d)<1e-10) { if (Math.abs(a[k])>half[k]) return false; continue; }
    const t1=(-half[k]-a[k])/d, t2=(half[k]-a[k])/d;
    lo=Math.max(lo,Math.min(t1,t2)); hi=Math.min(hi,Math.max(t1,t2));
  }
  return lo < hi;
}
function crossesBar(a: Vec3, b: Vec3, z: number) {
  const dist = (p: Vec3) => Math.hypot(p.x-Math.max(-.288,Math.min(.288,p.x)),p.y-c.barY,p.z-z);
  if (dist(a)<=c.barRadius || dist(b)<=c.barRadius) return false;
  for (let i=1;i<8;i++) {
    const t=i/8;
    if (dist({ x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,z:a.z+(b.z-a.z)*t }) < c.barRadius) return true;
  }
  return false;
}
const pose = (body: R.RigidBody): Pose => ({ position: { ...body.translation() }, rotation: { ...body.rotation() } });
const groups = (member: number, filter: number) => (member << 16) | filter;

export class RapierBridgeAdapter implements PhysicsAdapter {
  private world!: R.World;
  private queue!: R.EventQueue;
  private bodies: Record<string, R.RigidBody> = {};
  private visuals: VisualPart[] = [];
  private claws: R.ImpulseJoint[] = [];
  private slide!: R.ImpulseJoint;
  private boxCollider!: R.Collider;
  private contacts: R.Collider[] = [];
  private colliderNames = new Map<number,string>();
  private elapsed = 0;
  private stepCount = 0;
  private clawHandles = new Set<number>();
  private cmd: CraneCommand = { x: 0, z: 0, y: 'hold', left: c.openAngle, right: c.openAngle, strength: 1 };
  private targetY: number = c.headStart;
  private baseY: number = c.headStart;
  private targetVelocity = 0;
  private previousTips: Vec3[] = [];
  private gx = 0;
  private gz = 0;
  private forceHistory: number[] = [];
  private tripTime = 0;
  private stopped = false;
  private data!: PhysicsStepMetrics;
  private ready = false;
  readonly settings: ReturnType<typeof tuning>;

  constructor(private readonly R: RapierModule, stage: Stage, thickness: ClawThickness) {
    this.settings = tuning(stage, thickness);
    this.reset(0, 'E');
  }
  private part(id: string, body: string, shape: Shape, offset: Vec3, rotation: Quat, color: number, desc: R.ColliderDesc, member: number, filter: number, friction: number, rule: R.CoefficientCombineRule, restitution: number, visualShape?: Shape, visualOffset?: Vec3) {
    desc.setTranslation(offset.x, offset.y, offset.z).setRotation(rotation)
      .setDensity(0).setCollisionGroups(groups(member, filter))
      .setFriction(friction).setFrictionCombineRule(rule).setRestitution(restitution)
      .setRestitutionCombineRule(this.R.CoefficientCombineRule.Average)
      .setActiveHooks(this.R.ActiveHooks.NONE)
      .setActiveEvents(this.R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(0);
    const collider = this.world.createCollider(desc, this.bodies[body]);
    this.visuals.push({ id, body, shape, offset, rotation, color, visualShape, visualOffset });
    this.contacts.push(collider);
    this.colliderNames.set(collider.handle,id);
    if (member === 4) this.clawHandles.add(collider.handle);
    return collider;
  }
  private shapeDesc(shape: Shape) {
    if (shape.kind === 'capsule') return this.R.ColliderDesc.capsule(shape.halfHeight, shape.radius);
    const h = shape.half, r = shape.radius;
    return r ? this.R.ColliderDesc.roundCuboid(h.x-r, h.y-r, h.z-r, r) : this.R.ColliderDesc.cuboid(h.x, h.y, h.z);
  }
  private mass(desc: R.RigidBodyDesc, mass: number, com: Vec3, inertia: Vec3) {
    return desc.setAdditionalMassProperties(mass, com, inertia, identity);
  }
  reset(pattern: number, caseId: CaseId) {
    if (this.ready) { this.queue.free(); this.world.free(); }
    this.world = new this.R.World({ x: 0, y: c.gravity, z: 0 });
    this.queue = new this.R.EventQueue(true);
    this.ready = true;
    this.bodies = {}; this.visuals = []; this.contacts = []; this.clawHandles.clear(); this.claws = [];
    this.colliderNames.clear(); this.elapsed=0; this.stepCount=0;
    this.forceHistory = []; this.previousTips = []; this.tripTime = 0; this.stopped = false;
    this.gx = caseId === 'C' ? .245 : 0; this.gz = caseId === 'C' ? .006 : 0;
    this.baseY = caseId === 'C' ? .565 : c.headStart; this.targetY = this.baseY; this.targetVelocity = 0;
    this.cmd = { x: 0, z: 0, y: 'hold', left: c.openAngle, right: c.openAngle, strength: 1 };
    const w = this.world, R = this.R, p = w.integrationParameters;
    const frictionScale = pattern === 3 ? .9 : pattern === 4 ? 1.1 : 1;
    w.lengthUnit = 1; p.dt = 1/120;
    if (this.settings.stage === 'B') {
      p.normalizedAllowedLinearError = 0.0005; p.normalizedPredictionDistance = 0.002;
      p.numSolverIterations = 10;
    }
    const rule = R.CoefficientCombineRule;
    const fixed = (id: string, pos: Vec3, rot: Quat = identity) => {
      this.bodies[id] = w.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(pos.x, pos.y, pos.z).setRotation(rot));
    };
    fixed('floor', { x: 0, y: -0.01, z: 0 });
    this.part('floor', 'floor', box(.5,.01,.5), zero, identity, 0x34465a, this.shapeDesc(box(.5,.01,.5)), 2, 5, .5*frictionScale, rule.Average, .02);
    for (const front of [true, false]) {
      const id = front ? 'silicone' : 'smooth';
      fixed(id, { x: 0, y: c.barY, z: front ? c.barZ : -c.barZ }, axisAngle('z', Math.PI/2));
      const shape: Shape = { kind: 'capsule', halfHeight: c.barLength/2-c.barRadius, radius: c.barRadius };
      this.part(id, id, shape, zero, identity, front ? 0x4dd0b2 : 0x9fbcd3, this.shapeDesc(shape), 2, 5,
        (front ? c.friction.silicone : c.friction.smooth) * frictionScale,
        front ? rule.Max : rule.Min, c.restitution.bar);
    }
    const sign = pattern === 1 ? 1 : pattern === 2 ? -1 : 0;
    const rot = axisAngle('y', (caseId === 'C' ? 55*Math.PI/180 : 0) + sign*Math.PI/60);
    const mass = c.boxMass * (pattern === 3 ? 1.2 : pattern === 4 ? .8 : 1);
    const h = c.boxHalf;
    const boxY = c.barY+c.barRadius+h.y+.001;
    const desc = this.mass(R.RigidBodyDesc.dynamic().setTranslation(sign*.003, boxY, sign*.003).setRotation(rot)
      .setLinearDamping(.05).setAngularDamping(.05).setCcdEnabled(true).setSoftCcdPrediction(.002), mass, c.boxCom,
      { x: mass*(h.y*h.y+h.z*h.z)/3, y: mass*(h.x*h.x+h.z*h.z)/3, z: mass*(h.x*h.x+h.y*h.y)/3 });
    this.bodies.box = w.createRigidBody(desc);
    const shape = box(h.x,h.y,h.z,c.boxRadius);
    this.boxCollider = this.part('box','box',shape,zero,identity,0xffae48,this.shapeDesc(shape),1,14,
      c.friction.box * frictionScale,rule.Average,c.restitution.box);
    this.bodies.gantry = w.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(this.gx,this.baseY,this.gz));
    const head = this.mass(R.RigidBodyDesc.dynamic().setTranslation(this.gx,this.baseY,this.gz).setGravityScale(0).setCcdEnabled(true)
      .setAdditionalSolverIterations(this.settings.additionalIterations ?? 0), c.headMass, zero, { x: .003, y: .003, z: .003 });
    this.bodies.head = w.createRigidBody(head);
    const headShape = box(.07,.012,.025,.002);
    this.part('head','head',headShape,zero,identity,0x6885a4,this.shapeDesc(headShape),8,1,.3,rule.Average,0);
    this.visuals.push({ id: 'gantry', body: 'gantry', shape: box(.1,.008,.025,.002), offset: { x: 0, y: .035, z: 0 }, rotation: identity, color: 0x52708c });
    this.slide = w.createImpulseJoint(R.JointData.prismatic(zero,zero,{ x: 0,y: 1,z: 0 }),this.bodies.gantry,this.bodies.head,true);
    const slider = this.slide as R.PrismaticImpulseJoint;
    slider.setLimits(-.3, .02); slider.configureMotorModel(R.MotorModel.ForceBased);
    for (const side of [-1, 1]) {
      const id = side < 0 ? 'left' : 'right', s = -side;
      const angle = side*c.openAngle;
      const armMass = this.settings.armMass;
      const iz = armMass*c.armLength*c.armLength/3 + this.settings.armature;
      const ix = iz;
      const iy = this.settings.stage === 'B' ? Math.max(iz/4, .00002) + this.settings.armature : .00002;
      const arm = this.mass(R.RigidBodyDesc.dynamic().setTranslation(this.gx+side*c.pivot,this.baseY,this.gz)
        .setRotation(axisAngle('z',angle)).setLinearDamping(.05).setAngularDamping(.05).setCcdEnabled(true).setSoftCcdPrediction(.002)
        .setAdditionalSolverIterations(this.settings.additionalIterations ?? 0), armMass, { x: 0,y: -.1,z: 0 }, { x: ix,y: iy,z: iz });
      this.bodies[id] = w.createRigidBody(arm);
      const joint = w.createImpulseJoint(R.JointData.revolute({ x: side*c.pivot,y: 0,z: 0 },zero,{ x: 0,y: 0,z: 1 }),this.bodies.head,this.bodies[id],true) as R.RevoluteImpulseJoint;
      joint.setLimits(side < 0 ? -c.openAngle : 0, side < 0 ? 0 : c.openAngle);
      joint.configureMotorModel(R.MotorModel.ForceBased); joint.setMotorMaxForce(c.torque);
      this.claws.push(joint);
      const armShape = box(.008,.07,.01,.002);
      const fore = box(.004,.03,.01,.002);
      const blade = box(.015,.001,.012,.001);
      const thick = this.settings.thickness === 5 ? box(.015,.0025,.012,.0012) : blade;
      const bladeRot = axisAngle('z', s*Math.PI/6);
      const shift = rotate({ x: 0,y: this.settings.thickness === 5 ? .0015 : 0,z: 0 },bladeRot);
      this.part(id+'-upper',id,armShape,{ x: 0,y: -.07,z: 0 },identity,0x8098b0,this.shapeDesc(armShape),4,3,.22*frictionScale,rule.Min,0);
      this.part(id+'-fore',id,fore,{ x: 0,y: -.16,z: 0 },identity,0x8098b0,this.shapeDesc(fore),4,3,.22*frictionScale,rule.Min,0);
      this.part(id+'-blade',id,thick,add({ x: s*.012,y: -.19,z: 0 },shift),bladeRot,0xc6d6e4,this.shapeDesc(thick),4,3,.22*frictionScale,rule.Min,0,
        blade, { x: -shift.x,y: -shift.y,z: -shift.z });
    }
    this.data = { stepMs: 0, penetration: false, tipCrossing: false, frictionPairs: {}, contactAudit: [], maxDepth: 0, jointDev: 0, flyaway: false, forceY: 0, filteredForceY: 0, forceMagnitude: 0, maxForce: 0, contactForce: zero, normalImpulse: 0, friction: null, contacts: 0,
      box: pose(this.bodies.box), velocity: zero, angularSpeed: 0, headY: c.headStart, commandedY: c.headStart, stopped: false };
  }
  command(command: CraneCommand, _dt: number) { this.cmd = command; }
  private audit(a: R.Collider, b: R.Collider, m: R.TempContactManifold): ContactDistanceSample | null {
    if (!m.numContacts() && !m.numSolverContacts()) return null;
    let raw: number | null=null, solver: number | null=null, solverPoint: Vec3 | null=null;
    for (let i=0;i<m.numContacts();i++) raw=Math.min(raw ?? Infinity,m.contactDist(i));
    for (let i=0;i<m.numSolverContacts();i++) {
      const d=m.solverContactDist(i);
      if (solver === null || d<solver) { solver=d; solverPoint=m.solverContactPoint(i); }
    }
    // Manifold distances can retain an earlier contact configuration. Query the
    // current collider transforms independently and retain all three distances.
    const current=a.contactCollider(b,.05);
    return { pair:[this.colliderNames.get(a.handle),this.colliderNames.get(b.handle)].sort().join(' / '),
      step:this.stepCount,timeSec:this.elapsed,contactDist:raw,solverContactDist:solver,
      currentDist:current?.distance ?? null,normal:{...m.normal()},solverPoint,
      currentPoint:current ? {...current.point1} : null };
  }
  step(dt: number) {
    const cdt = dt, w = this.world;
    w.integrationParameters.dt = dt;
    const dx = this.cmd.x-this.gx, dz = this.cmd.z-this.gz, d = Math.hypot(dx,dz);
    const scale = d ? Math.min(1,c.gantrySpeed*dt/d) : 0;
    this.gx += dx*scale; this.gz += dz*scale;
    this.bodies.gantry.setNextKinematicTranslation({ x: this.gx,y: this.baseY,z: this.gz });
    if (this.cmd.y !== 'down') { this.stopped = false; this.tripTime = 0; }
    // Ramp commanded velocity so initial acceleration does not trip the lag
    // detector before the head has reached the work area.
    const desired = this.cmd.y === 'down' && !this.stopped ? -c.descendSpeed : this.cmd.y === 'up' ? c.liftSpeed : 0;
    const change = .5*cdt;
    this.targetVelocity += Math.max(-change,Math.min(change,desired-this.targetVelocity));
    const lower = this.cmd.targetY ?? .34;
    this.targetY = Math.max(lower,Math.min(this.baseY,this.targetY+this.targetVelocity*cdt));
    if (this.targetY <= lower || this.targetY >= this.baseY) this.targetVelocity=0;
    const slider = this.slide as R.PrismaticImpulseJoint;
    slider.setMotorMaxForce(this.cmd.y === 'down' && !this.stopped ? c.force[this.cmd.strength] : 50);
    slider.configureMotor(this.targetY-this.baseY,this.targetVelocity, 1600, 65);
    const inertia = this.settings.armMass*c.armLength*c.armLength/3+this.settings.armature;
    const omega = 2*Math.PI*c.motorHz;
    this.claws.forEach((j,i) => {
      const joint = j as R.RevoluteImpulseJoint;
      joint.configureMotorPosition((i === 0 ? -1 : 1)*(i === 0 ? this.cmd.left : this.cmd.right), inertia*omega*omega, 2*inertia*omega);
    });
    if (this.cmd.y !== 'hold' || this.cmd.left !== c.openAngle || this.cmd.right !== c.openAngle) this.bodies.box.wakeUp();
    const stepStart = performance.now();
    w.step(this.queue);
    const stepMs = performance.now()-stepStart;
    this.stepCount++; this.elapsed+=dt;
    let forceY = 0, forceMagnitude = 0, maxForce = 0, normalImpulse = 0;
    let contactForce: Vec3 = zero;
    this.queue.drainContactForceEvents(event => {
      if (this.clawHandles.has(event.collider1()) || this.clawHandles.has(event.collider2())) {
        if (event.maxForceMagnitude() >= maxForce) contactForce = { ...event.totalForce() };
        forceMagnitude += event.totalForceMagnitude();
        maxForce = Math.max(maxForce,event.maxForceMagnitude());
      }
    });
    const headY = this.bodies.head.translation().y;
    let maxDepth = 0, friction: number | null = null, contacts = 0;
    const contactAudit: ContactDistanceSample[] = [];
    const record=(a: R.Collider,b: R.Collider,m: R.TempContactManifold) => {
      const sample=this.audit(a,b,m);
      if (sample) { contactAudit.push(sample); maxDepth=Math.max(maxDepth,-(sample.currentDist ?? 0)); }
    };
    const frictionPairs: Record<string, number> = {};
    for (const collider of this.contacts) {
      if (collider.handle === this.boxCollider.handle) continue;
      w.contactPair(this.boxCollider,collider, (manifold,flipped) => {
        record(this.boxCollider,collider,manifold);
        const n = manifold.numContacts();
        if (this.clawHandles.has(collider.handle)) {
          contacts += n;
          const normal=manifold.normal();
          for (let i=0;i<n;i++) forceY += Math.max(0,(flipped?-1:1)*normal.y*manifold.contactImpulse(i)/dt);
        }
        if (n && (friction === null || this.clawHandles.has(collider.handle))) friction = manifold.friction();
        if (n) {
          const id = this.contacts.indexOf(collider);
          frictionPairs[this.clawHandles.has(collider.handle) ? 'box/claw' : id === 1 ? 'box/silicone' : id === 2 ? 'box/smooth' : 'box/other'] = manifold.friction();
        }
        for (let i=0;i<n;i++) {
          normalImpulse += manifold.contactImpulse(i);
        }
      });
    }
    for (const claw of this.contacts.filter(collider => this.clawHandles.has(collider.handle))) {
      for (const bar of this.contacts.slice(1,3)) {
        w.contactPair(claw,bar,(manifold,flipped) => {
          record(claw,bar,manifold);
          contacts += manifold.numContacts();
          const normal=manifold.normal();
          if (manifold.numContacts()) frictionPairs[bar === this.contacts[1] ? 'claw/silicone' : 'claw/smooth'] = manifold.friction();
          for (let i=0;i<manifold.numContacts();i++) {
            forceY += Math.max(0,(flipped?1:-1)*normal.y*manifold.contactImpulse(i)/dt);
          }
        });
      }
    }
    this.forceHistory.push(forceY);
    const windowLen = Math.max(3, Math.round(0.042 / dt) | 1);
    if (this.forceHistory.length > windowLen) this.forceHistory.splice(0,this.forceHistory.length-windowLen);
    const sorted = [...this.forceHistory].sort((a,b)=>a-b);
    const median = sorted[Math.floor(sorted.length/2)] ?? 0;
    if (this.cmd.y === 'down') {
      this.tripTime = median >= c.trip[this.cmd.strength] || headY-this.targetY >= c.lag[this.cmd.strength] ? this.tripTime+dt : 0;
      if (this.tripTime >= .04 && !this.stopped) { this.stopped = true; this.targetY = headY; this.targetVelocity = 0; }
    }
    let jointDev = 0;
    for (const side of [-1,1]) {
      const head = pose(this.bodies.head), arm = this.bodies[side < 0 ? 'left' : 'right'];
      jointDev = Math.max(jointDev,distance(add(head.position,rotate({ x: side*c.pivot,y: 0,z: 0 },head.rotation)),arm.translation()));
    }
    const velocity = { ...this.bodies.box.linvel() }, av = this.bodies.box.angvel();
    const angularSpeed = Math.hypot(av.x,av.y,av.z);
    const boxPose=pose(this.bodies.box);
    let tipCrossing=false;
    const tips = ['left','right'].map((id,i) => {
      const p=pose(this.bodies[id]);
      const tip=add(p.position,rotate({ x:(i===0?1:-1)*.026,y:-.19,z:0 },p.rotation));
      const prev=this.previousTips[i];
      if (prev && (crossesBox(local(prev,boxPose),local(tip,boxPose),c.boxHalf) ||
        crossesBar(prev,tip,c.barZ) || crossesBar(prev,tip,-c.barZ))) tipCrossing=true;
      return tip;
    });
    this.previousTips=tips;
    this.data = { stepMs, penetration: maxDepth > .003, tipCrossing, frictionPairs, contactAudit, maxDepth, jointDev,
      flyaway: Math.hypot(velocity.x,velocity.y,velocity.z)>2 || angularSpeed>25,
      forceY, filteredForceY: median, forceMagnitude, maxForce, contactForce, normalImpulse, friction, contacts, box: boxPose, velocity, angularSpeed, headY, commandedY: this.targetY, stopped: this.stopped };
  }
  poses() { return Object.fromEntries(Object.entries(this.bodies).map(([id,body])=>[id,pose(body)])); }
  parts() { return this.visuals; }
  measure() { return this.data; }
  parameters() {
    const p=this.world.integrationParameters;
    return { dt:p.dt, lengthUnit:this.world.lengthUnit, numSolverIterations:p.numSolverIterations,
      numInternalPgsIterations:p.numInternalPgsIterations, normalizedAllowedLinearError:p.normalizedAllowedLinearError,
      normalizedPredictionDistance:p.normalizedPredictionDistance, armMass:this.settings.armMass,
      armature:this.settings.armature, additionalIterations:this.settings.additionalIterations ?? 0,
      sleepPolicy:'操作中 wakeUp(); 個別閾値 setter 非対応', thicknessMm:this.settings.thickness };
  }
  dispose() { if (this.ready) { this.queue.free(); this.world.free(); this.ready = false; } }
}
