import { PHYSICS_NA, type EnvironmentProbe, type GLStats, type LogEntry, type SessionSnapshot } from '../core/types';
import type { Metrics } from '../core/metrics';

export interface HudState {
  hz: number;
  dpr: number;
  active: boolean;
  elapsed: number;
  env: EnvironmentProbe | null;
  stats: ReturnType<Metrics['recentStats']>;
  gl: GLStats | null;
  task?: { label: string; status: string };
}

const fmt = (n: number | null | undefined, digits = 1) => n == null ? '—' : n.toFixed(digits);
const duration = (seconds: number) => `${Math.floor(seconds / 60)}分${String(seconds % 60).padStart(2, '0')}秒`;

export class Hud {
  private readonly logs: LogEntry[] = [];
  private errors = 0;
  private readonly root: HTMLElement;

  constructor(root: HTMLElement, private readonly action: (name: string, value?: string) => void) {
    this.root = root;
    root.innerHTML = `
      <section class="hud-panel" aria-label="計測 HUD">
        <div class="eyebrow"><span class="signal"></span> SIMULATOR / T1 BENCH</div>
        <h1>橋渡し接触ベンチ</h1>
        <div class="mode" id="mode"></div>
        <div class="section-title">環境プローブ</div>
        <div class="env-list" id="env-list">検証中…</div>
        <div class="section-title">フレーム計測</div>
        <div class="fps-row"><strong id="fps">—</strong><span>FPS</span><small id="low"></small></div>
        <dl class="readings" id="readings"></dl>
      </section>
      <button class="log-toggle" data-action="logs">エラーログ <span id="badge">0</span></button>
      <aside class="warning" id="warning" hidden></aside>
      <nav class="controls" aria-label="テスト操作">
        <label>更新頻度<select id="hz"><option value="120">120 Hz</option><option value="240">240 Hz</option></select></label>
        <label>描画 DPR<select id="dpr"><option value="1">1.0</option><option value="1.5">1.5</option><option value="2">2.0</option></select></label>
        <button data-action="session" id="session">Stop Session</button>
        <button data-action="dispose">Dispose Test (x10)</button>
        <button data-action="probe">Re-run EnvProbe</button>
        <button class="primary" data-action="report">Copy Report</button>
        <button data-action="crash">異常終了の疑似テスト</button>
        <details class="task-settings"><summary>試験設定</summary>
          <div class="settings-body">
            <label>Engine<select data-setting="engine"><option value="rapier">Rapier</option><option value="jolt">Jolt</option></select></label>
            <label>Stage<select data-setting="stage"><option value="A">A · Baseline</option><option value="B">B · Tuned</option></select></label>
            <label>爪厚<select data-setting="thickness"><option value="2">2 mm</option><option value="5">5 mm</option></select></label>
            <label>ケース<select data-setting="caseId">${['A','B','C','D','E'].map(v=>`<option value="${v}">T1-${v}</option>`).join('')}</select></label>
            <label>摂動<select data-setting="pattern">${[0,1,2,3,4].map(v=>`<option value="${v}">P${v}</option>`).join('')}</select></label>
            <label>推力<select data-setting="strength"><option value="0">弱</option><option value="1" selected>中</option><option value="2">強</option></select></label>
            <button data-action="single">Run Case</button><button data-action="suite">Run T1 Suite</button>
            <button data-action="manual">Manual</button><button data-action="idle">停止 / Reset</button><button data-action="results">試験結果</button>
            <button data-action="wire">Wireframe / CoM</button>
          </div>
        </details>
      </nav>
      <dialog id="log-dialog"><header><h2>エラーログ</h2><button data-action="close-log">閉じる</button></header><pre id="log-text"></pre></dialog>
      <dialog id="report-dialog"><header><h2>レポートをコピー</h2><button data-action="close-report">閉じる</button></header>
        <p>テキストを全選択してコピーしてください。</p><textarea id="report-text" readonly></textarea>
        <button data-action="select-report">全選択</button></dialog>
      <p class="toast" id="toast" role="status" hidden></p>`;
    root.addEventListener('click', event => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
      if (!button) return;
      const name = button.dataset.action!;
      if (name === 'logs') { this.el<HTMLDialogElement>('log-dialog').showModal(); this.refreshLogs(); }
      else if (name === 'close-log') this.el<HTMLDialogElement>('log-dialog').close();
      else if (name === 'close-report') this.el<HTMLDialogElement>('report-dialog').close();
      else if (name === 'select-report') this.el<HTMLTextAreaElement>('report-text').select();
      else this.action(name);
    });
    for (const name of ['hz', 'dpr']) {
      this.el<HTMLSelectElement>(name).addEventListener('change', event => this.action(name, (event.target as HTMLSelectElement).value));
    }
    for (const select of root.querySelectorAll<HTMLSelectElement>('[data-setting]')) {
      select.addEventListener('change', () => this.action('setting', select.dataset.setting + ':' + select.value));
    }
  }
  setSetting(name: string, value: string, disabled = false) {
    const select = this.root.querySelector<HTMLSelectElement>(`[data-setting="${name}"]`);
    if (select) { select.value = value; select.disabled = disabled; }
  }
  private el<T extends HTMLElement = HTMLElement>(id: string): T { return this.root.querySelector<T>('#' + id)!; }
  setDpr(value: number) {
    const select = this.el<HTMLSelectElement>('dpr');
    if (![...select.options].some(o => Number(o.value) === value)) select.add(new Option(value.toFixed(2) + ' (default)', String(value)));
    select.value = String(value);
  }
  log = (message: string, error = false) => {
    this.logs.push({ at: new Date().toISOString(), level: error ? 'error' : 'info', message });
    if (this.logs.length > 200) this.logs.shift();
    if (error) this.errors++;
    this.el('badge').textContent = String(this.errors);
    this.el('badge').classList.toggle('bad', this.errors > 0);
    this.refreshLogs();
  };
  getLogs() { return [...this.logs]; }
  private refreshLogs() {
    this.el('log-text').textContent = this.logs.map(l => `${l.at} [${l.level}] ${l.message}`).join('\n') || 'ログはありません。';
  }
  warning(previous: SessionSnapshot | null) {
    const box = this.el('warning');
    box.hidden = !previous;
    if (!previous) return;
    box.replaceChildren();
    const text = document.createElement('span');
    text.textContent = `前回セッションが ${duration(previous.elapsedSec)}で正常終了しませんでした（予期せぬ再読み込み・異常終了の記録あり）`;
    box.append(text);
    for (const [label, action] of [['直前ログをコピー', 'previous-copy'], ['クリア', 'previous-clear']]) {
      const button = document.createElement('button');
      button.textContent = label; button.dataset.action = action; box.append(button);
    }
  }
  update(state: HudState) {
    const { env, stats, gl } = state;
    this.el('mode').textContent = `${state.active ? '計測中' : '計測停止'} · ${state.hz} Hz · DPR ${state.dpr.toFixed(1)}` + (state.task ? '\n' + state.task.label + ' · ' + state.task.status : '');
    this.el('session').textContent = state.active ? 'Stop Session' : 'Start Session';
    const envList = this.el('env-list');
    if (env) {
      const wasm = env.wasm.ok ? `OK (Content-Type: ${env.wasm.contentType ?? 'なし'})` : '失敗';
      envList.textContent = [
        'WASM: ' + wasm,
        `SIMD: ${env.simd}`,
        'Worker Transferable: ' + (env.worker.ok ? 'OK' : '失敗'),
        `crossOriginIsolated: ${env.crossOriginIsolated}`,
        `SharedArrayBuffer: ${env.sharedArrayBuffer}`,
      ].join('\n');
    }
    this.el('fps').textContent = fmt(stats.averageFps);
    this.el('low').textContent = '1% low ' + fmt(stats.onePercentLowFps);
    const rows = [
      ['瞬時 FPS', fmt(stats.instantaneousFps)],
      ['Frame p50 / p95 / p99', [stats.frameMs.p50, stats.frameMs.p95, stats.frameMs.p99].map(n => fmt(n)).join(' / ') + ' ms'],
      ['最大フレーム', fmt(stats.frameMs.max) + ' ms'],
      ['Long >20 / >33.3 ms', `${stats.longFrames.over20} (${fmt(stats.longFrames.over20Percent)}%) / ${stats.longFrames.over33_3} (${fmt(stats.longFrames.over33_3Percent)}%)`],
      ['SubstepsClamp', String(stats.maxSubstepsReached)],
      ['Render ms', fmt(stats.renderMs, 2)],
      ['GLMem geo / tex / calls', gl ? `${gl.geometries} / ${gl.textures} / ${gl.calls}` : '—'],
      ['Physics step avg / p95 / max', typeof stats.physics.stepMs === 'string' ? PHYSICS_NA : [stats.physics.stepMs.avg,stats.physics.stepMs.p95,stats.physics.stepMs.max].map(n=>fmt(n,2)).join(' / ') + ' ms'],
      ['Frame physics avg / p95', typeof stats.physics.frameMs === 'string' ? '—' : [stats.physics.frameMs.avg,stats.physics.frameMs.p95].map(n=>fmt(n,2)).join(' / ') + ' ms'],
      ['Penetrations / Flyaways', `${stats.physics.penetrations} / ${stats.physics.flyaways}`],
      ['MaxJointDev (mm)', typeof stats.physics.jointDeviation === 'number' ? fmt(stats.physics.jointDeviation,2) : PHYSICS_NA],
      ['Friction', fmt(stats.physics.lastFriction,2)],
      ['経過時間', duration(state.elapsed)],
    ];
    this.el('readings').innerHTML = rows.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('');
  }
  showReport(text: string) {
    const dialog = this.el<HTMLDialogElement>('report-dialog');
    const area = this.el<HTMLTextAreaElement>('report-text');
    area.value = text;
    if (!dialog.open) dialog.showModal();
    area.focus(); area.select();
  }
  private toastTimer = 0;
  toast(message: string) {
    const node = this.el('toast');
    node.textContent = message; node.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => { node.hidden = true; }, 3500);
  }
  async copy(text: string) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
      this.toast('コピーしました');
    } catch { this.showReport(text); }
  }
}
