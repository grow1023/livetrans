// Pure PCM conversion for 16 kHz input / 24 kHz output. The resampling is in public/pcm-worklet.js.

export const INPUT_SAMPLE_RATE = 16000;
export const OUTPUT_SAMPLE_RATE = 24000;
export const DEFAULT_CHUNK_MS = 100;

/**
 * Convert 16-bit signed PCM into normalized Float32 [-1, 1].
 * @param {Int16Array} int16
 * @returns {Float32Array}
 */
export function int16ToFloat32(int16) {
  const out = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    out[i] = int16[i] / 0x8000;
  }
  return out;
}

/**
 * Encode an ArrayBuffer / Uint8Array to standard base64.
 * @param {ArrayBuffer|ArrayBufferView} buffer
 * @returns {string}
 */
export function arrayBufferToBase64(buffer) {
  const bytes = buffer instanceof Uint8Array
    ? buffer
    : ArrayBuffer.isView(buffer)
      ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
      : new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/**
 * Decode standard or URL-safe base64 PCM into Int16Array (16-bit little-endian).
 * @param {string} base64
 * @returns {Int16Array}
 */
export function base64ToInt16(base64) {
  let standard = String(base64 || '').replace(/-/g, '+').replace(/_/g, '/');
  while (standard.length % 4) standard += '=';
  const binary = atob(standard);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer, 0, bytes.byteLength >> 1);
}
