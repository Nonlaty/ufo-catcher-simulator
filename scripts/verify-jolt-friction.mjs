import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import initJolt from 'jolt-physics/wasm';

// Override only the box/silicone coefficient in an in-memory test bundle.
const bundle=await build({stdin:{contents:`export { JoltBridgeAdapter } from './src/engines/jolt/bridgeAdapter';
  export { ScenarioRun } from './src/config/scenarios';`,resolveDir:process.cwd(),loader:'ts'},
  bundle:true,platform:'node',format:'esm',write:false,plugins:[{name:'friction-test',setup(b) {
    b.onLoad({filter:/[\\/]engines[\\/]jolt[\\/]bridgeAdapter\.ts$/},async ({path})=>{
      let contents=await readFile(path,'utf8');
      const original='const friction=this.pairFriction(a,b);';
      assert.ok(contents.includes(original));
      contents=contents.replace(original,`const friction=(a==='box'&&b==='silicone'||b==='box'&&a==='silicone')
        ? globalThis.__testFriction : this.pairFriction(a,b);`);
      const assignment='settings.mCombinedFriction=friction;';
      assert.ok(contents.includes(assignment));
      contents=contents.replace(assignment,assignment+`\n      if (a==='box'&&b==='silicone'||b==='box'&&a==='silicone')
        globalThis.__frictionReadback.push(settings.mCombinedFriction);`);
      return {contents,loader:'ts'};
    });
  }}]});
const {JoltBridgeAdapter,ScenarioRun}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const jolt=await initJolt({wasmBinary:await readFile('node_modules/jolt-physics/dist/jolt-physics.wasm.wasm')});
for (const friction of [.9,.1]) {
  globalThis.__testFriction=friction; globalThis.__frictionReadback=[];
  const adapter=new JoltBridgeAdapter(jolt,'B',5), run=new ScenarioRun({caseId:'D',pattern:0,strength:1});
  try {
    adapter.reset(0,'D'); let result;
    for (let i=0;i<120*12 && !result;i++) {
      adapter.command(run.command(),1/120); adapter.step(1/120); result=run.observe(adapter.measure(),1/120);
    }
    assert.ok(result && globalThis.__frictionReadback.length>0);
    assert.ok(globalThis.__frictionReadback.every(v=>Math.abs(v-friction)<1e-6));
    console.log(JSON.stringify({friction,callbacks:globalThis.__frictionReadback.length,
      readback:globalThis.__frictionReadback[0],yawMaxDeg:result.values.yawMaxDeg,slipMm:result.values.slipMm,
      maxDepthMm:result.values.maxDepthMm,passed:result.passed}));
  } finally { adapter.dispose(); }
}
