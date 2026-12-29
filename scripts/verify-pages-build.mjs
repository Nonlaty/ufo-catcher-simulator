import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { join, extname } from 'node:path';

// Serve the build under a local repository prefix, as on GitHub Pages.
const root='dist', prefix='/UFO-Catcher-Simulator/';
const files=new Map();
async function collect(dir,relative='') {
  for (const entry of await readdir(dir,{withFileTypes:true})) {
    const path=relative+entry.name;
    if (entry.isDirectory()) await collect(join(dir,entry.name),path+'/');
    else files.set(path,await readFile(join(dir,entry.name)));
  }
}
await collect(root);
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm'};
const server=createServer((req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  const file=pathname.startsWith(prefix)?pathname.slice(prefix.length)||'index.html':'';
  const data=files.get(file);
  if (!data) { res.writeHead(404).end(); return; }
  res.writeHead(200,{'content-type':mime[extname(file)]??'application/octet-stream'}).end(data);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try {
  const base=`http://127.0.0.1:${server.address().port}${prefix}`;
  const html=await (await fetch(base)).text();
  const refs=[...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m=>m[1]);
  assert.ok(refs.length>=2 && refs.every(ref=>ref.startsWith('./')),'Expected relative asset URLs');
  for (const ref of refs) assert.equal((await fetch(new URL(ref,base))).status,200);
  assert.ok(files.has('.nojekyll'));
  const wasm=[...files.keys()].filter(name=>name.endsWith('.wasm'));
  assert.equal(wasm.length,3);
  for (const name of wasm) {
    const response=await fetch(new URL(name,base));
    assert.equal(response.headers.get('content-type'),'application/wasm');
    if (name==='wasm/probe.wasm') {
      const {instance}=await WebAssembly.instantiateStreaming(response);
      assert.equal(instance.exports.add(2,3),5);
    } else await WebAssembly.compileStreaming(response);
  }
  console.log(JSON.stringify({prefix,relativeAssets:refs,wasm,probe:5}));
} finally { await new Promise(resolve=>server.close(resolve)); }
