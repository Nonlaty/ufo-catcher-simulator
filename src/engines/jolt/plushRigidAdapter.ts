import type J from 'jolt-physics/wasm';
import { axisAngle, identity, type Pose, type Quat, type Shape, type Vec3, type VisualPart, zero } from '../../config/commonParams';
import { plush as p, type Cap, type PlushCount } from '../../config/plushParams';
import { plushPatterns, type PlushCommand } from '../../config/plushScenarios';
import type { PlushAdapter, PlushStepMetrics } from '../../core/types';
import type { JoltModule } from './joltLoader';

const add=(a:Vec3,b:Vec3):Vec3=>({x:a.x+b.x,y:a.y+b.y,z:a.z+b.z});
const sub=(a:Vec3,b:Vec3):Vec3=>({x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});
const scale=(a:Vec3,s:number):Vec3=>({x:a.x*s,y:a.y*s,z:a.z*s});
const dot=(a:Vec3,b:Vec3)=>a.x*b.x+a.y*b.y+a.z*b.z;
const mul=(a:Quat,b:Quat):Quat=>({x:a.w*b.x+a.x*b.w+a.y*b.z-a.z*b.y,
  y:a.w*b.y-a.x*b.z+a.y*b.w+a.z*b.x,z:a.w*b.z+a.x*b.y-a.y*b.x+a.z*b.w,
  w:a.w*b.w-a.x*b.x-a.y*b.y-a.z*b.z});
const rotate=(v:Vec3,q:Quat):Vec3=>{const r=mul(mul(q,{...v,w:0}),{x:-q.x,y:-q.y,z:-q.z,w:q.w});return {x:r.x,y:r.y,z:r.z};};
const vector=(v:J.Vec3|J.RVec3):Vec3=>({x:v.GetX(),y:v.GetY(),z:v.GetZ()});
const quaternion=(q:J.Quat):Quat=>({x:q.GetX(),y:q.GetY(),z:q.GetZ(),w:q.GetW()});
const box=(x:number,y:number,z:number,radius=0):Shape=>({kind:'box',half:{x,y,z},radius});
const radial=(a:number):Vec3=>({x:Math.cos(a),y:0,z:Math.sin(a)});
interface Pad { id:string; core:string; direction:Vec3; joint:J.SliderConstraint }
interface Hinge { joint:J.HingeConstraint; pivot:Vec3 }
interface SoftJoint { joint:J.SwingTwistConstraint; a:string; b:string; localA:Vec3; localB:Vec3; cone:number; twist:number; lever:number }

// Each adapter owns its world. Borrowed Jolt getters are never destroyed.
export class PlushRigidAdapter implements PlushAdapter {
  private iface?:J.JoltInterface;
  private system!:J.PhysicsSystem;
  private bodies=new Map<string,J.Body>();
  private ids=new Map<number,string>();
  private shapes:J.Shape[]=[];
  private constraints:J.TwoBodyConstraint[]=[];
  private groups?:J.GroupFilterTable;
  private listener?:J.ContactListenerJS;
  private v?:J.Vec3; private rv?:J.RVec3; private q?:J.Quat;
  private visuals:VisualPart[]=[];
  private pads:Pad[]=[];
  private hinges:Hinge[]=[];
  private softJoints:SoftJoint[]=[];
  private restPads:number[]=[];
  private restJoints:Quat[]=[];
  private slide!:J.SliderConstraint;
  private masses=new Map<string,number>();
  private inertia:Record<string,unknown>={};
  private radii:Record<string,number>={};
  private contacts=new Set<string>();
  private clawContact=false;
  private anyClawContact=false;
  private cap:Cap;
  private azimuth:number;
  private count:PlushCount=1;
  private gx=0; private gz=0; private targetY:number=p.headStart; private targetV=0;
  private tripTime=0; private stopped=false; private history:number[]=[];
  private commandValue:PlushCommand={x:0,z:0,y:'hold',open:true,torque:p.torque};
  private data!:PlushStepMetrics;
  private forceAudit={momentumRate:0,sliderForce:0,gravityForce:0,dampingForce:0,residual:0,hasContact:false};
  private maxResidual=0;
  private contactDepthMm=0;
  private initialContactDepthMm=0;
  private stepNumber=0;
  private pattern=0;

