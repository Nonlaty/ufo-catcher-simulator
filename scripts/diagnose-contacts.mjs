import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Bundle the same bindings used by the app, then initialize their shared glue.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = path.join(root, 'node_modules/@dimforge/rapier3d-simd');
const gluePath = path.join(pkg, 'rapier_wasm3d_bg.js');
const legacy = process.argv.includes('--legacy');
function replaceOnce(source, from, to) {
  if (!source.includes(from)) throw new Error('Legacy diagnostic source no longer matches: '+from);
  return source.replace(from,to);
}
const result = await build({
  stdin: { contents: `import * as R from ${JSON.stringify(path.join(pkg,'rapier.js'))};
    import * as glue from ${JSON.stringify(gluePath)};
    export { R, glue }; export { RapierBridgeAdapter } from './src/engines/rapier/bridgeAdapter';
    export { ScenarioRun } from './src/config/scenarios';`, resolveDir: root, loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', write: false,
  plugins: [{ name: 'rapier-glue', setup(builder) {
    builder.onResolve({ filter: /^\.\/rapier_wasm3d$/ }, () => ({ path: gluePath }));
    // Recreate the pre-fix initial conditions in the diagnostic bundle only.
    if (legacy) builder.onLoad({filter: /(?:bridgeAdapter|scenarios)\.ts$/}, async ({path: file}) => {
      let source=await readFile(file,'utf8');
      if (file.endsWith('bridgeAdapter.ts')) {
        source=replaceOnce(source,"caseId === 'C' ? .222 : 0; this.gz = caseId === 'C' ? -.074", "caseId === 'C' ? .21 : 0; this.gz = caseId === 'C' ? -.055");
        source=replaceOnce(source,"const rot = mul(axisAngle('y', sign * Math.PI/60), axisAngle('x', caseId === 'C' ? Math.PI/6 : 0));",
          "const rot = mul(axisAngle('y', sign * Math.PI/60), mul(axisAngle('x', caseId === 'C' ? Math.PI/6 : 0), axisAngle('z', caseId === 'E' && pattern === 0 ? .03 : 0)));");
        source=replaceOnce(source,"const boxY = caseId === 'C' ? .249 : c.barY+c.barRadius+h.y+.001;",
          "const boxY = c.barY+c.barRadius+(caseId === 'C' ? h.y*Math.cos(Math.PI/6)+h.z*Math.sin(Math.PI/6) : h.y)+.001;");
        source=replaceOnce(source,"(caseId === 'C' ? .004 : 0)+sign*.003, boxY, (caseId === 'C' ? -.019 : 0)+sign*.003",'sign*.003, boxY, sign*.003');
      } else {
        const start=source.indexOf("    if (id === 'C') return"), end=source.indexOf("    if (this.time < .5",start);
        if (start<0 || end<0) throw new Error('Legacy C command no longer matches');
        source=source.slice(0,start)+"    if (id === 'C') return { ...cmd, x: .21, z: -.055, y: this.time < 2 ? 'down' : 'up' };\n"+source.slice(end);
        source=replaceOnce(source,"this.trial.caseId === 'C' ? 1.6 : .5","this.trial.caseId === 'C' ? 0 : .5");
      }
      return {contents:source,loader:'ts'};
    });
  } }],
});
const module = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));
const { instance } = await WebAssembly.instantiate(await readFile(path.join(pkg,'rapier_wasm3d_bg.wasm')), {
  './rapier_wasm3d_bg.js': module.glue,
});
module.glue.__wbg_set_wasm(instance.exports);

function worldPoint(collider, v) {
  if (!v) return null;
  const q=collider.rotation(), p=collider.translation();
  const x=2*(q.y*v.z-q.z*v.y), y=2*(q.z*v.x-q.x*v.z), z=2*(q.x*v.y-q.y*v.x);
  return { x:p.x+v.x+q.w*x+q.y*z-q.z*y, y:p.y+v.y+q.w*y+q.z*x-q.x*z, z:p.z+v.z+q.w*z+q.x*y-q.y*x };
}
const settling = process.argv.includes('--settle');
const configs = process.argv.slice(2).filter(v=>v!=='--settle' && v!=='--legacy');
const trials = configs.length ? configs.map(v=>{const [stage,hz,id,pattern,strength]=v.split(':'); return {stage,hz:Number(hz),id,pattern:Number(pattern),strength:strength===undefined?undefined:Number(strength)};})
  : ['A:120:C:0','B:120:E:0',...Array.from({length:5},(_,p)=>`B:120:C:${p}`)].map(v=>{const [stage,hz,id,pattern]=v.split(':'); return {stage,hz:Number(hz),id,pattern:Number(pattern)};});
