import { common as c, type Pose } from './config/commonParams';
import { tuning, apiNotes, type Stage, type ClawThickness, type Strength } from './config/engineTuning';
import { cases, ScenarioRun, suiteTrials, type Trial } from './config/scenarios';
import type { SceneRenderer } from './core/renderer';
import type { CaseId, PhysicsAdapter, PhysicsStepMetrics, ScenarioResult } from './core/types';
import { loadRapier, type RapierModule, type RapierLoadInfo } from './engines/rapier/loader';
import { RapierBridgeAdapter } from './engines/rapier/bridgeAdapter';
import { ManualControls } from './ui/manualControls';
import type { Hud } from './ui/hud';

export class TaskOne {
  stage: Stage = 'A';
  thickness: ClawThickness = 2;
  trial: Trial = { caseId: 'A', pattern: 0, strength: 1 };
  private module?: RapierModule;
  private loadInfo?: RapierLoadInfo;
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

  constructor(private readonly scene: () => SceneRenderer | null, private readonly hud: Hud) {
    this.manual = new ManualControls(document.querySelector<HTMLElement>('.controls')!, () => {
      if (this.adapter) this.resetWorld(this.trial);
    });
    this.settingsUI();
  }
  async init() {
    try {
      const loaded = await loadRapier();
      this.module = loaded.rapier; this.loadInfo = loaded.info;
      this.recreate(); this.status = '待機中';
      this.hud.log('Rapier ' + loaded.info.version + ' · ' + loaded.info.path);
    } catch (error) { this.status = 'WASM 読み込み失敗'; this.hud.log('Rapier: ' + String(error),true); }
  }
  private settingsUI() {
    this.hud.setSetting('stage',this.stage);
    this.hud.setSetting('thickness',String(this.thickness),this.stage === 'A');
    this.hud.setSetting('caseId',this.trial.caseId);
    this.hud.setSetting('pattern',String(this.trial.pattern));
    this.hud.setSetting('strength',String(this.trial.strength),this.trial.caseId !== 'A');
  }
  private recreate() {
    if (!this.module) return;
    this.adapter?.dispose();
    this.adapter = new RapierBridgeAdapter(this.module,this.stage,this.thickness);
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
    if (!this.adapter) { this.hud.toast('Rapier が未初期化です'); return; }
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
          this.finishChecks(); this.mode='idle'; this.status=`完了 ${this.results.filter(r=>r.passed).length}/${this.results.length} PASS`;
          this.hud.log('T1: ' + this.status);
        }
      }
    }
    return measured;
  }
  private finishChecks() {
    if (this.results.length < 2) return;
    const [a,b]=this.results;
    const diff=Math.hypot(...['finalX','finalY','finalZ'].map(k=>Number(a.values[k])-Number(b.values[k])))*1000;
    b.values.repeatDiffMm=diff; b.checks.repeatability=diff<.5;
    b.passed=Object.values(b.checks).every(Boolean);
    const suiteResults=this.results.slice(2);
    for (let p=0;p<5;p++) {
      const strengths=[0,1,2].map(s=>suiteResults.find(r=>r.caseId==='A' && r.pattern===p && r.strength===s));
      if (strengths.every(Boolean)) {
        const [weak,mid,strong]=strengths as ScenarioResult[];
        const ordered=(key: 'stopForceN'|'downwardImpulseNs') => {
          const values=[weak,mid,strong].map(r=>r.values[key]);
          return values.every(v=>typeof v === 'number' && Number.isFinite(v)) &&
            Number(values[0])<Number(values[1]) && Number(values[1])<Number(values[2]);
        };
        const order=ordered('stopForceN') || ordered('downwardImpulseNs');
        for (const r of strengths as ScenarioResult[]) { r.checks.forceOrder=order; r.passed=Object.values(r.checks).every(Boolean); }
      }
    }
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
  state() { return { label: `Rapier · Stage ${this.stage} · ${this.stage==='A'?2:this.thickness} mm · T1-${this.trial.caseId} P${this.trial.pattern}`, status: this.status }; }
  table() {
    return ['| Case | Pattern | Strength | PASS | Depth mm | Joint mm | Flyaway | Step avg ms |',
      '|---|---|---|---|---:|---:|---:|---:|',
      ...this.results.map(r=>`| T1-${r.caseId} | P${r.pattern} | ${r.strength} | ${r.passed} | ${Number(r.values.maxDepthMm).toFixed(3)} | ${Number(r.values.maxJointDevMm).toFixed(3)} | ${r.values.flyawaySteps} | ${Number(r.values.stepAvgMs).toFixed(3)} |`),
      '', '暫定基準による判定です。', '', JSON.stringify(this.results,null,2)].join('\n');
  }
  report() { return { engine: 'Rapier', load: this.loadInfo, tuning: tuning(this.stage,this.thickness),
    applied: this.adapter?.parameters(), apiNotes, mode: this.mode, trial: this.trial, results: this.results, table: this.table() }; }
}
