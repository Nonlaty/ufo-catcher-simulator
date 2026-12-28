// A transferred buffer is owned by this worker until it is transferred back.
self.onmessage = (event: MessageEvent<ArrayBuffer>) => {
  const buffer = event.data;
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== 256 * 4) {
    throw new Error('Expected a Float32Array(256) buffer');
  }
  const values = new Float32Array(buffer);
  values[0] += 1;
  self.postMessage(buffer, { transfer: [buffer] });
};