for (const {stage,hz,id,pattern,strength} of trials) {
  const adapter = new module.RapierBridgeAdapter(module.R,stage,stage==='B'?5:2);
  adapter.reset(pattern,id);
  const run = new module.ScenarioRun({caseId:id,pattern,strength:strength ?? (id==='C'?2:1)});
  const world=adapter.world, original=world.contactPair.bind(world), summaries={};
  const names=new Map(adapter.contacts.map((c,i)=>[c.handle,adapter.visuals.filter(v=>v.id!=='gantry')[i]?.id ?? String(i)]));
  let step=0;
  const samples=[];
  world.contactPair=(a,b,callback)=>original(a,b,(m,flipped)=>{
    const nameA=names.get(a.handle), nameB=names.get(b.handle), pair=[nameA,nameB].sort().join(' / ');
    const first=flipped?b:a, second=flipped?a:b;
    for (let i=0;i<m.numContacts();i++) {
      const dist=m.contactDist(i);
      const entry=summaries[pair] ??= { minContact:null, minSolver:null, contacts:0 };
      entry.contacts++;
      if (!entry.minContact || dist<entry.minContact.dist) entry.minContact={step, timeSec:step/hz, dist,
        normal:{...m.normal()}, flipped, first:nameA===nameB?nameA:names.get(first.handle),
        point1:worldPoint(first,m.localContactPoint1(i)), point2:worldPoint(second,m.localContactPoint2(i)),
        freshDistance:a.contactCollider(b,.05)?.distance ?? null,
        solverContacts:m.numSolverContacts(), solverDistances:Array.from({length:m.numSolverContacts()},(_,j)=>({dist:m.solverContactDist(j),point:m.solverContactPoint(j)})) };
    }
    for (let i=0;i<m.numSolverContacts();i++) {
      const dist=m.solverContactDist(i), entry=summaries[pair] ??= {minContact:null,minSolver:null,contacts:0};
      if (!entry.minSolver || dist<entry.minSolver.dist) entry.minSolver={step,timeSec:step/hz,dist,point:m.solverContactPoint(i),normal:{...m.normal()}};
    }
    callback(m,flipped);
  });
  let outcome;
  try {
    for (step=1;step<Math.ceil((settling?3:12)*hz);step++) {
      const dt=1/hz;
      const command=settling ? {x:id==='C'?.21:0,z:id==='C'?-.055:0,y:'hold',left:Math.PI*40/180,right:Math.PI*40/180,strength:1} : run.command();
      // Optional trial coordinates for local D geometry investigation.
      if (id==='D' && !settling) {
        if (process.env.DIAGNOSTIC_D_X) command.x=Number(process.env.DIAGNOSTIC_D_X);
        if (process.env.DIAGNOSTIC_D_Z) command.z=Number(process.env.DIAGNOSTIC_D_Z);
      }
      if (id==='C' && !settling) {
        if (process.env.DIAGNOSTIC_C_X_OFFSET) command.x+=Number(process.env.DIAGNOSTIC_C_X_OFFSET);
        if (process.env.DIAGNOSTIC_C_Z_OFFSET) command.z+=Number(process.env.DIAGNOSTIC_C_Z_OFFSET);
        if (process.env.DIAGNOSTIC_C_STRENGTH) command.strength=Number(process.env.DIAGNOSTIC_C_STRENGTH);
      }
      adapter.command(command,dt); adapter.step(dt);
      if ([1,2,4,8,12,20,30,60,61,62,120,150,180,210,240,270,300,330,360,390,420,480,600].includes(step)) {
        const box=adapter.poses().box, m=adapter.measure();
        const pairs={};
        for (const bar of adapter.contacts.slice(1,3)) {
          const name=names.get(bar.handle), raw=[];
          world.contactPair(adapter.boxCollider,bar,(manifold,flipped)=>{
            for (let i=0;i<manifold.numContacts();i++) raw.push({dist:manifold.contactDist(i),normal:manifold.normal(),flipped});
          });
          const fresh=adapter.boxCollider.contactCollider(bar,.05);
          pairs[name]={raw,fresh:fresh?{distance:fresh.distance,point1:fresh.point1,point2:fresh.point2,normal1:fresh.normal1}:null};
        }
        samples.push({step,timeSec:step/hz,box,velocity:m.velocity,depthMm:m.maxDepth*1000,contacts:m.contacts,
          headY:m.headY,commandedY:m.commandedY,stopped:m.stopped,forceY:m.forceY,
          sleeping:adapter.bodies.box.isSleeping(),pairs});
      }
      if (!settling) outcome=run.observe(adapter.measure(),dt);
      if (outcome) break;
    }
    console.log(JSON.stringify({stage,hz,id,pattern,strength,steps:step,values:outcome?.values,checks:outcome?.checks,
      contactDistanceAudit:outcome?.contactDistanceAudit,samples,summaries}));
  } finally { adapter.dispose(); }
}
