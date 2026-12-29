import './style.css';
import { SceneRenderer } from './core/renderer';
import { FixedRunner } from './core/runner';
import { Metrics } from './core/metrics';
import { CrashWatch } from './core/crashWatch';
import { runEnvironmentProbe } from './core/envProbe';
import type { EnvironmentProbe } from './core/types';
import { Hud } from './ui/hud';
import { TaskOne } from './task1';
import { TaskTwo } from './task2';
import type { TestSuiteId } from './core/types';

const metrics = new Metrics();
let scene: SceneRenderer | null = null;
let runner: FixedRunner | null = null;
let env: EnvironmentProbe | null = null;
let probing = false;
let active = false;
let lastDispose: ReturnType<SceneRenderer['disposeTest']> | null = null;
const hud = new Hud(document.querySelector<HTMLElement>('#hud')!, (name, value) => { void handleAction(name, value); });
const watch = new CrashWatch(hud.log);
const query = new URLSearchParams(location.search);
let test:TestSuiteId = query.get('test')==='t2'?'t2':'t1';
let bridgeEngine:'rapier'|'jolt' = query.get('engine')==='jolt'?'jolt':'rapier';
let task:TaskOne|TaskTwo = test==='t2' ? new TaskTwo(() => scene,hud) : new TaskOne(() => scene,hud,bridgeEngine);
hud.setTest(test);
hud.warning(watch.previous);

window.addEventListener('error', event => hud.log(event.error?.stack ?? event.message ?? 'Window error', true));
window.addEventListener('unhandledrejection', event => hud.log('Unhandled rejection: ' + String(event.reason?.stack ?? event.reason), true));

function refresh() {
  const stats = metrics.recentStats();
  const gl = scene?.stats() ?? null;
  if (active) watch.update(stats.instantaneousFps, gl?.geometries ?? 0, gl?.textures ?? 0, hud.getLogs());
  hud.update({ hz: runner?.hz ?? 120, dpr: scene?.getDpr() ?? 1, active, elapsed: watch.elapsed(), env, stats, gl, task: task.state() });
}

async function probe() {
  if (probing) return;
  probing = true;
  hud.toast('環境を検証しています');
  try {
    env = await runEnvironmentProbe(message => hud.log(message, true));
    if (!env.wasm.ok) hud.log('WASM: ' + (env.wasm.error ?? 'add result mismatch'), true);
    if (!env.worker.ok) hud.log('Worker: ' + (env.worker.error ?? 'transfer failed'), true);
    hud.toast('環境検証が完了しました');
  } catch (error) { hud.log('EnvProbe: ' + String(error), true); }
  finally { probing = false; refresh(); }
}

function report() {
  const data = {
    generatedAt: new Date().toISOString(),
    userAgent: navigator.userAgent,
    screen: { width: screen.width, height: screen.height, viewportWidth: innerWidth, viewportHeight: innerHeight, dpr: devicePixelRatio },
    configuration: { hz: runner?.hz ?? 120, renderDpr: scene?.getDpr() ?? null, active },
    environment: env,
    performance: metrics.report(),
    disposeTest: lastDispose,
    previousSession: watch.previous,
    [test === 't1' ? 'task1' : 'task2']: task.report(),
    logs: hud.getLogs(),
  };
  return '# UFO Catcher ' + test.toUpperCase() + ' Report\n\n' + task.table() + '\n\n```json\n' + JSON.stringify(data, null, 2) + '\n```';
}

async function switchTest(next:TestSuiteId) {
  if (next===test) return;
  if (task instanceof TaskOne) bridgeEngine=task.engine;
  task.dispose();
  test=next;
  // Release the previous scene's GPU resources before loading the new world.
  scene?.setPlush([]);
  task=next==='t2'?new TaskTwo(()=>scene,hud):new TaskOne(()=>scene,hud,bridgeEngine);
  runner?.setHz(task.hz);
  const hzSelect=document.querySelector<HTMLSelectElement>('#hz');
  if (hzSelect) hzSelect.value=String(task.hz);
  hud.setTest(next);
  const url=new URL(location.href); url.searchParams.set('test',next);
  if (next==='t2') url.searchParams.set('engine','jolt');
  else url.searchParams.set('engine',bridgeEngine);
  history.replaceState(null,'',url);
  refresh();
  await task.init();
}

async function handleAction(name: string, value?: string) {
  try {
    switch (name) {
      case 'setting':
        if (value==='test:t1'||value==='test:t2') { await switchTest(value.slice(5) as TestSuiteId); break; }
        task.action(name,value);
        break;
      case 'hz':
        if (value === '120' || value === '240') { task.hz=Number(value) as 120 | 240; runner?.setHz(task.hz); }
        break;
      case 'dpr':
        if (value) scene?.setDpr(Number(value));
        break;
      case 'session':
        if (active) { watch.stop(); active = false; hud.log('Session stopped'); }
        else { metrics.reset(); watch.start(); active = true; hud.log('Session started'); }
        break;
      case 'dispose':
        if (!scene) { hud.toast('WebGL2 が利用できません'); break; }
        if (task instanceof TaskTwo) {
          const physics=task.disposeTest();
          if (physics) hud.log('T2 Jolt dispose x10: '+(physics.stable?'OK':'空きメモリ変動あり'),!physics.stable);
        }
        lastDispose = scene.disposeTest();
        {
          const { before, after, maxGeometries, maxTextures } = lastDispose;
          const ok = maxGeometries <= before.geometries && maxTextures <= before.textures;
          const message = `Dispose x10: ${ok ? 'OK' : '増加あり'} · geometries ${before.geometries} → ${after.geometries} (max ${maxGeometries}) · textures ${before.textures} → ${after.textures} (max ${maxTextures})`;
          hud.log(message, !ok); hud.toast(message);
        }
        break;
      case 'probe': await probe(); break;
      case 'report': await hud.copy(report()); break;
      case 'crash': watch.simulateReload(); break;
      case 'previous-copy': await hud.copy('# Previous session\n\n```json\n' + JSON.stringify(watch.previous, null, 2) + '\n```'); break;
      case 'previous-clear': watch.clearPrevious(); hud.warning(null); break;
      default: task.action(name,value);
    }
    refresh();
  } catch (error) { hud.log('操作エラー: ' + String(error), true); }
}

try {
  scene = new SceneRenderer(document.querySelector<HTMLElement>('#scene')!, hud.log);
  runner = new FixedRunner(
    (_time, dt) => task.tick(dt),
    alpha => { task.render(alpha); return scene!.render(); },
    () => scene!.stats(),
    sample => { if (active) metrics.add(sample); },
  );
  hud.setDpr(scene.getDpr());
  runner.start();
} catch (error) {
  hud.log('Renderer: ' + String(error), true);
  const message = document.createElement('p');
  message.className = 'scene-error';
  message.textContent = 'WebGL2 の初期化に失敗しました。エラーログを確認してください。';
  document.querySelector('#scene')!.append(message);
}
watch.start();
active = true;
refresh();
void probe();
void task.init();
// Refresh the HUD independently of the render rate.
window.setInterval(refresh, 250);
