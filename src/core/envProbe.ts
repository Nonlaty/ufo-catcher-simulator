import type { EnvironmentProbe, WorkerProbe } from './types';

// A function returning v128.const 0. Validation only, never executed.
const SIMD_MODULE = Uint8Array.from([
  0,97,115,109, 1,0,0,0,
  1,5,1,0x60,0,1,0x7b,
  3,2,1,0,
  10,22,1,20,0,0xfd,0x0c,
  ...Array<number>(16).fill(0),0x0b,
]);

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function probeWasm(): Promise<EnvironmentProbe['wasm']> {
  const url = new URL('wasm/probe.wasm', new URL(import.meta.env.BASE_URL, document.baseURI)).href;
  const result: EnvironmentProbe['wasm'] = {
    url, status: null, contentType: null, mimeCorrect: false,
    bytes: null, path: 'failed', addResult: null, ok: false,
  };
  try {
    const response = await fetch(url, { cache: 'no-cache' });
    result.status = response.status;
    result.contentType = response.headers.get('content-type');
    result.mimeCorrect = result.contentType?.split(';')[0].trim().toLowerCase() === 'application/wasm';
    if (!response.ok) throw new Error('WASM HTTP ' + response.status);
    const fallback = response.clone();
    const size = response.clone().arrayBuffer().then(buffer => buffer.byteLength);
    let instance: WebAssembly.Instance;
    try {
      if (typeof WebAssembly.instantiateStreaming !== 'function') throw new Error('instantiateStreaming unavailable');
      const streamed = await WebAssembly.instantiateStreaming(response);
      instance = streamed.instance;
      result.path = 'streaming';
    } catch (error) {
      result.streamingError = errorText(error);
      const loaded = await WebAssembly.instantiate(await fallback.arrayBuffer());
      instance = loaded.instance;
      result.path = 'arrayBuffer-fallback';
    }
    result.bytes = await size;
    const add = instance.exports.add;
    if (typeof add !== 'function') throw new Error('WASM add export missing');
    result.addResult = add(2, 3) as number;
    result.ok = result.addResult === 5;
  } catch (error) {
    result.path = 'failed';
    result.error = errorText(error);
  }
  return result;
}

async function probeWorker(logError: (message: string) => void): Promise<WorkerProbe> {
  const result: WorkerProbe = {
    ok: false, rounds: 0, ownershipTransferred: true, averageMs: null, maxMs: null,
  };
  let worker: Worker | undefined;
  const times: number[] = [];
  try {
    worker = new Worker(new URL('../workers/echoWorker.ts', import.meta.url), { type: 'module' });
    let values = new Float32Array(256);
    for (let i = 0; i < 10; i++) {
      const current = values;
      const start = performance.now();
      values = await new Promise<Float32Array<ArrayBuffer>>((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new Error('Worker timeout')), 5000);
        worker!.onmessage = (event: MessageEvent<ArrayBuffer>) => {
          clearTimeout(timeout);
          resolve(new Float32Array(event.data));
        };
        worker!.onerror = event => {
          clearTimeout(timeout);
          logError('Worker: ' + event.message);
          reject(new Error(event.message || 'Worker error'));
        };
        try {
          worker!.postMessage(current.buffer, [current.buffer]);
          result.ownershipTransferred &&= current.byteLength === 0;
        } catch (error) {
          clearTimeout(timeout);
          reject(error);
        }
      });
      if (values.length !== 256 || values[0] !== i + 1) throw new Error('Worker response mismatch');
      times.push(performance.now() - start);
      result.rounds++;
    }
    result.ok = result.ownershipTransferred && result.rounds === 10;
  } catch (error) {
    result.error = errorText(error);
  } finally {
    worker?.terminate();
    if (times.length) {
      result.averageMs = times.reduce((a, b) => a + b, 0) / times.length;
      result.maxMs = Math.max(...times);
    }
  }
  return result;
}

export async function runEnvironmentProbe(logError: (message: string) => void): Promise<EnvironmentProbe> {
  const [wasm, worker] = await Promise.all([probeWasm(), probeWorker(logError)]);
  return {
    crossOriginIsolated: window.crossOriginIsolated === true,
    sharedArrayBuffer: typeof SharedArrayBuffer,
    wasm,
    simd: typeof WebAssembly !== 'undefined' && WebAssembly.validate(SIMD_MODULE),
    worker,
  };
}
