import { type Pose } from './config/commonParams';
import { joltVersions } from './config/engineTuning';
import { plush as p, type Cap, type PlushCase, type PlushCount } from './config/plushParams';
import { PlushScenario, plushTrials, stressTrial, type PlushCommand, type PlushTrial } from './config/plushScenarios';
import type { SceneRenderer } from './core/renderer';
import type { PlushAdapter, PlushResult, PlushStepMetrics } from './core/types';
import { PlushRigidAdapter } from './engines/jolt/plushRigidAdapter';
import type { JoltLoadInfo, JoltModule } from './engines/jolt/joltLoader';
import type { Hud } from './ui/hud';
import { ManualControls } from './ui/manualControls';

const stats=(values:number[])=>{
  if (!values.length) return {count:0,avg:null,p95:null,max:null};
  const sorted=[...values].sort((a,b)=>a-b);
  return {count:values.length,avg:values.reduce((a,b)=>a+b,0)/values.length,
    p95:sorted[Math.ceil(sorted.length*.95)-1],max:sorted.at(-1)!};
};

export class TaskTwo {
  hz:120|240=120;
  private cap:Cap='metal';
  private count:PlushCount=1;
  private azimuth=0;
  private trial:PlushTrial={caseId:'A',pattern:0};
  private module?:JoltModule;
  private loadInfo?:JoltLoadInfo;
  private adapter?:PlushAdapter;
  private generation=0;
  private run?:PlushScenario;
  private queue:PlushTrial[]=[];
  private results:PlushResult[]=[];
  private mode:'idle'|'single'|'suite'|'manual'|'stress'='idle';
  private status='WASM 読み込み中';
  private wire=false;
  private current:Record<string,Pose>={};
  private previous:Record<string,Pose>={};
  private readonly manual:ManualControls;
  private latest?:PlushStepMetrics;
  private stepTimes:number[]=[];
  private frameTimes:number[]=[];
  private batchTimes:number[]=[];
  private frameSum=0;
  private stressSeconds=0;
  private stressCycles=0;
  private heapSamples:number[]=[];
  private lastFrameSteps=0;
  private visualCount:PlushCount|undefined;
  private lifecycleTest?:{freeAfterDispose:number[];heapBytes:number;stable:boolean};

