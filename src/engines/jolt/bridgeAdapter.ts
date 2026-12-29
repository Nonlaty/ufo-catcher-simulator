import type J from 'jolt-physics/wasm';
import { axisAngle, common as c, identity, zero, type Pose, type Quat, type Shape, type Vec3, type VisualPart } from '../../config/commonParams';
import { joltTuning, joltVersions, type Stage, type ClawThickness } from '../../config/engineTuning';
import { crossesBox, crossesBar } from '../../core/contactGeometry';
import type { CaseId, ContactDistanceSample, CraneCommand, PhysicsAdapter, PhysicsStepMetrics } from '../../core/types';
import type { JoltModule } from './joltLoader';

const plus=(a:Vec3,b:Vec3):Vec3=>({x:a.x+b.x,y:a.y+b.y,z:a.z+b.z});
const minus=(a:Vec3,b:Vec3):Vec3=>({x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});
const mul=(a:Quat,b:Quat):Quat=>({x:a.w*b.x+a.x*b.w+a.y*b.z-a.z*b.y,
  y:a.w*b.y-a.x*b.z+a.y*b.w+a.z*b.x,z:a.w*b.z+a.x*b.y-a.y*b.x+a.z*b.w,
  w:a.w*b.w-a.x*b.x-a.y*b.y-a.z*b.z});
const rotate=(v:Vec3,q:Quat):Vec3=>{
  const r=mul(mul(q,{...v,w:0}),{x:-q.x,y:-q.y,z:-q.z,w:q.w}); return {x:r.x,y:r.y,z:r.z};
};
const transform=(p:Pose,v:Vec3)=>plus(p.position,rotate(v,p.rotation));
const local=(p:Vec3,frame:Pose)=>rotate(minus(p,frame.position),{x:-frame.rotation.x,y:-frame.rotation.y,z:-frame.rotation.z,w:frame.rotation.w});
const vec=(v:J.Vec3|J.RVec3):Vec3=>({x:v.GetX(),y:v.GetY(),z:v.GetZ()});
const quat=(v:J.Quat):Quat=>({x:v.GetX(),y:v.GetY(),z:v.GetZ(),w:v.GetW()});
const box=(x:number,y:number,z:number,radius=0):Shape=>({kind:'box',half:{x,y,z},radius});
interface Part { id:string; body:string; shape:J.Shape; offset:Vec3; rotation:Quat; radius:number }

export class JoltBridgeAdapter implements PhysicsAdapter {
  private readonly settings: ReturnType<typeof joltTuning>;
  private iface?: J.JoltInterface;
  private system!: J.PhysicsSystem;
  private bodies=new Map<string,J.Body>();
  private shapes:J.Shape[]=[];
  private constraints:J.TwoBodyConstraint[]=[];
  private hinges:J.HingeConstraint[]=[];
  private slide!:J.SliderConstraint;
  private visuals:VisualPart[]=[];
  private partsToQuery:Part[]=[];
  private listener?:J.ContactListenerJS;
  private querySettings?:J.CollideShapeSettings;
  private collector?:J.CollideShapeAllHitCollisionCollector;
  private bodyFilter?:J.BodyFilterJS;
  private bpFilter?:J.BroadPhaseLayerFilter;
  private layerFilter?:J.ObjectLayerFilter;
  private shapeFilter?:J.ShapeFilter;
  private v!:J.Vec3; private rv!:J.RVec3; private q!:J.Quat;
  private matrix!:J.RMat44;
  private queryTarget=0;
  private ids=new Map<number,string>();
  private frictionScale=1;
  private contactPairs=new Set<string>();
  private hasCraneContact=false;
  private forceAudit={momentumRate:0,sliderForce:0,gravityForce:0,dampingForce:0,residual:0};
  private inertiaAudit:Record<string,unknown>={};
  private radiusAudit:Record<string,number>={};
  private elapsed=0; private stepCount=0;
  private gx=0; private gz=0; private baseY:number=c.headStart; private targetY:number=c.headStart;
  private targetVelocity=0; private tripTime=0; private stopped=false;
  private history:number[]=[]; private previousTips:Vec3[]=[];
  private cmd:CraneCommand={x:0,z:0,y:'hold',left:c.openAngle,right:c.openAngle,strength:1};
  private data!:PhysicsStepMetrics;

