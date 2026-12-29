import initJolt from 'jolt-physics/wasm';
import wasmUrl from 'jolt-physics/jolt-physics.wasm.wasm?url';
import { joltVersions } from '../../config/engineTuning';

export type JoltModule = Awaited<ReturnType<typeof initJolt>>;
export interface JoltLoadInfo {
  version: string; coreVersion: string; flavor: string; simd: boolean;
  path: 'streaming' | 'arrayBuffer-fallback'; wasmBytes: number; initialHeapBytes: number;
}
let loading: Promise<{ jolt: JoltModule; info: JoltLoadInfo }> | undefined;

export function loadJolt() {
  if (!loading) loading = initialize().catch(error => { loading=undefined; throw error; });
  return loading;
}
async function initialize() {
  const response=await fetch(wasmUrl);
  if (!response.ok) throw new Error(`Jolt WASM HTTP ${response.status}`);
  const fallback=response.clone();
  const wasmBytes=Number(response.headers.get('content-length')) || (await response.clone().arrayBuffer()).byteLength;
  let path: JoltLoadInfo['path']='streaming';
  let fail!: (reason: unknown) => void;
  const failed=new Promise<never>((_,reject)=>{ fail=reject; });
  const initialized=initJolt({
    locateFile: () => wasmUrl,
    instantiateWasm: (imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) => {
      void (async () => {
        let result: WebAssembly.WebAssemblyInstantiatedSource;
        try { result=await WebAssembly.instantiateStreaming(response,imports); }
        catch { path='arrayBuffer-fallback'; result=await WebAssembly.instantiate(await fallback.arrayBuffer(),imports); }
        receive(result.instance,result.module);
      })().catch(fail);
      return {};
    },
  });
  const jolt=await Promise.race([initialized,failed]);
  const info: JoltLoadInfo={version:joltVersions.wrapper,coreVersion:joltVersions.core,
    flavor:'single-thread wasm',simd:false,path,wasmBytes,initialHeapBytes:jolt.HEAPU8.buffer.byteLength};
  return {jolt,info};
}