  constructor(private readonly scene:()=>SceneRenderer|null, private readonly hud:Hud) {
    this.manual=new ManualControls(document.querySelector<HTMLElement>('.controls')!,()=>this.reset());
    this.settingsUI();
  }
  async init() {
    const generation=++this.generation;
    try {
      const {loadJolt}=await import('./engines/jolt/joltLoader');
      const loaded=await loadJolt(); if (generation!==this.generation) return;
      this.module=loaded.jolt; this.loadInfo=loaded.info; this.recreate();
      this.status='待機中'; this.hud.log('T2 Jolt '+loaded.info.version);
    } catch (e) {
      if (generation!==this.generation) return;
      this.status='初期化失敗'; this.hud.log('T2 Jolt: '+String(e),true);
    }
  }
  private settingsUI() {
    this.hud.setSetting('cap',this.cap); this.hud.setSetting('count',String(this.count));
    this.hud.setSetting('azimuth',String(this.azimuth)); this.hud.setSetting('plushCase',this.trial.caseId);
    this.hud.setSetting('plushPattern',String(this.trial.pattern));
  }
  private recreate() {
    if (!this.module) return;
    this.adapter?.dispose(); this.adapter=undefined;
    this.adapter=new PlushRigidAdapter(this.module,this.cap,this.azimuth*Math.PI/180);
    this.reset();
    this.scene()?.setPlush(this.adapter.parts()); this.visualCount=this.count; this.scene()?.setOverlay(this.wire);
  }
  private reset() {
    this.adapter?.reset(this.trial.pattern,this.count,this.trial.caseId==='C'?-.04:0);
    this.current=this.adapter?.poses()??{}; this.previous=this.current; this.latest=this.adapter?.measure();
    if (this.adapter && this.visualCount!==this.count) {
      this.scene()?.setPlush(this.adapter.parts()); this.visualCount=this.count; this.scene()?.setOverlay(this.wire);
    }
    this.scene()?.syncPoses(this.current);
  }
  private clearTiming() {
    this.stepTimes=[]; this.frameTimes=[]; this.batchTimes=[]; this.frameSum=0; this.lastFrameSteps=0;
    this.heapSamples=[]; this.stressSeconds=0; this.stressCycles=0;
  }
  action(name:string,value?:string) {
    if (name==='setting'&&value) {
      const [key,v]=value.split(':');
      this.mode='idle'; this.run=undefined; this.queue=[]; this.manual.enable(false);
      if (key==='cap'&&(v==='metal'||v==='silicone')) { this.cap=v; this.recreate(); }
      else if (key==='azimuth'&&(v==='0'||v==='60')) { this.azimuth=Number(v); this.recreate(); }
      else {
        if (key==='count'&&(v==='1'||v==='3')) this.count=Number(v) as PlushCount;
        if (key==='plushCase'&&['A','B','C'].includes(v)) this.trial.caseId=v as PlushCase;
        if (key==='plushPattern'&&Number(v)>=0&&Number(v)<5) this.trial.pattern=Number(v);
        this.reset();
      }
      this.status='待機中'; this.settingsUI(); return;
    }
    if (name==='wire') { this.wire=!this.wire; this.scene()?.setOverlay(this.wire); return; }
    if (name==='results') { this.hud.showReport(this.table()); return; }
    if (!this.adapter) { this.hud.toast('物理エンジンが未初期化です'); return; }
    this.manual.enable(name==='manual'); this.run=undefined; this.queue=[]; this.clearTiming();
    if (name==='single'||name==='suite'||name==='stress') {
      this.results=[]; this.mode=name;
      if (name==='stress') { this.count=3; this.trial={caseId:'B',pattern:0}; this.settingsUI(); this.startTrial(this.trial); }
      else if (name==='suite') {
        this.count=1; this.settingsUI();
        this.queue=[{caseId:'A',pattern:0},{caseId:'A',pattern:0},...plushTrials()];
        this.startTrial(this.queue.shift()!);
      } else { this.startTrial({...this.trial}); }
    } else if (name==='manual'||name==='idle') {
      this.mode=name; this.status=name==='manual'?'手動操作':'待機中'; this.reset();
    }
  }
  private startTrial(trial:PlushTrial, reset=true) {
    this.trial={...trial}; if (reset) this.reset();
    this.run=new PlushScenario(trial);
    this.status=`T2-${trial.caseId} P${trial.pattern} · ${this.results.length+1}`;
    if (this.adapter) {
      const heap=this.adapter.auditInfo().heapBytes;
      if (typeof heap==='number') this.heapSamples.push(heap);
    }
  }
  private advance(dt:number) {
    if (!this.adapter) return;
    this.previous=this.current;
    let command:PlushCommand={x:this.trial.caseId==='C'?-.04:0,z:0,y:'hold',open:true,torque:p.torque};
    if (this.run) command=this.run.command();
    else if (this.mode==='manual') {
      const m=this.manual.command(dt);
      command={x:m.x,z:m.z,y:m.y,open:m.left!==0,torque:p.torque,targetY:m.y==='down'?p.headMin:undefined};
    }
    this.adapter.command(command);
    const active=this.mode==='single'||this.mode==='suite'||this.mode==='stress';
    this.adapter.step(dt); this.latest=this.adapter.measure();
    if (active) {
      this.stepTimes.push(this.latest.stepMs); this.frameSum+=this.latest.stepMs; this.lastFrameSteps++;
    }
    this.current=this.adapter.poses();
    if (this.mode==='stress') this.stressSeconds+=dt;
    const preparing=this.run&&!this.run.prepared;
    const result=this.run?.observe(this.latest,dt);
    if (preparing && this.run?.prepared) this.adapter.captureRest();
    if (result) {
      this.results.push(result);
      if (this.mode==='stress') {
        this.stressCycles++;
        if (this.stressSeconds<stressTrial(3).seconds) { this.startTrial({caseId:'B',pattern:0},false); return; }
      } else if (this.queue.length) { this.startTrial(this.queue.shift()!); return; }
      else if (this.mode==='suite') {
        const a=this.results[0]?.finalCom,b=this.results[1]?.finalCom;
        const difference=a&&b?Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)*1000:null;
        if (difference!==null) for (const r of this.results.slice(0,2)) {
          r.values.reproDifferenceMm=difference; r.checks.reproducible=difference<.5;
          r.passed=Object.values(r.checks).every(Boolean);
        }
      }
      this.run=undefined; this.mode='idle'; this.status=`完了 ${this.results.filter(r=>r.passed).length}/${this.results.length} PASS`;
      this.hud.log('T2 '+this.status);
    }
    // Stress duration is wall-independent simulation time, including the final partial cycle.
    if (this.mode==='stress'&&this.stressSeconds>=60) {
      this.mode='idle'; this.run=undefined; this.status=`Stress 完了 · ${this.stressCycles} cycles`; this.hud.log(this.status);
    }
  }
  tick(dt:number) { if (this.mode!=='suite'&&this.mode!=='stress') this.advance(dt); return undefined; }
  render(alpha:number) {
    if (this.mode==='suite'||this.mode==='stress') {
      const start=performance.now(); let n=0;
      while ((this.mode==='suite'||this.mode==='stress')&&n<200&&performance.now()-start<8) { this.advance(1/this.hz); n++; }
      if (n) this.batchTimes.push((performance.now()-start)/n);
      alpha=1;
    }
    if (this.lastFrameSteps) { this.frameTimes.push(this.frameSum); this.frameSum=0; this.lastFrameSteps=0; }
    this.scene()?.syncPoses(this.current,this.previous,alpha);
    if (this.latest) this.scene()?.syncPlushCom(this.latest.centers);
  }
  state() {
    return {label:`Jolt ${joltVersions.wrapper} · T2 · ${this.hz}Hz · ${this.count}体 · ${this.cap} · T2-${this.trial.caseId} P${this.trial.pattern}`,
      status:this.status,plush:this.latest?{compressionMm:this.latest.compressionMm,jointDevMm:this.latest.jointDevMm,
        forceY:this.latest.filteredForceY,residual:this.latest.nonContactResidualN,
        step:stats(this.stepTimes),frame:stats(this.frameTimes)}:undefined};
  }
  table() {
    return ['| Case | Pattern | PASS | Compression mm | Joint mm | Move mm | Recovery |',
      '|---|---|---|---:|---:|---:|---:|',...this.results.map(r=>
        `| T2-${r.caseId} | P${r.pattern} | ${r.passed} | ${Number(r.values.maxCompressionMm).toFixed(2)} | ${Number(r.values.maxJointDevMm).toFixed(2)} | ${Number(r.values.moveMm).toFixed(2)} | ${r.values.recoveryRatio===null?'—':Number(r.values.recoveryRatio).toFixed(2)} |`),
      '', '暫定基準による判定です。', '',JSON.stringify(this.results,null,2)].join('\n');
  }
  report() {
    return {test:'t2',engine:'jolt',load:this.loadInfo,configuration:{hz:this.hz,cap:this.cap,count:this.count,azimuth:this.azimuth},
      audit:this.adapter?.auditInfo(),lifecycleTest:this.lifecycleTest,mode:this.mode,trial:this.trial,results:this.results,
      activePhysics:{stepMs:stats(this.stepTimes),frameMs:stats(this.frameTimes),batchMsPerStep:stats(this.batchTimes),
        batchIncludes:'suite/stress command, step, measurement, pose and scenario processing'},
      stress:{seconds:this.stressSeconds,cycles:this.stressCycles,heapBytesAtCycleStart:this.heapSamples},
      latest:this.latest,apiNotes:['Jolt single-thread WASM, SIMD off.','Compression uses radial slider displacement, limited to 12 mm.',
        'Internal plush collisions are disabled per individual; separate individuals collide.',
        'Contact force is aggregate post-step momentum balance. Non-contact residual is audited.',
        `Spring frequency ${p.padHz} Hz, damping ratio ${p.padDamping}. Effective stiffness depends on connected masses.`]};
  }
  disposeTest() {
    if (!this.module) return;
    this.mode='idle'; this.run=undefined; this.queue=[]; this.manual.enable(false);
    this.adapter?.dispose(); this.adapter=undefined;
    const freeAfterDispose:number[]=[];
    try {
      for (let i=0;i<10;i++) {
        const test=new PlushRigidAdapter(this.module,this.cap,this.azimuth*Math.PI/180);
        try { test.reset(i%5,3,0); test.step(1/120); }
        finally { test.dispose(); }
        freeAfterDispose.push(this.module.JoltInterface.prototype.sGetFreeMemory());
      }
      this.lifecycleTest={freeAfterDispose,heapBytes:this.module.HEAPU8.buffer.byteLength,
        stable:new Set(freeAfterDispose.slice(2)).size===1};
      return this.lifecycleTest;
    } finally { this.recreate(); }
  }
  dispose() { ++this.generation; this.adapter?.dispose(); this.adapter=undefined; this.manual.dispose(); this.run=undefined; }
}