  constructor(private readonly j:JoltModule,stage:Stage,thickness:ClawThickness) {
    this.settings=joltTuning(stage,thickness);
    this.reset(0,'E');
  }
  private setV(v:Vec3) { this.v.Set(v.x,v.y,v.z); return this.v; }
  private setR(v:Vec3) { this.rv.Set(v.x,v.y,v.z); return this.rv; }
  private setQ(q:Quat) { this.q.Set(q.x,q.y,q.z,q.w); return this.q; }
  private id(name:string) { return this.bodies.get(name)!.GetID(); }
  private pose(name:string):Pose {
    const body=this.bodies.get(name)!;
    // GetPosition is the shape origin. GetCenterOfMassPosition includes the offset.
    return {position:vec(body.GetPosition()),rotation:quat(body.GetRotation())};
  }
  private own(shape:J.Shape) { shape.AddRef(); this.shapes.push(shape); return shape; }
  private makeShape(name:string,s:Shape):J.Shape {
    if (s.kind==='capsule') return this.own(new this.j.CapsuleShape(s.halfHeight,s.radius));
    const min=Math.min(s.half.x,s.half.y,s.half.z);
    const radius=Math.min(s.radius,min*.5);
    if (s.radius) this.radiusAudit[name]=radius;
    // Jolt's half extent already includes the convex radius.
    return this.own(new this.j.BoxShape(this.setV(s.half),radius));
  }
  private offsetShape(shape:J.Shape,desired:Vec3) {
    const delta=minus(desired,vec(shape.GetCenterOfMass()));
    return this.own(new this.j.OffsetCenterOfMassShape(shape,this.setV(delta)));
  }
  private addBody(name:string,shape:J.Shape,pos:Vec3,rot:Quat,motion:number,layer:number,
    friction:number,restitution:number,mass?:number,inertia?:Vec3) {
    const j=this.j;
    const settings=new j.BodyCreationSettings(shape,this.setR(pos),this.setQ(rot),motion,layer);
    settings.mFriction=friction*this.frictionScale; settings.mRestitution=restitution;
    if (motion===j.EMotionType_Dynamic) {
      settings.mMotionQuality=j.EMotionQuality_LinearCast;
      settings.mLinearDamping=.05; settings.mAngularDamping=.05;
      if (this.settings.stage==='B' && name!=='head') settings.mEnhancedInternalEdgeRemoval=true;
    }
    if (name==='head') { settings.mGravityFactor=0; settings.mLinearDamping=0; settings.mAngularDamping=0; }
    if (mass !== undefined && inertia) {
      const props=new j.MassProperties();
      props.mMass=mass;
      const matrix=new j.Mat44(), mat=matrix.sIdentity(); mat.SetDiagonal3(this.setV(inertia)); props.mInertia=mat;
      j.destroy(matrix);
      settings.mOverrideMassProperties=j.EOverrideMassProperties_MassAndInertiaProvided;
      settings.mMassPropertiesOverride=props; j.destroy(props);
    }
    const bi=this.system.GetBodyInterface();
    const body=bi.CreateBody(settings); j.destroy(settings);
    if (!body) throw new Error('Jolt body creation failed: '+name);
    this.bodies.set(name,body); this.ids.set(body.GetID().GetIndexAndSequenceNumber(),name);
    bi.AddBody(body.GetID(),motion===j.EMotionType_Static?j.EActivation_DontActivate:j.EActivation_Activate);
    if (inertia) {
      const motion=body.GetMotionProperties(), inv=vec(motion.GetInverseInertiaDiagonal()), rotation=quat(motion.GetInertiaRotation());
      const axes=[rotate({x:1,y:0,z:0},rotation),rotate({x:0,y:1,z:0},rotation),rotate({x:0,y:0,z:1},rotation)];
      const localInverse={x:0,y:0,z:0};
      for (const k of ['x','y','z'] as const) localInverse[k]=axes[0][k]**2*inv.x+axes[1][k]**2*inv.y+axes[2][k]**2*inv.z;
      this.inertiaAudit[name]={requestedMass:mass,requestedInertia:inertia,principalInverseInertia:inv,
        inertiaRotation:rotation,localInverseInertiaDiagonal:localInverse,actualMass:1/motion.GetInverseMass()};
    }
  }
  private addVisual(id:string,body:string,shape:Shape,offset:Vec3,rotation:Quat,color:number,physical:J.Shape,visualShape?:Shape,visualOffset?:Vec3) {
    this.visuals.push({id,body,shape,offset,rotation,color,visualShape,visualOffset});
    this.partsToQuery.push({id,body,shape:physical,offset,rotation,radius:shape.kind==='capsule'?shape.halfHeight+shape.radius:Math.hypot(shape.half.x,shape.half.y,shape.half.z)});
  }
  private constraint(settings:J.TwoBodyConstraintSettings,a:string,b:string) {
    const bi=this.system.GetBodyInterface();
    const con=bi.CreateConstraint(settings,this.id(a),this.id(b));
    con.AddRef(); this.constraints.push(con); this.system.AddConstraint(con); this.j.destroy(settings);
    return con;
  }
  private spring(motor:J.MotorSettings,stiffness:number,damping:number,limit:number,torque=false) {
    const spring=motor.mSpringSettings;
    spring.mMode=this.j.ESpringMode_StiffnessAndDamping; spring.mStiffness=stiffness; spring.mDamping=damping;
    motor.mSpringSettings=spring;
    if (torque) { motor.mMinTorqueLimit=-limit; motor.mMaxTorqueLimit=limit; }
    else { motor.mMinForceLimit=-limit; motor.mMaxForceLimit=limit; }
  }
  reset(pattern:number,caseId:CaseId) {
    this.dispose();
    const j=this.j;
    this.bodies.clear(); this.ids.clear(); this.shapes=[]; this.constraints=[]; this.hinges=[];
    this.visuals=[]; this.partsToQuery=[]; this.inertiaAudit={}; this.radiusAudit={};
    this.elapsed=0; this.stepCount=0; this.history=[]; this.previousTips=[]; this.tripTime=0; this.stopped=false;
    this.hasCraneContact=false; this.forceAudit={momentumRate:0,sliderForce:0,gravityForce:0,dampingForce:0,residual:0};
    this.frictionScale=pattern===3?.9:pattern===4?1.1:1;
    this.gx=caseId==='C'?.245:0; this.gz=caseId==='C'?.006:0;
    this.baseY=caseId==='C'?.565:c.headStart; this.targetY=this.baseY; this.targetVelocity=0;
    this.cmd={x:0,z:0,y:'hold',left:c.openAngle,right:c.openAngle,strength:1};
    this.v=new j.Vec3(); this.rv=new j.RVec3(); this.q=new j.Quat(0,0,0,1); this.matrix=new j.RMat44();
    const layers=new j.ObjectLayerPairFilterTable(5);
    // 0 static, 1 box, 2 claws, 3 head, 4 gantry.
    for (const [a,b] of [[0,1],[0,2],[1,2],[1,3]]) layers.EnableCollision(a,b);
    const bp=new j.BroadPhaseLayerInterfaceTable(5,2), fixedLayer=new j.BroadPhaseLayer(0), moving=new j.BroadPhaseLayer(1);
    bp.MapObjectToBroadPhaseLayer(0,fixedLayer);
    for (let i=1;i<5;i++) bp.MapObjectToBroadPhaseLayer(i,moving);
    j.destroy(fixedLayer); j.destroy(moving);
    const bpFilter=new j.ObjectVsBroadPhaseLayerFilterTable(bp,2,layers,5);
    const settings=new j.JoltSettings(); settings.mMaxWorkerThreads=0; settings.mMaxBodies=64;
    settings.mMaxBodyPairs=256; settings.mMaxContactConstraints=256;
    settings.mBroadPhaseLayerInterface=bp; settings.mObjectLayerPairFilter=layers; settings.mObjectVsBroadPhaseLayerFilter=bpFilter;
    this.iface=new j.JoltInterface(settings); j.destroy(settings); // interface owns the three filters
    this.system=this.iface.GetPhysicsSystem();
    const gravity=new j.Vec3(0,c.gravity,0); this.system.SetGravity(gravity); j.destroy(gravity);
    if (this.settings.stage==='B') {
      const p=new j.PhysicsSettings();
      p.mPenetrationSlop=this.settings.penetrationSlop!; p.mSpeculativeContactDistance=this.settings.speculativeDistance!;
      p.mNumVelocitySteps=this.settings.velocitySteps!; p.mNumPositionSteps=this.settings.positionSteps!;
      p.mBaumgarte=this.settings.baumgarte!; p.mMinVelocityForRestitution=this.settings.restitutionVelocity!;
      p.mPointVelocitySleepThreshold=this.settings.sleepThreshold!; this.system.SetPhysicsSettings(p); j.destroy(p);
    }
    this.installQueries();
    const fixed=(id:string,s:Shape,pos:Vec3,rot:Quat,fr:number,re:number)=>{
      const sh=this.makeShape(id,s); this.addBody(id,sh,pos,rot,j.EMotionType_Static,0,fr,re);
      this.addVisual(id,id,s,zero,identity,id==='floor'?0x34465a:id==='silicone'?0x4dd0b2:0x9fbcd3,sh);
    };
    fixed('floor',box(.5,.01,.5),{x:0,y:-.01,z:0},identity,.5,.02);
    const bar:Shape={kind:'capsule',halfHeight:c.barLength/2-c.barRadius,radius:c.barRadius};
    fixed('silicone',bar,{x:0,y:c.barY,z:c.barZ},axisAngle('z',Math.PI/2),c.friction.silicone,c.restitution.bar);
    fixed('smooth',bar,{x:0,y:c.barY,z:-c.barZ},axisAngle('z',Math.PI/2),c.friction.smooth,c.restitution.bar);
    const sign=pattern===1?1:pattern===2?-1:0, h=c.boxHalf;
    const boxShape=box(h.x,h.y,h.z,c.boxRadius), rawBox=this.makeShape('box',boxShape), boxCom=this.offsetShape(rawBox,c.boxCom);
    const mass=c.boxMass*(pattern===3?1.2:pattern===4?.8:1);
    this.addBody('box',boxCom,{x:sign*.003,y:c.barY+c.barRadius+h.y+.001,z:sign*.003},
      axisAngle('y',(caseId==='C'?55*Math.PI/180:0)+sign*Math.PI/60),j.EMotionType_Dynamic,1,c.friction.box,c.restitution.box,mass,
      {x:mass*(h.y*h.y+h.z*h.z)/3,y:mass*(h.x*h.x+h.z*h.z)/3,z:mass*(h.x*h.x+h.y*h.y)/3});
    this.addVisual('box','box',boxShape,zero,identity,0xffae48,rawBox);
    const gantry=this.own(new j.EmptyShape());
    this.addBody('gantry',gantry,{x:this.gx,y:this.baseY,z:this.gz},identity,j.EMotionType_Kinematic,4,0,0);
    this.visuals.push({id:'gantry',body:'gantry',shape:box(.1,.008,.025,.002),offset:{x:0,y:.035,z:0},rotation:identity,color:0x52708c});
    const headShape=box(.07,.012,.025,.002), head=this.makeShape('head',headShape);
    this.addBody('head',head,{x:this.gx,y:this.baseY,z:this.gz},identity,j.EMotionType_Dynamic,3,.3,0,c.headMass,{x:.003,y:.003,z:.003});
    this.addVisual('head','head',headShape,zero,identity,0x6885a4,head);
    const ss=new j.SliderConstraintSettings(); ss.mSpace=j.EConstraintSpace_WorldSpace;
    const center={x:this.gx,y:this.baseY,z:this.gz};
    ss.mPoint1=this.setR(center); ss.mPoint2=this.setR(center);
    ss.mSliderAxis1=this.setV({x:0,y:1,z:0}); ss.mSliderAxis2=this.setV({x:0,y:1,z:0});
    ss.mNormalAxis1=this.setV({x:1,y:0,z:0}); ss.mNormalAxis2=this.setV({x:1,y:0,z:0});
    ss.mLimitsMin=-.3; ss.mLimitsMax=.02;
    const slideMotor=ss.mMotorSettings; this.spring(slideMotor,1600,65,50); ss.mMotorSettings=slideMotor;
    this.slide=j.castObject(this.constraint(ss,'gantry','head'),j.SliderConstraint);
    this.slide.SetMotorState(j.EMotorState_PositionAndVelocity);
    for (const side of [-1,1]) this.makeArm(side);
    this.data={stepMs:0,penetration:false,tipCrossing:false,frictionPairs:{},contactAudit:[],maxDepth:0,jointDev:0,
      flyaway:false,forceY:0,filteredForceY:0,forceMagnitude:0,maxForce:0,contactForce:zero,normalImpulse:0,
      friction:null,contacts:0,box:this.pose('box'),velocity:zero,angularSpeed:0,headY:this.baseY,commandedY:this.baseY,stopped:false};
  }
  private makeArm(side:number) {
    const j=this.j, id=side<0?'left':'right', s=-side, angle=side*c.openAngle;
    const upper=box(.008,.07,.01,.002), fore=box(.004,.03,.01,.002), blade=box(.015,.001,.012,.001);
    const thick=this.settings.thickness===5?box(.015,.0025,.012,.0012):blade;
    const bladeRot=axisAngle('z',s*Math.PI/6), shift=rotate({x:0,y:this.settings.thickness===5?.0015:0,z:0},bladeRot);
    const defs=[{id:id+'-upper',shape:upper,offset:{x:0,y:-.07,z:0},rotation:identity,color:0x8098b0},
      {id:id+'-fore',shape:fore,offset:{x:0,y:-.16,z:0},rotation:identity,color:0x8098b0},
      {id:id+'-blade',shape:thick,offset:plus({x:s*.012,y:-.19,z:0},shift),rotation:bladeRot,color:0xc6d6e4}];
    const compound=new j.StaticCompoundShapeSettings();
    for (const d of defs) {
      const sh=this.makeShape(d.id,d.shape);
      compound.AddShapeShape(this.setV(d.offset),this.setQ(d.rotation),sh,0);
      this.addVisual(d.id,id,d.shape,d.offset,d.rotation,d.color,sh,d.id.endsWith('blade')?blade:undefined,
        d.id.endsWith('blade')?{x:-shift.x,y:-shift.y,z:-shift.z}:undefined);
    }
    const result=compound.Create();
    if (!result.IsValid()) { const msg=result.GetError().c_str(); result.Clear(); j.destroy(compound); throw new Error('Jolt compound: '+msg); }
    const raw=this.own(result.Get()); result.Clear(); j.destroy(compound);
    const armShape=this.offsetShape(raw,{x:0,y:-.1,z:0});
    const m=this.settings.armMass, iz=m*c.armLength*c.armLength/3+this.settings.armature;
    const inertia={x:iz,y:this.settings.stage==='B'?Math.max(iz/4,.00002)+this.settings.armature:.00002,z:iz};
    this.addBody(id,armShape,{x:this.gx+side*c.pivot,y:this.baseY,z:this.gz},axisAngle('z',angle),j.EMotionType_Dynamic,2,c.friction.claw,0,m,inertia);
    const hs=new j.HingeConstraintSettings(); hs.mSpace=j.EConstraintSpace_WorldSpace;
    const pivot={x:this.gx+side*c.pivot,y:this.baseY,z:this.gz};
    hs.mPoint1=this.setR(pivot); hs.mPoint2=this.setR(pivot);
    hs.mHingeAxis1=this.setV({x:0,y:0,z:1}); hs.mHingeAxis2=this.setV({x:0,y:0,z:1});
    // World-space reference normals set the initial hinge angle to +/- openAngle.
    hs.mNormalAxis1=this.setV({x:1,y:0,z:0}); hs.mNormalAxis2=this.setV(rotate({x:1,y:0,z:0},axisAngle('z',angle)));
    hs.mLimitsMin=side<0?-c.openAngle:0; hs.mLimitsMax=side<0?0:c.openAngle;
    if (this.settings.stage==='B') {
      hs.mNumVelocityStepsOverride=this.settings.jointVelocitySteps!;
      hs.mNumPositionStepsOverride=this.settings.jointPositionSteps!;
    }
    const omega=2*Math.PI*c.motorHz, hingeMotor=hs.mMotorSettings;
    this.spring(hingeMotor,iz*omega*omega,2*iz*omega,c.torque,true); hs.mMotorSettings=hingeMotor;
    const hinge=j.castObject(this.constraint(hs,'head',id),j.HingeConstraint);
    hinge.SetMotorState(j.EMotorState_Position); hinge.SetTargetAngle(angle); this.hinges.push(hinge);
  }
  private installQueries() {
    const j=this.j;
    this.querySettings=new j.CollideShapeSettings(); this.querySettings.mMaxSeparationDistance=.05;
    this.collector=new j.CollideShapeAllHitCollisionCollector();
    this.bodyFilter=new j.BodyFilterJS();
    this.bodyFilter.ShouldCollide=(ptr:number)=>j.wrapPointer(ptr,j.BodyID).GetIndexAndSequenceNumber()===this.queryTarget;
    this.bodyFilter.ShouldCollideLocked=()=>true;
    this.bpFilter=new j.BroadPhaseLayerFilter(); this.layerFilter=new j.ObjectLayerFilter(); this.shapeFilter=new j.ShapeFilter();
    this.listener=new j.ContactListenerJS();
    this.listener.OnContactValidate=()=>j.ValidateResult_AcceptAllContactsForThisBodyPair;
    const contact=(p1:number,p2:number,_pm:number,ps:number)=>{
      const b1=j.wrapPointer(p1,j.Body), b2=j.wrapPointer(p2,j.Body);
      const a=this.ids.get(b1.GetID().GetIndexAndSequenceNumber()), b=this.ids.get(b2.GetID().GetIndexAndSequenceNumber());
      if (!a || !b) return;
      const settings=j.wrapPointer(ps,j.ContactSettings);
      const friction=this.pairFriction(a,b);
      settings.mCombinedFriction=friction; settings.mCombinedRestitution=(this.restitution(a)+this.restitution(b))*.5;
      this.contactPairs.add([a,b].sort().join(' / '));
      const crane=(id:string)=>id==='head'||id==='left'||id==='right';
      if (crane(a)!==crane(b)) this.hasCraneContact=true;
    };
    this.listener.OnContactAdded=contact; this.listener.OnContactPersisted=contact;
    this.listener.OnContactRemoved=()=>{};
    this.system.SetContactListener(this.listener);
  }
  private currentDt=1/120;
  private craneMomentum() {
    const headY=this.bodies.get('head')!.GetLinearVelocity().GetY();
    const armsY=this.settings.armMass*(this.bodies.get('left')!.GetLinearVelocity().GetY()+
      this.bodies.get('right')!.GetLinearVelocity().GetY());
    return {total:c.headMass*headY+armsY,arms:armsY};
  }
  private restitution(id:string) {
    return id==='box'?c.restitution.box:id==='silicone'||id==='smooth'||id==='floor'?c.restitution.bar:0;
  }
  private pairFriction(a:string,b:string) {
    const has=(v:string)=>a===v||b===v;
    if (has('silicone')) return c.friction.silicone*this.frictionScale;
    if (has('smooth')) return (has('box')?c.friction.smooth:Math.min(c.friction.smooth,c.friction.claw))*this.frictionScale;
    if (has('left')||has('right')) return c.friction.claw*this.frictionScale;
    if (has('floor')&&has('box')) return (.5+c.friction.box)*.5*this.frictionScale;
    if (has('head')&&has('box')) return (.3+c.friction.box)*.5*this.frictionScale;
    return c.friction.box*this.frictionScale;
  }
  private queryPair(part:Part,target:string,pose:Pose,other:Pose,targetRadius:number):ContactDistanceSample|null {
    const center=transform(pose,part.offset), rotation=mul(pose.rotation,part.rotation);
    if (Math.hypot(center.x-other.position.x,center.y-other.position.y,center.z-other.position.z)>part.radius+targetRadius+.05) return null;
    const j=this.j, col=this.collector!;
    this.queryTarget=this.id(target).GetIndexAndSequenceNumber(); col.Reset();
    const transformCOM=this.matrix.sRotationTranslation(this.setQ(rotation),this.setR(center));
    this.system.GetNarrowPhaseQuery().CollideShape(part.shape,this.setV({x:1,y:1,z:1}),transformCOM,
      this.querySettings!,this.setR(zero),col,this.bpFilter!,this.layerFilter!,this.bodyFilter!,this.shapeFilter!);
    if (!col.HadHit()) return null;
    let hit=col.mHits.at(0);
    for (let i=1;i<col.mHits.size();i++) if (col.mHits.at(i).mPenetrationDepth>hit.mPenetrationDepth) hit=col.mHits.at(i);
    const axis=vec(hit.mPenetrationAxis), length=Math.hypot(axis.x,axis.y,axis.z)||1;
    return {pair:[part.id,target].sort().join(' / '),step:this.stepCount,timeSec:this.elapsed,
      contactDist:null,solverContactDist:null,currentDist:-hit.mPenetrationDepth,
      normal:{x:axis.x/length,y:axis.y/length,z:axis.z/length},solverPoint:null,currentPoint:vec(hit.mContactPointOn1)};
  }
  command(command:CraneCommand,_dt:number) { this.cmd=command; }
  step(dt:number) {
    const j=this.j, bi=this.system.GetBodyInterface(); this.currentDt=dt;
    const dx=this.cmd.x-this.gx,dz=this.cmd.z-this.gz,d=Math.hypot(dx,dz),scale=d?Math.min(1,c.gantrySpeed*dt/d):0;
    this.gx+=dx*scale; this.gz+=dz*scale;
    bi.MoveKinematic(this.id('gantry'),this.setR({x:this.gx,y:this.baseY,z:this.gz}),this.setQ(identity),dt);
    if (this.cmd.y!=='down') { this.stopped=false; this.tripTime=0; }
    const desired=this.cmd.y==='down'&&!this.stopped?-c.descendSpeed:this.cmd.y==='up'?c.liftSpeed:0;
    this.targetVelocity+=Math.max(-.5*dt,Math.min(.5*dt,desired-this.targetVelocity));
    const lower=this.cmd.targetY??.34;
    this.targetY=Math.max(lower,Math.min(this.baseY,this.targetY+this.targetVelocity*dt));
    if (this.targetY<=lower||this.targetY>=this.baseY) this.targetVelocity=0;
    const motor=this.slide.GetMotorSettings(), limit=this.cmd.y==='down'&&!this.stopped?c.force[this.cmd.strength]:50;
    motor.mMinForceLimit=-limit; motor.mMaxForceLimit=limit;
    this.slide.SetTargetPosition(this.targetY-this.baseY); this.slide.SetTargetVelocity(this.targetVelocity);
    this.hinges[0].SetTargetAngle(-this.cmd.left); this.hinges[1].SetTargetAngle(this.cmd.right);
    if (this.cmd.y!=='hold'||this.cmd.left!==c.openAngle||this.cmd.right!==c.openAngle || d>0) {
      for (const id of ['box','head','left','right']) bi.ActivateBody(this.id(id));
    }
    this.contactPairs.clear(); this.hasCraneContact=false;
    const momentumBefore=this.craneMomentum();
    const start=performance.now(); this.iface!.Step(dt,1); const stepMs=performance.now()-start;
    const momentumAfter=this.craneMomentum();
    const momentumRate=(momentumAfter.total-momentumBefore.total)/dt;
    // Positive lambda acts on body 2 (head) along the slider's +Y axis.
    const sliderForce=(this.slide.GetTotalLambdaMotor()+this.slide.GetTotalLambdaPositionLimits())/dt;
    const gravityForce=2*this.settings.armMass*c.gravity;
    // Jolt applies linear damping to the arms at 0.05/s. The head has no damping.
    const dampingForce=-.05*momentumBefore.arms;
    const residual=momentumRate-sliderForce-gravityForce-dampingForce;
    this.forceAudit={momentumRate,sliderForce,gravityForce,dampingForce,residual};
    const forceY=this.hasCraneContact?Math.max(0,residual):0;
    this.stepCount++; this.elapsed+=dt;
    const headY=this.pose('head').position.y;
    this.history.push(forceY);
    const windowLen=Math.max(3,Math.round(.042/dt)|1);
    if (this.history.length>windowLen) this.history.splice(0,this.history.length-windowLen);
    const sorted=[...this.history].sort((a,b)=>a-b), median=sorted[Math.floor(sorted.length/2)]??0;
    if (this.cmd.y==='down') {
      this.tripTime=median>=c.trip[this.cmd.strength]||headY-this.targetY>=c.lag[this.cmd.strength]?this.tripTime+dt:0;
      if (this.tripTime>=.04&&!this.stopped) { this.stopped=true; this.targetY=headY; this.targetVelocity=0; }
    }
    const boxPose=this.pose('box'), headPose=this.pose('head');
    const velocity=vec(this.bodies.get('box')!.GetLinearVelocity()), av=vec(this.bodies.get('box')!.GetAngularVelocity());
    const angularSpeed=Math.hypot(av.x,av.y,av.z);
    let jointDev=0, tipCrossing=false;
    const tips=['left','right'].map((id,i)=>{
      const p=this.pose(id), side=i===0?-1:1;
      const anchor=transform(headPose,{x:side*c.pivot,y:0,z:0});
      jointDev=Math.max(jointDev,Math.hypot(...Object.values(minus(anchor,p.position))));
      const tip=transform(p,{x:i===0?.026:-.026,y:-.19,z:0}), prev=this.previousTips[i];
      if (prev&&(crossesBox(local(prev,boxPose),local(tip,boxPose),c.boxHalf)||crossesBar(prev,tip,c.barZ)||crossesBar(prev,tip,-c.barZ))) tipCrossing=true;
      return tip;
    });
    this.previousTips=tips;
    const audit:ContactDistanceSample[]=[], poses=this.poses();
    const targetRadius=(id:string)=>this.partsToQuery.find(p=>p.id===id)?.radius??0;
    const query=(partId:string,target:string)=>{
      const part=this.partsToQuery.find(p=>p.id===partId)!;
      const sample=this.queryPair(part,target,poses[part.body],poses[target],targetRadius(target));
      if (sample) audit.push(sample);
    };
    for (const target of ['floor','silicone','smooth','head']) query('box',target);
    for (const part of ['left-upper','left-fore','left-blade','right-upper','right-fore','right-blade'])
      for (const target of ['box','silicone','smooth']) query(part,target);
    const maxDepth=Math.max(0,...audit.map(s=>-(s.currentDist??0)));
    const frictionPairs:Record<string,number>={};
    for (const pair of this.contactPairs) {
      const [a,b]=pair.split(' / ');
      if ((a==='box'||b==='box')&&(a==='left'||a==='right'||b==='left'||b==='right')) frictionPairs['box/claw']=this.pairFriction(a,b);
      if ((a==='box'||b==='box')&&(a==='silicone'||b==='silicone')) frictionPairs['box/silicone']=this.pairFriction(a,b);
      if ((a==='box'||b==='box')&&(a==='smooth'||b==='smooth')) frictionPairs['box/smooth']=this.pairFriction(a,b);
      if ((a==='left'||a==='right'||b==='left'||b==='right')&&(a==='silicone'||b==='silicone')) frictionPairs['claw/silicone']=this.pairFriction(a,b);
      if ((a==='left'||a==='right'||b==='left'||b==='right')&&(a==='smooth'||b==='smooth')) frictionPairs['claw/smooth']=this.pairFriction(a,b);
    }
    this.data={stepMs,penetration:maxDepth>.003,tipCrossing,frictionPairs,contactAudit:audit,maxDepth,jointDev,
      flyaway:Math.hypot(velocity.x,velocity.y,velocity.z)>2||angularSpeed>25,
      forceY,filteredForceY:median,forceMagnitude:forceY,maxForce:forceY,contactForce:{x:0,y:forceY,z:0},normalImpulse:forceY*dt,
      friction:Object.values(frictionPairs)[0]??null,contacts:this.contactPairs.size,box:boxPose,velocity,angularSpeed,
      headY,commandedY:this.targetY,stopped:this.stopped};
  }
  poses() { return Object.fromEntries([...this.bodies.keys()].map(id=>[id,this.pose(id)])); }
  parts() { return this.visuals; }
  measure() { return this.data; }
  parameters() {
    const p=this.system.GetPhysicsSettings();
    const motor=this.slide.GetMotorSettings(), spring=motor.mSpringSettings;
    const values={dt:this.currentDt,lengthUnit:1,numSolverIterations:p.mNumVelocitySteps,positionSteps:p.mNumPositionSteps,
      penetrationSlop:p.mPenetrationSlop,speculativeDistance:p.mSpeculativeContactDistance,baumgarte:p.mBaumgarte,
      armMass:this.settings.armMass,armature:this.settings.armature,thicknessMm:this.settings.thickness,
      sliderSpringMode:spring.mMode,sliderStiffness:spring.mStiffness,sliderDamping:spring.mDamping,
      sliderPosition:this.slide.GetCurrentPosition(),sliderTarget:this.slide.GetTargetPosition(),
      sliderVelocityTarget:this.slide.GetTargetVelocity(),sliderLambda:this.slide.GetTotalLambdaMotor(),
      hingeAngles:JSON.stringify(this.hinges.map(h=>h.GetCurrentAngle())),hingeTargets:JSON.stringify(this.hinges.map(h=>h.GetTargetAngle())),
      sliderForceLimit:motor.mMaxForceLimit,targetVelocity:this.targetVelocity,tripTime:this.tripTime,
      sliderLimitLambda:this.slide.GetTotalLambdaPositionLimits(),...this.forceAudit,
      hasCraneContact:String(this.hasCraneContact),
      heapBytes:this.j.HEAPU8.buffer.byteLength,forceMeasurement:'Post-step Y momentum balance with slider motor and limit impulses'};
    return values; // GetPhysicsSettings returns a borrowed const reference.
  }
  auditInfo() {
    return {versions:joltVersions,flavor:'single-thread wasm, SIMD off',inertia:this.inertiaAudit,
      convexRadius:this.radiusAudit,heapBytes:this.j.HEAPU8.buffer.byteLength,
      freeBytes:this.iface?this.j.JoltInterface.prototype.sGetFreeMemory():null,
      contactMeasurement:'NarrowPhaseQuery.CollideShape, currentDist = -mPenetrationDepth; cached and solver distances unavailable',
      forceMeasurement:'Post-step crane Y momentum balance minus slider motor/limit impulses, gravity and approximate linear damping; aggregate contact force only',
      friction:'ContactListenerJS mCombinedFriction, Rapier combine rules; restitution Average'};
  }
  dispose() {
    const j=this.j;
    if (!this.iface) return;
    for (const con of this.constraints) { this.system.RemoveConstraint(con); con.Release(); }
    this.constraints=[]; this.hinges=[];
    const bi=this.system.GetBodyInterface();
    for (const body of this.bodies.values()) { const id=body.GetID(); bi.RemoveBody(id); bi.DestroyBody(id); }
    this.bodies.clear(); this.ids.clear();
    if (this.listener) { this.system.SetContactListener(null as unknown as J.ContactListener); j.destroy(this.listener); this.listener=undefined; }
    for (const obj of [this.collector,this.bodyFilter,this.bpFilter,this.layerFilter,this.shapeFilter,this.querySettings]) if (obj) j.destroy(obj);
    this.collector=undefined; this.bodyFilter=undefined; this.querySettings=undefined;
    this.bpFilter=undefined; this.layerFilter=undefined; this.shapeFilter=undefined;
    for (const shape of this.shapes) shape.Release(); this.shapes=[];
    j.destroy(this.v); j.destroy(this.rv); j.destroy(this.q); j.destroy(this.matrix);
    j.destroy(this.iface); this.iface=undefined;
  }
}
