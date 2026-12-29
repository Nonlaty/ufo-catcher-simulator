import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

// Exercise the actual loader with local responses of both MIME types.
const wasmUrl=import.meta.resolve('jolt-physics/jolt-physics.wasm.wasm');
const bundle=await build({entryPoints:['src/engines/jolt/joltLoader.ts'],bundle:true,platform:'node',format:'esm',write:false,
  plugins:[{name:'loader-test',setup(b) {
    b.onResolve({filter:/^jolt-physics\/wasm$/},()=>({path:import.meta.resolve('jolt-physics/wasm'),external:true}));
    b.onResolve({filter:/\?url$/},()=>({path:'wasm-url',namespace:'test'}));
    b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export default '+JSON.stringify(wasmUrl)}));
  }}]});
for (const [expected,mime] of [['streaming','application/wasm'],['arrayBuffer-fallback','application/octet-stream']]) {
  globalThis.fetch=async url=>new Response(await readFile(new URL(url)),{headers:{'content-type':mime}});
  const {loadJolt}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64')+'#'+expected);
  const {jolt,info}=await loadJolt();
  assert.equal(info.path,expected);
  assert.ok(jolt.JoltInterface && jolt.HEAPU8.byteLength>0);
  console.log(JSON.stringify(info));
}