  constructor(private readonly j:JoltModule, cap:Cap='metal', azimuth=0) {
    this.cap=cap; this.azimuth=azimuth; this.reset(0,1,0);
  }
  private V(v:Vec3) { this.v!.Set(v.x,v.y,v.z); return this.v!; }
  private R(v:Vec3) { this.rv!.Set(v.x,v.y,v.z); return this.rv!; }
  private Q(q:Quat) { this.q!.Set(q.x,q.y,q.z,q.w); return this.q!; }
  private id(s:string) { return this.bodies.get(s)!.GetID(); }
  private pose(s:string):Pose { const b=this.bodies.get(s)!; return {position:vector(b.GetPosition()),rotation:quaternion(b.GetRotation())}; }
  private world(s:string, v:Vec3):Vec3 { const t=this.pose(s); return add(t.position,rotate(v,t.rotation)); }
  private own(s:J.Shape) { s.AddRef(); this.shapes.push(s); return s; }
  private shape(name:string,s:Shape):J.Shape {
    if (s.kind==='capsule') return this.own(new this.j.CapsuleShape(s.halfHeight,s.radius));
    const h=s.half, r=Math.min(s.radius,Math.min(h.x,h.y,h.z)*.5);
    if (s.radius) this.radii[name]=r;
    return this.own(new this.j.BoxShape(this.V(h),r));
  }
  private visual(id:string,body:string,shape:Shape,offset:Vec3,rotation:Quat,color:number) {
    this.visuals.push({id,body,shape,offset,rotation,color});
  }
  private body(id:string,shape:J.Shape,pos:Vec3,rot:Quat,motion:number,layer:number,mass=0,half?:Vec3,group=0,armature=0) {
    const j=this.j, s=new j.BodyCreationSettings(shape,this.R(pos),this.Q(rot),motion,layer);
    let inertia:Vec3|undefined;
    s.mFriction=.3; s.mRestitution=p.restitution;
    s.mEnhancedInternalEdgeRemoval=true;
    if (motion===j.EMotionType_Dynamic) {
      s.mMotionQuality=j.EMotionQuality_LinearCast; s.mLinearDamping=.05; s.mAngularDamping=.05;
    }
    if (id==='head') { s.mGravityFactor=0; s.mLinearDamping=0; s.mAngularDamping=0; }
    if (group) {
      const cg=new j.CollisionGroup(this.groups!,group,0);
      s.mCollisionGroup=cg; j.destroy(cg);
    }
    if (mass && half) {
      const props=new j.MassProperties(), matrix=new j.Mat44(), m=matrix.sIdentity();
      // Uniform box inertia, with a bounded principal-axis ratio for small components.
      const raw=[mass*(half.y**2+half.z**2)/3,mass*(half.x**2+half.z**2)/3,mass*(half.x**2+half.y**2)/3];
      const floor=Math.max(...raw)/4;
      inertia={x:Math.max(raw[0],floor)+armature,y:Math.max(raw[1],floor)+armature,z:Math.max(raw[2],floor)+armature};
      props.mMass=mass; m.SetDiagonal3(this.V(inertia)); props.mInertia=m;
      s.mOverrideMassProperties=j.EOverrideMassProperties_MassAndInertiaProvided; s.mMassPropertiesOverride=props;
      j.destroy(matrix); j.destroy(props);
    }
    const bi=this.system.GetBodyInterface(), b=bi.CreateBody(s); j.destroy(s);
    if (!b) throw new Error('Jolt body creation failed: '+id);
    this.bodies.set(id,b); this.ids.set(b.GetID().GetIndexAndSequenceNumber(),id);
    bi.AddBody(b.GetID(),motion===j.EMotionType_Static?j.EActivation_DontActivate:j.EActivation_Activate);
    if (mass && inertia) {
      this.masses.set(id,mass);
      const motionProps=b.GetMotionProperties();
      const inverse=vector(motionProps.GetInverseInertiaDiagonal());
      const actual=[inverse.x,inverse.y,inverse.z].map(n=>1/n).sort((a,b)=>a-b);
      const requested=[inertia.x,inertia.y,inertia.z].sort((a,b)=>a-b);
      this.inertia[id]={mass:1/motionProps.GetInverseMass(),requestedMass:mass,requestedInertia:inertia,inverseInertia:inverse,
        valid:actual.every((n,i)=>Number.isFinite(n)&&n>0&&Math.abs(n/requested[i]-1)<.02),
        inertiaRotation:quaternion(motionProps.GetInertiaRotation())};
    }
  }
  private constraint<T extends J.TwoBodyConstraint>(settings:J.TwoBodyConstraintSettings,a:string,b:string,cls: new (...args:any[])=>T):T {
    const j=this.j, con=this.system.GetBodyInterface().CreateConstraint(settings,this.id(a),this.id(b));
    con.AddRef(); this.constraints.push(con); this.system.AddConstraint(con); j.destroy(settings);
    return j.castObject(con,cls);
  }
  private spring(motor:J.MotorSettings,frequency:number,damping:number,limit:number,torque=false) {
    const s=motor.mSpringSettings;
    s.mMode=this.j.ESpringMode_FrequencyAndDamping; s.mFrequency=frequency; s.mDamping=damping; motor.mSpringSettings=s;
    if (torque) { motor.mMinTorqueLimit=-limit; motor.mMaxTorqueLimit=limit; }
    else { motor.mMinForceLimit=-limit; motor.mMaxForceLimit=limit; }
  }
  private trackSoft(joint:J.SwingTwistConstraint,a:string,b:string,anchor:Vec3,cone:number,twist:number,lever:number) {
    const local=(id:string)=>{
      const t=this.pose(id), q=t.rotation;
      return rotate(sub(anchor,t.position),{x:-q.x,y:-q.y,z:-q.z,w:q.w});
    };
    this.softJoints.push({joint,a,b,localA:local(a),localB:local(b),cone,twist,lever});
  }
  private fixed(id:string,s:Shape,pos:Vec3,color:number) {
    const sh=this.shape(id,s); this.body(id,sh,pos,identity,this.j.EMotionType_Static,0);
    this.visual(id,id,s,zero,identity,color);
  }
  reset(pattern:number,count:PlushCount,offsetX:number) {
    this.dispose(); this.pattern=pattern; this.count=count;
    this.visuals=[]; this.pads=[]; this.hinges=[]; this.softJoints=[]; this.inertia={}; this.radii={}; this.masses.clear();
    this.gx=offsetX; this.gz=0; this.targetY=p.headStart; this.targetV=0; this.tripTime=0; this.stopped=false;
    this.history=[]; this.maxResidual=0; this.contactDepthMm=0; this.initialContactDepthMm=0; this.stepNumber=0;
    this.restPads=[]; this.restJoints=[];
    this.commandValue={x:offsetX,z:0,y:'hold',open:true,torque:p.torque};
    const j=this.j;
    try {
      this.v=new j.Vec3(); this.rv=new j.RVec3(); this.q=new j.Quat(0,0,0,1);
      const layers=new j.ObjectLayerPairFilterTable(4);
      for (const [a,b] of [[0,1],[0,2],[1,1],[1,2],[2,2]]) layers.EnableCollision(a,b);
      const bp=new j.BroadPhaseLayerInterfaceTable(4,2), fixed=new j.BroadPhaseLayer(0), moving=new j.BroadPhaseLayer(1);
      bp.MapObjectToBroadPhaseLayer(0,fixed);
      for (let i=1;i<4;i++) bp.MapObjectToBroadPhaseLayer(i,moving);
      j.destroy(fixed); j.destroy(moving);
      const filter=new j.ObjectVsBroadPhaseLayerFilterTable(bp,2,layers,4), settings=new j.JoltSettings();
      settings.mMaxWorkerThreads=0; settings.mMaxBodies=256; settings.mMaxBodyPairs=2048; settings.mMaxContactConstraints=2048;
      settings.mBroadPhaseLayerInterface=bp; settings.mObjectLayerPairFilter=layers; settings.mObjectVsBroadPhaseLayerFilter=filter;
      this.iface=new j.JoltInterface(settings); j.destroy(settings);
      this.system=this.iface.GetPhysicsSystem(); this.system.SetGravity(this.V({x:0,y:p.gravity,z:0}));
      const tuning=new j.PhysicsSettings();
      tuning.mPenetrationSlop=.0005; tuning.mSpeculativeContactDistance=.002; tuning.mNumVelocitySteps=14;
      tuning.mNumPositionSteps=4; tuning.mBaumgarte=.15; tuning.mPointVelocitySleepThreshold=.005;
      tuning.mMinVelocityForRestitution=.8; this.system.SetPhysicsSettings(tuning); j.destroy(tuning);
      // Equal subgroups within the same group never collide. Different plush group IDs still collide.
      this.groups=new j.GroupFilterTable(1); this.groups.AddRef();
      this.installListener();
      this.fixed('floor',box(.35,.01,.5),{x:.25,y:-.01,z:0},0x506579);
      this.fixed('pit',box(.3,.01,.5),{x:-.4,y:p.pitY-.01,z:0},0x324456);
      this.fixed('shield',box(p.shieldThickness/2,.05,.5,.001),
        {x:p.shieldX,y:p.shieldHeight-.05,z:0},0x9cdef5);
      for (let n=0;n<count;n++) this.makePlush(n,offsetX,pattern);
      this.makeCrane();
      this.data=this.sample(0,0);
    } catch (e) { this.dispose(); throw e; }
  }
  private makePlush(n:number,offsetX:number,pattern:number) {
    const j=this.j, pat=plushPatterns[pattern], prefix='plush'+n+'-', group=n+1;
    const origin={x:offsetX+pat.offset+(n===1?.025:n===2?-.025:0),y:n*.075+.001,z:pat.offset};
    const rot=axisAngle('y',pat.yaw+(n===1?.35:n===2?-.3:0));
    const world=(v:Vec3)=>add(origin,rotate(v,rot));
    const make=(name:string,s:Shape,center:Vec3,mass:number,color:number,localRotation:Quat=identity) => {
      const id=prefix+name, sh=this.shape(id,s);
      const half=s.kind==='box'?s.half:{x:s.radius,y:s.halfHeight+s.radius,z:s.radius};
      this.body(id,sh,world(center),mul(rot,localRotation),j.EMotionType_Dynamic,1,mass*pat.mass,half,group);
      this.visual(id,id,s,zero,identity,color); return id;
    };
    const core=make('core',box(p.coreHalf.x,p.coreHalf.y,p.coreHalf.z,.015),p.headCenter,p.coreMass,0xf1a86c);
    for (let i=0;i<4;i++) {
      const angle=i*Math.PI/2, dir=radial(angle), r=i%2===0?.026:.020;
      // Pad local X points radially outward, local Z runs tangentially.
      const localRot=axisAngle('y',-angle), center=add(p.headCenter,scale(dir,r));
      const id=prefix+'pad'+i, shape=box(p.padHalf.x,p.padHalf.y,p.padHalf.z,.010);
      const sh=this.shape(id,shape), worldRot=mul(rot,localRot), worldDir=rotate(dir,rot), point=world(center);
      this.body(id,sh,point,worldRot,j.EMotionType_Dynamic,1,p.padMass*pat.mass,shape.kind==='box'?shape.half:p.padHalf,group);
      this.visual(id,id,shape,zero,identity,0xffc18a);
      const s=new j.SliderConstraintSettings(); s.mSpace=j.EConstraintSpace_WorldSpace; s.mAutoDetectPoint=false;
      s.mPoint1=this.R(point); s.mPoint2=this.R(point);
      s.mSliderAxis1=this.V(scale(worldDir,-1)); s.mSliderAxis2=this.V(scale(worldDir,-1));
      s.mNormalAxis1=this.V({x:0,y:1,z:0}); s.mNormalAxis2=this.V({x:0,y:1,z:0});
      // Positive slider displacement follows the inward-facing axis.
      s.mLimitsMin=0; s.mLimitsMax=p.stroke;
      s.mNumVelocityStepsOverride=24; s.mNumPositionStepsOverride=8;
      const motor=s.mMotorSettings; this.spring(motor,p.padHz,p.padDamping,100); s.mMotorSettings=motor;
      const joint=this.constraint(s,core,id,j.SliderConstraint);
      joint.SetMotorState(j.EMotorState_Position); joint.SetTargetPosition(0);
      this.pads.push({id,core,direction:dir,joint});
    }
    const torso=make('torso',box(p.torsoHalf.x,p.torsoHalf.y,p.torsoHalf.z,.012),p.torsoCenter,p.torsoMass,0xf0a56d);
    const neck=new j.SwingTwistConstraintSettings(), neckPoint=world({x:0,y:.028,z:-.002});
    neck.mSpace=j.EConstraintSpace_WorldSpace; neck.mPosition1=this.R(neckPoint); neck.mPosition2=this.R(neckPoint);
    const neckAxis=rotate({x:0,y:0,z:1},rot), neckPlane=rotate({x:1,y:0,z:0},rot);
    neck.mTwistAxis1=this.V(neckAxis); neck.mTwistAxis2=this.V(neckAxis);
    neck.mPlaneAxis1=this.V(neckPlane); neck.mPlaneAxis2=this.V(neckPlane);
    neck.mNormalHalfConeAngle=.30; neck.mPlaneHalfConeAngle=.30; neck.mTwistMinAngle=-.20; neck.mTwistMaxAngle=.20;
    const ns=neck.mSwingMotorSettings, nt=neck.mTwistMotorSettings;
    this.spring(ns,8,.7,.01,true); this.spring(nt,8,.7,.01,true);
    neck.mSwingMotorSettings=ns; neck.mTwistMotorSettings=nt;
    const nj=this.constraint(neck,torso,core,j.SwingTwistConstraint);
    nj.SetSwingMotorState(j.EMotorState_Position); nj.SetTwistMotorState(j.EMotorState_Position);
    this.trackSoft(nj,torso,core,neckPoint,.30,.20,.025);
    const limbs=[
      {name:'armL',center:{x:-.033,y:.0065,z:-.020},anchor:{x:-.022,y:.018,z:-.020},rotation:axisAngle('z',Math.PI/2)},
      {name:'armR',center:{x:.033,y:.0065,z:-.020},anchor:{x:.022,y:.018,z:-.020},rotation:axisAngle('z',Math.PI/2)},
      {name:'legL',center:{x:-.012,y:.0065,z:-.0415},anchor:{x:-.012,y:.017,z:-.034},rotation:axisAngle('x',Math.PI/2)},
      {name:'legR',center:{x:.012,y:.0065,z:-.0415},anchor:{x:.012,y:.017,z:-.034},rotation:axisAngle('x',Math.PI/2)},
    ];
    for (const limb of limbs) {
      const shape:Shape={kind:'capsule',halfHeight:.0075,radius:.006};
      const id=make(limb.name,shape,limb.center,p.limbMass,0xe89562,limb.rotation);
      const s=new j.SwingTwistConstraintSettings(), anchor=world(limb.anchor);
      s.mSpace=j.EConstraintSpace_WorldSpace; s.mPosition1=this.R(anchor); s.mPosition2=this.R(anchor);
      const twist=rotate({x:0,y:0,z:1},rot), plane=rotate({x:1,y:0,z:0},rot);
      s.mTwistAxis1=this.V(twist); s.mTwistAxis2=this.V(twist);
      s.mPlaneAxis1=this.V(plane); s.mPlaneAxis2=this.V(plane);
      s.mNormalHalfConeAngle=.45; s.mPlaneHalfConeAngle=.45; s.mTwistMinAngle=-.25; s.mTwistMaxAngle=.25;
      const swing=s.mSwingMotorSettings, twistMotor=s.mTwistMotorSettings;
      this.spring(swing,8,.7,.005,true); this.spring(twistMotor,8,.7,.005,true);
      s.mSwingMotorSettings=swing; s.mTwistMotorSettings=twistMotor;
      const joint=this.constraint(s,torso,id,j.SwingTwistConstraint);
      joint.SetSwingMotorState(j.EMotorState_Position); joint.SetTwistMotorState(j.EMotorState_Position);
      this.trackSoft(joint,torso,id,anchor,.45,.25,.012);
    }
  }
  private makeCrane() {
    const j=this.j, empty=this.own(new j.EmptyShape());
    this.body('gantry',empty,{x:this.gx,y:p.headStart,z:this.gz},identity,j.EMotionType_Kinematic,3);
    const hs=box(.045,.012,.045,.004), head=this.shape('head',hs);
    this.body('head',head,{x:this.gx,y:p.headStart,z:this.gz},identity,j.EMotionType_Dynamic,3,p.headMassCrane,
      {x:.045,y:.012,z:.045});
    this.visual('head','head',hs,zero,identity,0x7693af);
    const ss=new j.SliderConstraintSettings(), center={x:this.gx,y:p.headStart,z:this.gz};
    ss.mSpace=j.EConstraintSpace_WorldSpace; ss.mAutoDetectPoint=false;
    ss.mPoint1=this.R(center); ss.mPoint2=this.R(center);
    ss.mSliderAxis1=this.V({x:0,y:1,z:0}); ss.mSliderAxis2=this.V({x:0,y:1,z:0});
    ss.mNormalAxis1=this.V({x:1,y:0,z:0}); ss.mNormalAxis2=this.V({x:1,y:0,z:0});
    ss.mLimitsMin=-.3; ss.mLimitsMax=.02;
    const motor=ss.mMotorSettings, spring=motor.mSpringSettings;
    spring.mMode=j.ESpringMode_StiffnessAndDamping; spring.mStiffness=1600; spring.mDamping=65;
    motor.mSpringSettings=spring; motor.mMinForceLimit=-50; motor.mMaxForceLimit=50; ss.mMotorSettings=motor;
    this.slide=this.constraint(ss,'gantry','head',j.SliderConstraint); this.slide.SetMotorState(j.EMotorState_PositionAndVelocity);
    for (let i=0;i<3;i++) {
      const a=this.azimuth+i*2*Math.PI/3, dir=radial(a), yaw=axisAngle('y',-a);
      const pivot=add(center,scale(dir,p.pivotRadius)), rotation=mul(yaw,axisAngle('z',p.openAngle));
      const id='claw'+i, compound=new j.StaticCompoundShapeSettings();
      const defs=[
        {s:box(.006,.055,.008,.002),o:{x:0,y:-.055,z:0},q:identity},
        {s:box(.005,.030,.010,.002),o:{x:0,y:-.125,z:0},q:identity},
        {s:box(.0025,.015,.010,.0012),o:{x:-.009,y:-.143,z:0},q:axisAngle('z',-Math.PI/6)},
      ];
      for (let k=0;k<defs.length;k++) {
        const d=defs[k], sh=this.shape(id+'-'+k,d.s);
        compound.AddShapeShape(this.V(d.o),this.Q(d.q),sh,0);
        this.visual(id+'-'+k,id,d.s,d.o,d.q,0x9db2c6);
      }
      const result=compound.Create();
      if (!result.IsValid()) { const msg=result.GetError().c_str(); result.Clear(); j.destroy(compound); throw new Error(msg); }
      const raw=this.own(result.Get()); result.Clear(); j.destroy(compound);
      // The proxy mass is concentrated near the hinge, representing the drive at the pivot.
      const originalCom=vector(raw.GetCenterOfMass());
      const sh=this.own(new j.OffsetCenterOfMassShape(raw,this.V(sub({x:0,y:p.armComY,z:0},originalCom))));
      const mass=.20, half={x:.015,y:.075,z:.010};
      this.body(id,sh,pivot,rotation,j.EMotionType_Dynamic,2,mass,half,0,.0005);
      const hs=new j.HingeConstraintSettings(), tangent=rotate({x:0,y:0,z:1},yaw);
      hs.mSpace=j.EConstraintSpace_WorldSpace; hs.mPoint1=this.R(pivot); hs.mPoint2=this.R(pivot);
      hs.mHingeAxis1=this.V(tangent); hs.mHingeAxis2=this.V(tangent);
      hs.mNormalAxis1=this.V(rotate({x:1,y:0,z:0},yaw)); hs.mNormalAxis2=this.V(rotate({x:1,y:0,z:0},rotation));
      hs.mLimitsMin=0; hs.mLimitsMax=p.openAngle;
      hs.mNumVelocityStepsOverride=24; hs.mNumPositionStepsOverride=8;
      const hm=hs.mMotorSettings; this.spring(hm,p.motorHz,1,p.torque,true); hs.mMotorSettings=hm;
      const joint=this.constraint(hs,'head',id,j.HingeConstraint);
      joint.SetMotorState(j.EMotorState_Position); joint.SetTargetAngle(p.openAngle);
      this.hinges.push({joint,pivot:scale(dir,p.pivotRadius)});
    }
  }
  private installListener() {
    const j=this.j, listener=new j.ContactListenerJS(); this.listener=listener;
    listener.OnContactValidate=()=>j.ValidateResult_AcceptAllContactsForThisBodyPair;
    const contact=(a:number,b:number,m:number,s:number)=>{
      const name=(ptr:number)=>this.ids.get(j.wrapPointer(ptr,j.Body).GetID().GetIndexAndSequenceNumber());
      const x=name(a), y=name(b); if (!x||!y) return;
      const plushPart=(v:string)=>v.startsWith('plush'), claw=(v:string)=>v.startsWith('claw'), crane=(v:string)=>claw(v)||v==='head';
      const friction=plushPart(x)&&plushPart(y)?p.plushFriction:
        (claw(x)&&plushPart(y)||claw(y)&&plushPart(x))?(this.cap==='metal'?p.metalFriction:p.siliconeFriction):p.floorFriction;
      const settings=j.wrapPointer(s,j.ContactSettings);
      settings.mCombinedFriction=friction*plushPatterns[this.pattern].friction; settings.mCombinedRestitution=p.restitution;
      this.contacts.add([x,y].sort().join(' / '));
      if (plushPart(x)||plushPart(y)) {
        const depth=j.wrapPointer(m,j.ContactManifold).mPenetrationDepth;
        this.contactDepthMm=Math.max(this.contactDepthMm,Math.max(0,depth)*1000);
      }
      if (claw(x)&&plushPart(y)||claw(y)&&plushPart(x)) {
        this.anyClawContact=true;
        const clawId=claw(x)?x:y, plushId=claw(x)?y:x;
        const manifold=j.wrapPointer(m,j.ContactManifold), normalY=manifold.mWorldSpaceNormal.GetY();
        if (/(core|pad\d|torso)$/.test(plushId) && manifold.mRelativeContactPointsOn1.size()>0) {
          const point=vector(manifold.GetWorldSpaceContactPointOn1(0)), tip=this.world(clawId,{x:-.009,y:-.143,z:0});
          const side=Math.abs(normalY)<.8 || point.y<this.pose(plushId).position.y;
          if (side && Math.hypot(...Object.values(sub(point,tip)))<.035) this.clawContact=true;
        }
      }
      if (crane(x)!==crane(y)) this.forceAudit.hasContact=true;
    };
    listener.OnContactAdded=contact; listener.OnContactPersisted=contact; listener.OnContactRemoved=()=>{};
    this.system.SetContactListener(listener);
  }
  command(command:PlushCommand) { this.commandValue=command; }
  captureRest() {
    this.restPads=this.pads.map(p=>p.joint.GetCurrentPosition());
    this.restJoints=this.softJoints.map(s=>quaternion(s.joint.GetRotationInConstraintSpace()));
  }
  private momentum() {
    let arms=0;
    for (let i=0;i<3;i++) arms+=(this.bodies.get('claw'+i)!.GetLinearVelocity().GetY())*this.masses.get('claw'+i)!;
    return {total:arms+p.headMassCrane*this.bodies.get('head')!.GetLinearVelocity().GetY(),arms};
  }
  step(dt:number) {
    const j=this.j, bi=this.system.GetBodyInterface(), cmd=this.commandValue;
    const dx=cmd.x-this.gx,dz=cmd.z-this.gz,d=Math.hypot(dx,dz),k=d?Math.min(1,p.gantrySpeed*dt/d):0;
    this.gx+=dx*k; this.gz+=dz*k;
    bi.MoveKinematic(this.id('gantry'),this.R({x:this.gx,y:p.headStart,z:this.gz}),this.Q(identity),dt);
    if (cmd.y!=='down') { this.stopped=false; this.tripTime=0; }
    const desired=cmd.y==='down'&&!this.stopped?-p.downSpeed:cmd.y==='up'?p.upSpeed:0;
    this.targetV+=Math.max(-.5*dt,Math.min(.5*dt,desired-this.targetV));
    const lower=cmd.y==='down'?(cmd.targetY??p.headMin):p.headMin;
    const upper=cmd.y==='up'?(cmd.targetY??p.headStart+.15):p.headStart;
    this.targetY=Math.max(lower,Math.min(upper,this.targetY+this.targetV*dt));
    if (this.targetY<=lower||this.targetY>=upper) this.targetV=0;
    const motor=this.slide.GetMotorSettings(), limit=cmd.y==='down'&&!this.stopped?p.downForce:50;
    motor.mMinForceLimit=-limit; motor.mMaxForceLimit=limit;
    this.slide.SetTargetPosition(this.targetY-p.headStart); this.slide.SetTargetVelocity(this.targetV);
    for (const h of this.hinges) {
      const m=h.joint.GetMotorSettings(); m.mMinTorqueLimit=-cmd.torque; m.mMaxTorqueLimit=cmd.torque;
      h.joint.SetTargetAngle(cmd.open?p.openAngle:0);
    }
    if (cmd.y!=='hold'||!cmd.open||d>0) for (const id of this.bodies.keys())
      if (id.startsWith('plush')||id.startsWith('claw')||id==='head') bi.ActivateBody(this.id(id));
    this.contacts.clear(); this.clawContact=false; this.anyClawContact=false; this.forceAudit.hasContact=false; this.contactDepthMm=0;
    const before=this.momentum(), start=performance.now(); this.iface!.Step(dt,1); const ms=performance.now()-start;
    if (this.stepNumber++===0) this.initialContactDepthMm=this.contactDepthMm;
    const after=this.momentum(), rate=(after.total-before.total)/dt;
    const slider=(this.slide.GetTotalLambdaMotor()+this.slide.GetTotalLambdaPositionLimits())/dt;
    const gravity=3*.20*p.gravity, damping=-.05*before.arms, residual=rate-slider-gravity-damping;
    this.forceAudit={momentumRate:rate,sliderForce:slider,gravityForce:gravity,dampingForce:damping,residual,hasContact:this.forceAudit.hasContact};
    if (!this.forceAudit.hasContact) this.maxResidual=Math.max(this.maxResidual,Math.abs(residual));
    const force=this.forceAudit.hasContact?Math.max(0,residual):0;
    this.history.push(force);
    const len=Math.max(3,Math.round(.042/dt)|1);
    if (this.history.length>len) this.history.splice(0,this.history.length-len);
    const sorted=[...this.history].sort((a,b)=>a-b), median=sorted[Math.floor(sorted.length/2)]??0;
    const headY=this.pose('head').position.y;
    if (cmd.y==='down') {
      this.tripTime=median>=p.tripForce||headY-this.targetY>=p.lag?this.tripTime+dt:0;
      if (this.tripTime>=.04&&!this.stopped) { this.stopped=true; this.targetY=headY; this.targetV=0; }
    }
    this.data=this.sample(ms,force,median);
  }
  private sample(ms:number,force:number,median=0):PlushStepMetrics {
    const core='plush0-core', b=this.bodies.get(core), headY=this.pose('head').position.y;
    const centers:Vec3[]=Array.from({length:this.count},()=>({...zero}));
    const velocities:Vec3[]=Array.from({length:this.count},()=>({...zero})), totals=Array(this.count).fill(0) as number[];
    let maxPartSpeed=0, compression=0, deviation=0, recovery=1;
    for (const [id,m] of this.masses) if (id.startsWith('plush')) {
      const index=Number(id.slice(5,id.indexOf('-')));
      const body=this.bodies.get(id)!, pos=vector(body.GetCenterOfMassPosition()), vel=vector(body.GetLinearVelocity());
      totals[index]+=m; centers[index]=add(centers[index],scale(pos,m)); velocities[index]=add(velocities[index],scale(vel,m));
      maxPartSpeed=Math.max(maxPartSpeed,Math.hypot(vel.x,vel.y,vel.z));
    }
    for (let i=0;i<this.count;i++) if (totals[i]) {
      centers[i]=scale(centers[i],1/totals[i]); velocities[i]=scale(velocities[i],1/totals[i]);
    }
    const com=centers[0], velocity=velocities[0];
    for (const [index,pad] of this.pads.entries()) {
      const pos=pad.joint.GetCurrentPosition(), depth=pos;
      compression=Math.max(compression,depth*1000);
      if (pad.core===core) {
        recovery=Math.min(recovery,Math.max(0,1-Math.abs(pos-(this.restPads[index]??0))/p.stroke));
      }
      deviation=Math.max(deviation,Math.max(0,-pos,pos-p.stroke)*1000);
    }
    for (const [index,s] of this.softJoints.entries()) {
      const a=this.world(s.a,s.localA), b=this.world(s.b,s.localB);
      deviation=Math.max(deviation,Math.hypot(...Object.values(sub(a,b)))*1000);
      const q=quaternion(s.joint.GetRotationInConstraintSpace());
      const twist=2*Math.atan2(q.x,q.w), norm=Math.hypot(q.x,q.w)||1;
      const swing=mul(q,{x:-q.x/norm,y:0,z:0,w:q.w/norm});
      const swingAngle=2*Math.acos(Math.min(1,Math.abs(swing.w)));
      const excess=Math.max(0,swingAngle-s.cone,Math.abs(Math.atan2(Math.sin(twist),Math.cos(twist)))-s.twist);
      deviation=Math.max(deviation,excess*s.lever*1000);
      if (s.a.startsWith('plush0-') && this.restJoints[index]) {
        const rest=this.restJoints[index], cosine=Math.abs(q.x*rest.x+q.y*rest.y+q.z*rest.z+q.w*rest.w);
        const angularChange=2*Math.acos(Math.min(1,cosine));
        recovery=Math.min(recovery,Math.max(0,1-angularChange/s.cone));
      }
    }
    const head=this.pose('head');
    const tips:Vec3[]=[];
    for (let i=0;i<3;i++) {
      const expected=add(head.position,rotate(this.hinges[i].pivot,head.rotation)), actual=this.pose('claw'+i).position;
      deviation=Math.max(deviation,Math.hypot(...Object.values(sub(expected,actual)))*1000);
      tips.push(this.world('claw'+i,{x:-.009,y:-.143,z:0}));
    }
    // Test the projected triangle of the three physical tips, including either winding.
    const edges=tips.map((a,i)=>{
      const b=tips[(i+1)%3];
      return (b.x-a.x)*(com.z-a.z)-(b.z-a.z)*(com.x-a.x);
    });
    const insideTips=edges.every(n=>n>=-1e-8)||edges.every(n=>n<=1e-8);
    const speed=Math.max(...velocities.map(v=>Math.hypot(v.x,v.y,v.z)));
    const finite=!!b&&[...Object.values(com),...Object.values(velocity),compression,deviation,headY,maxPartSpeed].every(Number.isFinite);
    return {stepMs:ms,com,centers,velocity,headY,stopped:this.stopped,compressionMm:Math.max(0,compression),jointDevMm:deviation,speed,maxPartSpeed,finite,
      enclosed:insideTips&&com.y<headY&&com.y>headY-.19,
      sideContact:this.clawContact,clawContact:this.anyClawContact, recoveryRatio:recovery, forceY:force,filteredForceY:median,
      initialContactDepthMm:this.initialContactDepthMm,contactDepthMm:this.contactDepthMm,
      nonContactResidualN:this.forceAudit.hasContact?0:this.forceAudit.residual,hingeAngles:this.hinges.map(h=>h.joint.GetCurrentAngle())};
  }
  measure() { return this.data; }
  poses() { return Object.fromEntries([...this.bodies.keys()].map(id=>[id,this.pose(id)])); }
  parts() { return this.visuals; }
  auditInfo() {
    return {version:'1.1.2',core:'5.7.0',flavor:'single-thread wasm, SIMD off',cap:this.cap,
      heapBytes:this.j.HEAPU8.buffer.byteLength,freeBytes:this.iface?this.j.JoltInterface.prototype.sGetFreeMemory():null,
      inertia:this.inertia,convexRadius:this.radii,force:this.forceAudit,maxNonContactResidualN:this.maxResidual,
      crane:{armMassKg:.20,armComLocalY:p.armComY,armatureKgM2:.0005,hingeMotorHz:p.motorHz,
        torqueLimitNm:this.commandValue.torque,angles:this.hinges.map(h=>h.joint.GetCurrentAngle()),
        targets:this.hinges.map(h=>h.joint.GetTargetAngle()),sliderLambda:this.iface?this.slide.GetTotalLambdaMotor():null},
      compression:'Radial slider displacement in metres, measured relative to core; 12 mm travel limit',
      spring:{frequencyHz:p.padHz,dampingRatio:p.padDamping},
      collisionGroups:'Same plush group and subgroup suppress internal collisions. Different group IDs collide.',
      friction:'ContactListenerJS overrides metal 0.35 / silicone 0.75, floor 0.30, plush 0.60',
      forceMeasurement:'Post-step Y momentum balance minus slider motor/limit, gravity and damping'};
  }
  dispose() {
    if (!this.iface) return;
    const j=this.j;
    for (const c of this.constraints) { this.system.RemoveConstraint(c); c.Release(); }
    this.constraints=[]; this.hinges=[]; this.pads=[]; this.softJoints=[];
    const bi=this.system.GetBodyInterface();
    for (const body of this.bodies.values()) { const id=body.GetID(); bi.RemoveBody(id); bi.DestroyBody(id); }
    this.bodies.clear(); this.ids.clear(); this.masses.clear();
    if (this.listener) { this.system.SetContactListener(null as unknown as J.ContactListener); j.destroy(this.listener); this.listener=undefined; }
    for (const s of this.shapes) s.Release(); this.shapes=[];
    this.groups?.Release(); this.groups=undefined;
    if (this.v) j.destroy(this.v); if (this.rv) j.destroy(this.rv); if (this.q) j.destroy(this.q);
    this.v=undefined; this.rv=undefined; this.q=undefined;
    j.destroy(this.iface); this.iface=undefined;
  }
}
