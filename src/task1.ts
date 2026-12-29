import { common as c, type Pose } from './config/commonParams';
import { tuning, joltTuning, joltVersions, apiNotes, type Stage, type ClawThickness, type Strength } from './config/engineTuning';
import { cases, ScenarioRun, suiteTrials, type Trial } from './config/scenarios';
import type { SceneRenderer } from './core/renderer';
import type { CaseId, EngineId, PhysicsAdapter, PhysicsStepMetrics, ScenarioResult } from './core/types';
import { finishSuiteChecks } from './core/suiteChecks';
import { loadRapier, type RapierModule, type RapierLoadInfo } from './engines/rapier/loader';
import { RapierBridgeAdapter } from './engines/rapier/bridgeAdapter';
import { JoltBridgeAdapter } from './engines/jolt/bridgeAdapter';
import type { JoltModule, JoltLoadInfo } from './engines/jolt/joltLoader';
import { ManualControls } from './ui/manualControls';
import type { Hud } from './ui/hud';

export class TaskOne {
  stage: Stage = 'A';
  engine: EngineId;
  thickness: ClawThickness = 2;
  trial: Trial = { caseId: 'A', pattern: 0, strength: 1 };
  private module?: RapierModule;
  private loadInfo?: RapierLoadInfo;
  private jolt?: JoltModule;
  private joltInfo?: JoltLoadInfo;
  private generation=0;
  private adapter?: PhysicsAdapter;
  private previous: Record<string, Pose> = {};
  private current: Record<string, Pose> = {};
  private run?: ScenarioRun;
  private queue: Trial[] = [];
  private results: ScenarioResult[] = [];
  private mode: 'idle' | 'single' | 'suite' | 'manual' = 'idle';
  private wire = false;
  private readonly manual: ManualControls;
  private status = 'WASM 読み込み中';

