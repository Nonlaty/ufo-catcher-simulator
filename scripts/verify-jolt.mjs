import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import initJolt from 'jolt-physics/wasm';

// Run the actual shared scenarios with the single-thread WASM in Node.
const bundle=await build({stdin:{contents:`export { JoltBridgeAdapter } from './src/engines/jolt/bridgeAdapter';
  export { ScenarioRun, suiteTrials } from './src/config/scenarios';
  export { finishSuiteChecks } from './src/core/suiteChecks';`,resolveDir:process.cwd(),loader:'ts'},
  bundle:true,platform:'node',format:'esm',write:false});
const {JoltBridgeAdapter,ScenarioRun,suiteTrials,finishSuiteChecks}=await import('data:text/javascript;base64,'+
  Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const jolt=await initJolt({wasmBinary:await readFile('node_modules/jolt-physics/dist/jolt-physics.wasm.wasm')});
const smoke=process.argv.includes('--smoke');
const trace=process.argv.includes('--trace');
const thickness=process.argv.includes('--thin')?2:5;
const option=name=>process.argv.find(a=>a.startsWith('--'+name+'='))?.split('=')[1];
const selectedCase=option('case'), selectedStage=option('stage'), selectedHz=Number(option('hz'));
for (const stage of (selectedStage?[selectedStage]:smoke?['A']:['A','B'])) for (const hz of (selectedHz?[selectedHz]:smoke?[120]:[120,240])) {
  const adapter=new JoltBridgeAdapter(jolt,stage,stage==='A'?2:thickness);
  const results=[], free=[];
  try {
    for (const trial of (selectedCase?suiteTrials().filter(t=>t.caseId===selectedCase && t.pattern===0).slice(0,3):smoke?suiteTrials().slice(0,1):suiteTrials())) {
      adapter.reset(trial.pattern,trial.caseId);
      const run=new ScenarioRun(trial); let result=null;
      for (let step=0;step<15*hz && !result;step++) {
        adapter.command(run.command(),1/hz); adapter.step(1/hz); result=run.observe(adapter.measure(),1/hz);
        if (trace && [60,65,70,75,80,85,90,95,100,110,120].includes(step)) {
          const m=adapter.measure(); console.error(JSON.stringify({step,headY:m.headY,cmdY:m.commandedY,
            stopped:m.stopped,force:m.forceY,filtered:m.filteredForceY,contacts:m.contacts,parameters:adapter.parameters()}));
        }
        if (selectedCase && process.argv.includes('--timeline') && step%Math.round(hz*.25)===0) {
          const m=adapter.measure(), p=adapter.poses();
          console.log(JSON.stringify({t:step/hz,head:m.headY,cmd:m.commandedY,stopped:m.stopped,
            force:m.forceY,filtered:m.filteredForceY,box:m.box.position,left:p.left,right:p.right,
            depth:m.maxDepth,contacts:m.contacts,hinges:adapter.parameters().hingeAngles}));
        }
      }
      if (!result) throw new Error('Scenario did not finish: '+JSON.stringify(trial));
      results.push(result);
      if (selectedCase) console.log(JSON.stringify({trial,checks:result.checks,values:result.values,parameters:adapter.parameters()}));
      free.push(adapter.auditInfo().freeBytes);
    }
    if (!smoke && !selectedCase) finishSuiteChecks(results);
    const stopForceN=Object.fromEntries([0,1,2].map(strength=>[strength,
      results.slice(2).find(r=>r.caseId==='A'&&r.pattern===0&&r.strength===strength)?.values.stopForceN??null]));
    console.log(JSON.stringify({stage,hz,thickness:stage==='A'?2:thickness,runs:results.length,pass:results.filter(r=>r.passed).length,
      cases:Object.fromEntries(['A','B','C','D','E'].map(id=>[id,results.filter(r=>r.caseId===id&&r.passed).length])),
      stopForceNP0:stopForceN,
      heapBytes:jolt.HEAPU8.buffer.byteLength,freeFirst:free[0],freeLast:free.at(-1),
      freeMin:Math.min(...free),freeMax:Math.max(...free),
      ...(smoke?{results}:{}),...(process.argv.includes('--audit')?{audit:adapter.auditInfo()}:{})}));
  } finally { adapter.dispose(); }
}
