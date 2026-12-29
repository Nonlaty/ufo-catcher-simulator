import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import initJolt from 'jolt-physics/wasm';

const bundle=await build({stdin:{contents:"export { PlushRigidAdapter } from './src/engines/jolt/plushRigidAdapter';",
  resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'esm',write:false});
const {PlushRigidAdapter}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const j=await initJolt({wasmBinary:await readFile(new URL(import.meta.resolve('jolt-physics/jolt-physics.wasm.wasm')))});
const adapter=new PlushRigidAdapter(j), force=new j.Vec3(), free=[], calibration=[];
let inertiaAudit;
try {
  for (const hz of [120,240]) for (const sign of [-1]) {
    adapter.reset(0,1,0);
    // Isolated calibration: equal and opposite forces on core and pad, gravity off.
    // These accesses are diagnostic only and do not drive the application.
    const system=adapter.system, bi=system.GetBodyInterface();
    force.Set(0,0,0); system.SetGravity(force);
    const fixed=['floor','pit','shield'].map(name=>new j.BodyID(adapter.bodies.get(name).GetID().GetIndexAndSequenceNumber()));
    for (const id of fixed) bi.RemoveBody(id);
    const pad=new j.BodyID(adapter.bodies.get('plush0-pad0').GetID().GetIndexAndSequenceNumber());
    const core=new j.BodyID(adapter.bodies.get('plush0-core').GetID().GetIndexAndSequenceNumber());
    let sum=0, physical=0, min=Infinity, max=-Infinity, n=0;
    for (let i=0;i<3*hz;i++) {
      const r=adapter.bodies.get('plush0-core').GetRotation();
      const x=r.GetX(), y=r.GetY(), z=r.GetZ(), w=r.GetW();
      const axis=[1-2*(y*y+z*z),2*(x*y+w*z),2*(x*z-w*y)];
      force.Set(sign*axis[0],sign*axis[1],sign*axis[2]); bi.AddForce(pad,force,j.EActivation_Activate);
      force.Set(-sign*axis[0],-sign*axis[1],-sign*axis[2]); bi.AddForce(core,force,j.EActivation_Activate);
      if (process.argv.includes('--trace') && i===0) console.error(JSON.stringify({hz,padId:pad.GetIndexAndSequenceNumber(),
        coreId:core.GetIndexAndSequenceNumber(),padForce:adapter.bodies.get('plush0-pad0').GetAccumulatedForce().GetX(),
        coreForce:adapter.bodies.get('plush0-core').GetAccumulatedForce().GetX()}));
      adapter.iface.Step(1/hz,1);
      if (i>=2*hz) {
        const mm=1000*adapter.pads[0].joint.GetCurrentPosition();
        const c=adapter.bodies.get('plush0-core'), b=adapter.bodies.get('plush0-pad0');
        const q=c.GetRotation(), x=q.GetX(), y=q.GetY(), z=q.GetZ(), w=q.GetW();
        const axis=[1-2*(y*y+z*z),2*(x*y+w*z),2*(x*z-w*y)];
        const a0=c.GetPosition(), a=[a0.GetX(),a0.GetY(),a0.GetZ()], t=b.GetPosition();
        physical+=(.026-((t.GetX()-a[0])*axis[0]+(t.GetY()-a[1])*axis[1]+(t.GetZ()-a[2])*axis[2]))*1000;
        sum+=mm; min=Math.min(min,mm); max=Math.max(max,mm); n++;
      }
    }
    calibration.push({hz,sign,forceN:1,meanSliderMm:sum/n,physicalCompressionMm:physical/n,minMm:min,maxMm:max});
    for (const id of fixed) { bi.AddBody(id,j.EActivation_DontActivate); j.destroy(id); }
    j.destroy(pad); j.destroy(core);
  }
  for (let i=0;i<10;i++) {
    adapter.reset(i%5,3,0);
    if (i===0) inertiaAudit=Object.fromEntries(Object.entries(adapter.auditInfo().inertia)
      .filter(([id])=>id.startsWith('plush0-')));
    adapter.command({x:0,z:0,y:'down',targetY:.152,open:true,torque:.2});
    for (let n=0;n<30;n++) adapter.step(1/120);
    const invalid=Object.entries(adapter.auditInfo().inertia).filter(([,v])=>!v.valid);
    if (invalid.length) throw new Error('Invalid inertia '+JSON.stringify(invalid));
    adapter.dispose(); free.push(j.JoltInterface.prototype.sGetFreeMemory());
  }
} finally { adapter.dispose(); j.destroy(force); }
console.log(JSON.stringify({calibration,inertiaAudit,freeAfterDispose:free,heapBytes:j.HEAPU8.buffer.byteLength,
  stableFreeAfterWarmup:new Set(free.slice(2)).size===1}));
