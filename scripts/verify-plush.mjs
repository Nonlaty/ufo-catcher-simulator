import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import initJolt from 'jolt-physics/wasm';

const bundle=await build({stdin:{contents:`
  export { PlushRigidAdapter } from './src/engines/jolt/plushRigidAdapter';
  export { PlushScenario, plushTrials } from './src/config/plushScenarios';
`,resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'esm',write:false});
const {PlushRigidAdapter,PlushScenario,plushTrials}=await import('data:text/javascript;base64,'+
  Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const j=await initJolt({wasmBinary:await readFile(new URL(import.meta.resolve('jolt-physics/jolt-physics.wasm.wasm')))});
const hz=Number(process.argv.find(a=>a.startsWith('--hz='))?.split('=')[1]??120);
const smoke=process.argv.includes('--smoke'), stress=process.argv.includes('--stress');
const adapter=new PlushRigidAdapter(j,process.argv.includes('--silicone')?'silicone':'metal',
  process.argv.includes('--reverse')?Math.PI/3:0);
const free=[], results=[], times=[], heap=[];
try {
  if (stress) {
    adapter.reset(0,3,0);
    let run=new PlushScenario({caseId:'B',pattern:0}), cycles=0, batchMs=0, batchSteps=0;
    const start=performance.now();
    for (let step=0;step<60*hz;step++) {
      if (!batchSteps) batchMs=performance.now();
      adapter.command(run.command()); adapter.step(1/hz);
      const m=adapter.measure(), preparing=!run.prepared, result=run.observe(m,1/hz);
      if (preparing&&run.prepared) adapter.captureRest();
      times.push(m.stepMs); batchSteps++;
      if (batchSteps===32) { free.push((performance.now()-batchMs)/batchSteps); batchSteps=0; }
      if (result) { results.push(result); cycles++; heap.push(j.HEAPU8.buffer.byteLength); run=new PlushScenario({caseId:'B',pattern:0}); }
    }
    const sorted=[...free].sort((a,b)=>a-b);
    console.log(JSON.stringify({stressSeconds:60,cycles,graspedCycles:results.filter(r=>r.checks.lifted).length,elapsedMs:performance.now()-start,
      batchWallMsPerStep:{avg:free.reduce((a,b)=>a+b,0)/free.length,p95:sorted[Math.ceil(sorted.length*.95)-1],max:sorted.at(-1)},
      heapAtCycleEnd:heap}));
  } else for (const trial of smoke?[{caseId:'A',pattern:0}]:[
    {caseId:'A',pattern:0},{caseId:'A',pattern:0},...plushTrials()]) {
    adapter.reset(trial.pattern,1,trial.caseId==='C'?-.04:0);
    const run=new PlushScenario(trial); let result=null;
    let peak=0;
    const start=performance.now();
    for (let step=0;step<16*hz&&!result;step++) {
      adapter.command(run.command()); adapter.step(1/hz);
      const preparing=!run.prepared; result=run.observe(adapter.measure(),1/hz);
      if (preparing&&run.prepared) adapter.captureRest();
      if (process.argv.includes('--trace')&&step%Math.round(hz/4)===0)
        console.log(JSON.stringify({t:step/hz,...adapter.measure()}));
      if (process.argv.includes('--peaks')&&adapter.measure().compressionMm>peak+1) {
        peak=adapter.measure().compressionMm;
        console.error(JSON.stringify({trial,t:step/hz,compression:peak,joint:adapter.measure().jointDevMm,
          pads:adapter.pads.slice(0,4).map(p=>p.joint.GetCurrentPosition()*1000),
          angles:adapter.measure().hingeAngles,com:adapter.measure().com}));
      }
      times.push(adapter.measure().stepMs);
    }
    if (!result) throw new Error('Scenario timed out '+JSON.stringify(trial));
    results.push(result); heap.push(j.HEAPU8.buffer.byteLength);
    if (smoke||stress) console.log(JSON.stringify({result,audit:adapter.auditInfo(),elapsedMs:performance.now()-start}));
  }
  if (!smoke&&!stress&&results.length>=2) {
    const a=results[0].finalCom,b=results[1].finalCom, difference=Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)*1000;
    for (const r of results.slice(0,2)) { r.values.reproDifferenceMm=difference; r.checks.reproducible=difference<.5; r.passed=Object.values(r.checks).every(Boolean); }
  }
} finally { adapter.dispose(); }
times.sort((a,b)=>a-b);
console.log(JSON.stringify({hz,stress,runs:results.length,pass:results.filter(r=>r.passed).length,
  cases:Object.fromEntries(['A','B','C'].map(c=>[c,results.filter(r=>r.caseId===c&&r.passed).length])),
  ...(stress?{}:{results}),stepMs:{avg:times.reduce((a,b)=>a+b,0)/times.length,p95:times[Math.ceil(times.length*.95)-1],max:times.at(-1)},
  heap,freeAfterDispose:j.JoltInterface.prototype.sGetFreeMemory()}));