  constructor(private readonly scene: () => SceneRenderer | null, private readonly hud: Hud, engine:EngineId='rapier') {
    this.engine=engine;
    this.manual = new ManualControls(document.querySelector<HTMLElement>('.controls')!, () => {
      if (this.adapter) this.resetWorld(this.trial);
    });
    this.settingsUI();
  }
  async init() {
    await this.switchEngine(this.engine);
  }
  private async switchEngine(engine:EngineId) {
    const generation=++this.generation;
    this.mode='idle'; this.run=undefined; this.queue=[]; this.manual.enable(false);
    this.status=engine+' 読み込み中';
    try {
      if (engine==='rapier') {
        const loaded=await loadRapier(); if (generation!==this.generation) return;
        this.module=loaded.rapier; this.loadInfo=loaded.info;
      } else {
        const {loadJolt}=await import('./engines/jolt/joltLoader');
        const loaded=await loadJolt(); if (generation!==this.generation) return;
        this.jolt=loaded.jolt; this.joltInfo=loaded.info;
      }
      this.engine=engine; this.recreate(); this.results=[]; this.status='待機中'; this.settingsUI();
      this.hud.log(engine==='rapier'?'Rapier '+this.loadInfo!.version+' · '+this.loadInfo!.path:
        'Jolt '+this.joltInfo!.version+' · core '+this.joltInfo!.coreVersion+' · '+this.joltInfo!.path);
    } catch (error) {
      if (generation!==this.generation) return;
      this.status='WASM 読み込み失敗'; this.hud.log(engine+': '+String(error),true); this.settingsUI();
    }
  }
  private settingsUI() {
    this.hud.setSetting('engine',this.engine);
    this.hud.setSetting('stage',this.stage);
    this.hud.setSetting('thickness',String(this.thickness),this.stage === 'A');
    this.hud.setSetting('caseId',this.trial.caseId);
    this.hud.setSetting('pattern',String(this.trial.pattern));
    this.hud.setSetting('strength',String(this.trial.strength),this.trial.caseId !== 'A');
  }
  private recreate() {
    if (this.engine==='rapier'?!this.module:!this.jolt) return;
    this.adapter?.dispose();
    this.adapter=undefined;
    this.adapter = this.engine==='rapier' ? new RapierBridgeAdapter(this.module!,this.stage,this.thickness)
      : new JoltBridgeAdapter(this.jolt!,this.stage,this.thickness);
    this.scene()?.setBridge(this.adapter.parts());
    this.scene()?.setOverlay(this.wire);
    this.resetWorld(this.trial);
  }
  private resetWorld(trial: Trial) {
    this.adapter?.reset(trial.pattern,trial.caseId);
    this.current = this.adapter?.poses() ?? {};
    this.previous = this.current;
    this.scene()?.syncPoses(this.current);
  }
  action(name: string, value?: string) {
    if (name === 'setting' && value) {
      const [key,v] = value.split(':');
      if (key==='engine' && (v==='rapier'||v==='jolt')) { void this.switchEngine(v); return; }
      const oldStage = this.stage, oldThick = this.thickness;
      if (key === 'stage' && (v === 'A' || v === 'B')) { this.stage=v; if (v==='A') this.thickness=2; }
      if (key === 'thickness' && (v === '2' || v === '5')) this.thickness=Number(v) as ClawThickness;
      if (key === 'caseId' && cases.includes(v as CaseId)) this.trial.caseId=v as CaseId;
      if (key === 'pattern') this.trial.pattern=Number(v);
      if (key === 'strength') this.trial.strength=Number(v) as Strength;
      this.mode='idle'; this.run=undefined; this.queue=[]; this.manual.enable(false);
      if (oldStage !== this.stage || oldThick !== this.thickness) this.recreate();
      else this.resetWorld(this.trial);
      this.status='待機中'; this.settingsUI(); return;
    }
    if (name === 'wire') { this.wire=!this.wire; this.scene()?.setOverlay(this.wire); this.hud.toast('Wireframe / CoM ' + (this.wire?'ON':'OFF')); return; }
    if (name === 'results') { this.hud.showReport(this.table()); return; }
    if (!this.adapter) { this.hud.toast('物理エンジンが未初期化です'); return; }
    this.manual.enable(name === 'manual');
    this.queue=[]; this.run=undefined;
    if (name === 'single' || name === 'suite') {
      this.results=[];
      this.mode=name;
      if (name === 'suite') this.queue=suiteTrials();
      this.startTrial(name === 'suite' ? this.queue.shift()! : {...this.trial});
    } else if (name === 'manual' || name === 'idle') {
      this.mode=name; this.status=name === 'manual'?'手動操作':'待機中'; this.resetWorld(this.trial);
    }
  }
  private startTrial(trial: Trial) {
    this.trial={...trial}; this.resetWorld(trial);
    this.run=new ScenarioRun({...trial});
    this.status=`T1-${trial.caseId} P${trial.pattern} · ${this.results.length+1}/${this.results.length+this.queue.length+1}`;
  }
  private advance(dt: number): PhysicsStepMetrics | undefined {
    if (!this.adapter) return;
    this.previous=this.current;
    const command = this.run?.command() ?? (this.mode === 'manual' ? this.manual.command(dt) :
      { x: 0,z: 0,y: 'hold' as const,left: c.openAngle,right: c.openAngle,strength: 1 as const });
    this.adapter.command(command,dt); this.adapter.step(dt);
    const measured=this.adapter.measure();
    this.current=this.adapter.poses();
    if (this.run) {
      const result=this.run.observe(measured,dt);
      if (result) {
        this.results.push(result); this.run=undefined;
        if (this.queue.length) this.startTrial(this.queue.shift()!);
        else {
          finishSuiteChecks(this.results); this.mode='idle'; this.status=`完了 ${this.results.filter(r=>r.passed).length}/${this.results.length} PASS`;
          this.hud.log('T1: ' + this.status);
        }
      }
    }
    return measured;
  }
  tick(dt: number) { return this.mode === 'suite' ? undefined : this.advance(dt); }
  render(alpha: number) {
    if (this.mode === 'suite') {
      const until=performance.now()+8;
      for (let i=0;i<200 && this.mode==='suite' && performance.now()<until;i++) this.advance(1/this.hz);
      alpha=1;
    }
    this.scene()?.syncPoses(this.current,this.previous,alpha);
  }
  hz: 120 | 240 = 120;
  dispose() {
    ++this.generation; this.adapter?.dispose(); this.adapter=undefined;
    this.manual.dispose(); this.run=undefined; this.queue=[];
  }
  state() { return { label: `${this.engine==='rapier'?'Rapier '+(this.loadInfo?.version??''):'Jolt '+(this.joltInfo?.version??'')} · Stage ${this.stage} · ${this.hz}Hz · ${this.stage==='A'?2:this.thickness} mm · T1-${this.trial.caseId} P${this.trial.pattern}`, status: this.status }; }
  table() {
    return ['| Case | Pattern | Strength | PASS | Depth mm | Joint mm | Flyaway | Step avg ms |',
      '|---|---|---|---|---:|---:|---:|---:|',
      ...this.results.map(r=>`| T1-${r.caseId} | P${r.pattern} | ${r.strength} | ${r.passed} | ${Number(r.values.maxDepthMm).toFixed(3)} | ${Number(r.values.maxJointDevMm).toFixed(3)} | ${r.values.flyawaySteps} | ${Number(r.values.stepAvgMs).toFixed(3)} |`),
      '', '暫定基準による判定です。', '', JSON.stringify(this.results,null,2)].join('\n');
  }
  report() { return { engine: this.engine, load: this.engine==='rapier'?this.loadInfo:this.joltInfo,
    tuning: this.engine==='rapier'?tuning(this.stage,this.thickness):joltTuning(this.stage,this.thickness),
    applied: this.adapter?.parameters(), audit:this.adapter?.auditInfo?.(),
    apiNotes:this.engine==='rapier'?apiNotes:[`Jolt ${joltVersions.wrapper} / core ${joltVersions.core}`,
      'Y 接触反力はステップ後のクレーン運動量収支とスライダー確定力積から算出。接触ペア別の確定力は JS API 非公開。',
      'Jolt の forceMagnitude / maxForce / contactForce は上向き Y 成分のみ。全接触力ベクトルは取得していません。',
      '独立 CollideShape の深度を使用。接触キャッシュと solverContactDist は取得不可。'],
    mode: this.mode, trial: this.trial, results: this.results, table: this.table() }; }
}
