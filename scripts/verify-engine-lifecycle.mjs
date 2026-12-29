import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import initJolt from 'jolt-physics/wasm';
import { fileURLToPath } from 'node:url';

const pkg=new URL('../node_modules/@dimforge/rapier3d-simd/',import.meta.url);
const gluePath=fileURLToPath(new URL('rapier_wasm3d_bg.js',pkg));
const bundle=await build({stdin:{contents:`import * as R from ${JSON.stringify(fileURLToPath(new URL('rapier.js',pkg)))};
  import * as glue from ${JSON.stringify(gluePath)}; export { R, glue };
  export { RapierBridgeAdapter } from './src/engines/rapier/bridgeAdapter';
  export { JoltBridgeAdapter } from './src/engines/jolt/bridgeAdapter';`,resolveDir:process.cwd(),loader:'ts'},
  bundle:true,platform:'node',format:'esm',write:false,plugins:[{name:'rapier-glue',setup(b) {
    b.onResolve({filter:/^\.\/rapier_wasm3d$/},()=>({path:gluePath}));
  }}]});
const {R,glue,RapierBridgeAdapter,JoltBridgeAdapter}=await import('data:text/javascript;base64,'+
  Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const rapierWasm=new URL('rapier_wasm3d_bg.wasm',pkg);
const {instance}=await WebAssembly.instantiate(await readFile(rapierWasm),{'./rapier_wasm3d_bg.js':glue});
glue.__wbg_set_wasm(instance.exports);
const jolt=await initJolt({wasmBinary:await readFile(new URL(import.meta.resolve('jolt-physics/jolt-physics.wasm.wasm')))});
const free=[];
for (let i=0;i<12;i++) {
  const adapter=i%2===0?new RapierBridgeAdapter(R,'B',5):new JoltBridgeAdapter(jolt,'B',5);
  try {
    adapter.reset(i%5,'C');
    for (let n=0;n<60;n++) { adapter.step(1/120); assert.ok(Number.isFinite(adapter.measure().maxDepth)); }
  } finally { adapter.dispose(); }
  free.push(jolt.JoltInterface.prototype.sGetFreeMemory());
}
assert.equal(new Set(free.slice(2)).size,1,'Jolt free memory changed after warmup');
console.log(JSON.stringify({switches:12,joltFreeAfterDispose:free,heapBytes:jolt.HEAPU8.buffer.byteLength}));
