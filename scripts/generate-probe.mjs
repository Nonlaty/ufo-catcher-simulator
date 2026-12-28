import { mkdir, writeFile } from 'node:fs/promises';

// (module (func (export "add") (param i32 i32) (result i32)
//   local.get 0 local.get 1 i32.add))
const bytes = Uint8Array.from([
  0,97,115,109, 1,0,0,0,
  1,7,1,0x60,2,0x7f,0x7f,1,0x7f,
  3,2,1,0,
  7,7,1,3,97,100,100,0,0,
  10,9,1,7,0,0x20,0,0x20,1,0x6a,0x0b,
]);
await mkdir(new URL('../public/wasm/', import.meta.url), { recursive: true });
await writeFile(new URL('../public/wasm/probe.wasm', import.meta.url), bytes);
