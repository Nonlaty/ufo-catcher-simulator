import wasmUrl from '@dimforge/rapier3d-simd/rapier_wasm3d_bg.wasm?url';
// wasm-bindgen emits JavaScript glue without a corresponding JS declaration.
// @ts-expect-error The package only declares its public Rapier entry and raw WASM.
import * as glue from '@dimforge/rapier3d-simd/rapier_wasm3d_bg.js';

export type RapierModule = typeof import('@dimforge/rapier3d-simd');
export interface RapierLoadInfo {
  version: string;
  path: 'streaming' | 'arrayBuffer-fallback';
  streamingError?: string;
}
let pending: Promise<{ rapier: RapierModule; info: RapierLoadInfo }> | undefined;

export function loadRapier() {
  if (!pending) {
    pending = (async () => {
      const response = await fetch(wasmUrl);
      if (!response.ok) throw new Error('Rapier WASM HTTP ' + response.status);
      const imports = { './rapier_wasm3d_bg.js': glue };
      let instance: WebAssembly.Instance;
      let path: RapierLoadInfo['path'];
      let streamingError: string | undefined;
      try {
        if (!WebAssembly.instantiateStreaming) throw new Error('instantiateStreaming unavailable');
        instance = (await WebAssembly.instantiateStreaming(response.clone(), imports)).instance;
        path = 'streaming';
      } catch (error) {
        streamingError = String(error);
        instance = (await WebAssembly.instantiate(await response.arrayBuffer(), imports)).instance;
        path = 'arrayBuffer-fallback';
      }
      glue.__wbg_set_wasm(instance.exports);
      const rapier = await import('@dimforge/rapier3d-simd');
      return { rapier, info: { version: rapier.version(), path, streamingError } };
    })().catch(error => { pending = undefined; throw error; });
  }
  return pending;
}
