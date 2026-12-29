import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import initJolt from 'jolt-physics/wasm';

const bundle=await build({stdin:{contents:`export { JoltBridgeAdapter } from './src/engines/jolt/bridgeAdapter';
  export { ScenarioRun, suiteTrials } from './src/config/scenarios';`,resolveDir:process.cwd(),loader:'ts'},
  bundle:true,platform:'node',format:'esm',write:false});
const {JoltBridgeAdapter,ScenarioRun}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const jolt=await initJolt({wasmBinary:await readFile('node_modules/jolt-physics/dist/jolt-physics.wasm.wasm')});
const b120Stops=[];
for (const stage of ['A','B']) for (const hz of [120,240]) for (const strength of [0,1,2]) {
  const adapter=new JoltBridgeAdapter(jolt,stage,stage==='A'?2:5), dt=1/hz;
  const run=new ScenarioRun({caseId:'A',pattern:0,strength});
  const armMass=adapter.settings.armMass;
  const momentum=()=>[...['head','left','right']].map(id=>adapter.bodies.get(id).GetLinearVelocity().GetY())
    .reduce((sum,v,i)=>sum+v*(i===0?1.2:armMass),0);
  const armMomentum=()=>armMass*(adapter.bodies.get('left').GetLinearVelocity().GetY()+adapter.bodies.get('right').GetLinearVelocity().GetY());
  const samples=[]; let result;
  try {
    for (let step=0;step<4*hz;step++) {
      const prev=momentum(), damp=-.05*armMomentum();
      adapter.command(run.command(),dt); adapter.step(dt);
      result??=run.observe(adapter.measure(),dt);
      const curr=momentum(), motor=adapter.slide.GetTotalLambdaMotor()/dt,
        limits=adapter.slide.GetTotalLambdaPositionLimits()/dt, grav=2*armMass*(-9.81);
      const pairs=[...adapter.contactPairs].filter(p=>p.split(' / ').some(n=>['head','left','right'].includes(n)));
      samples.push({step,t:(step+1)*dt,contact:pairs.length>0,delta:(curr-prev)/dt,motor,limits,grav,damp,
        plus:(curr-prev)/dt-motor-limits-grav-damp,minus:(curr-prev)/dt+motor+limits-grav-damp,
        forceY:adapter.measure().forceY,filtered:adapter.measure().filteredForceY,stopped:adapter.measure().stopped});
    }
    const air=samples.filter(s=>!s.contact && s.t>.6 && s.t<1.2 && Math.abs(s.limits)<.01);
    const rms=k=>Math.sqrt(air.reduce((a,s)=>a+s[k]**2,0)/Math.max(1,air.length));
    const stop=samples.find(s=>s.stopped);
    const airMax=Math.max(0,...air.map(s=>Math.abs(s.plus)));
    assert.ok(air.length>0 && airMax<.1 && rms('minus')>1);
    if (stage==='B' && hz===120) b120Stops.push(result?.values.stopForceN);
    console.log(JSON.stringify({stage,hz,strength,airN:air.length,airRms: rms('plus'),airMax,
      reversedSignRms:rms('minus'),stopForceN:result?.values.stopForceN??null,stop:stop??null}));
  } finally { adapter.dispose(); }
}
assert.ok(b120Stops.length===3 && b120Stops[0]<b120Stops[1] && b120Stops[1]<b120Stops[2]);
assert.ok(b120Stops.every((v,i)=>typeof v==='number' && Math.abs(v-(8.3164+4*i))<.4));

// Drive past the slider's lower limit away from the test objects to identify its sign.
{
  const adapter=new JoltBridgeAdapter(jolt,'B',5), dt=1/120;
  const momentum=()=>['head','left','right'].reduce((s,id,i)=>s+adapter.bodies.get(id).GetLinearVelocity().GetY()*(i===0?1.2:.22),0);
  const samples=[];
  try {
    for (let i=0;i<480;i++) {
      const prev=momentum();
      adapter.command({x:.45,z:.45,y:'down',left:Math.PI*40/180,right:Math.PI*40/180,strength:2,targetY:0},dt);
      adapter.step(dt);
      const motor=adapter.slide.GetTotalLambdaMotor()/dt, limit=adapter.slide.GetTotalLambdaPositionLimits()/dt;
      if (Math.abs(limit)>.1 && ![...adapter.contactPairs].some(p=>p.split(' / ').some(n=>['head','left','right'].includes(n)))) {
        const delta=(momentum()-prev)/dt, grav=2*.22*(-9.81);
        samples.push({motor,limit,delta,plus:delta-motor-limit-grav,minus:delta-motor+limit-grav});
      }
    }
    const rms=k=>Math.sqrt(samples.reduce((a,s)=>a+s[k]**2,0)/Math.max(1,samples.length));
    assert.ok(samples.length>0 && rms('plus')<.1 && rms('minus')>1);
    console.log(JSON.stringify({limitSignTest:{samples:samples.length,example:samples.at(-1),rmsPlus:rms('plus'),rmsMinus:rms('minus')}}));
  } finally { adapter.dispose(); }
}
