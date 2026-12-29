import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Compare the current adapter with the repository's original adapter in memory.
const baseline=execFileSync('git',['show','HEAD:src/engines/rapier/bridgeAdapter.ts'],{encoding:'utf8'});
const pkg=new URL('../node_modules/@dimforge/rapier3d-simd/',import.meta.url);
const gluePath=fileURLToPath(new URL('rapier_wasm3d_bg.js',pkg));
const bundle=await build({stdin:{contents:`import * as R from ${JSON.stringify(fileURLToPath(new URL('rapier.js',pkg)))};
  import * as glue from ${JSON.stringify(gluePath)}; export { R, glue };
  export { RapierBridgeAdapter as Current } from './src/engines/rapier/bridgeAdapter';
  export { RapierBridgeAdapter as Baseline } from 'baseline-adapter';
  export { ScenarioRun, suiteTrials } from './src/config/scenarios';`,resolveDir:process.cwd(),loader:'ts'},
  bundle:true,platform:'node',format:'esm',write:false,plugins:[{name:'baseline',setup(b) {
    b.onResolve({filter:/^baseline-adapter$/},()=>({path:'baseline',namespace:'baseline'}));
    b.onLoad({filter:/.*/,namespace:'baseline'},()=>({contents:baseline,loader:'ts',resolveDir:resolve('src/engines/rapier')}));
    b.onResolve({filter:/^\.\/rapier_wasm3d$/},()=>({path:gluePath}));
  }}]});
const {R,glue,Current,Baseline,ScenarioRun,suiteTrials}=await import('data:text/javascript;base64,'+
  Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const {instance}=await WebAssembly.instantiate(await readFile(new URL('rapier_wasm3d_bg.wasm',pkg)),{'./rapier_wasm3d_bg.js':glue});
glue.__wbg_set_wasm(instance.exports);
function run(Adapter,stage,hz,trial) {
  const adapter=new Adapter(R,stage,stage==='A'?2:5);
  try {
    adapter.reset(trial.pattern,trial.caseId);
    const scenario=new ScenarioRun(trial);
    for (let i=0;i<15*hz;i++) {
      adapter.command(scenario.command(),1/hz); adapter.step(1/hz);
      const result=scenario.observe(adapter.measure(),1/hz);
      if (result) {
        for (const key of ['stepAvgMs','stepP95Ms','stepMaxMs']) delete result.values[key];
        return result;
      }
    }
    throw new Error('Scenario did not finish');
  } finally { adapter.dispose(); }
}
for (const stage of ['A','B']) for (const hz of [120,240]) {
  for (const trial of suiteTrials()) assert.deepEqual(run(Current,stage,hz,trial),run(Baseline,stage,hz,trial));
  console.log(JSON.stringify({stage,hz,matchingRuns:suiteTrials().length}));
}
