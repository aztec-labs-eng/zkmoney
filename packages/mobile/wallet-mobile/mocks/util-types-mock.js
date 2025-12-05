/**
 * Mock for util/types Node.js module
 *
 * This mock provides a no-op implementation of isAnyArrayBuffer
 * which is used by @aztec/native but should never be called in
 * our mobile environment (since @aztec/native is only used in tests).
 *
 * The actual logic in msgpack_channel.js checks Buffer.isBuffer first,
 * so isAnyArrayBuffer is only a fallback that won't be reached in practice.
 */

export function isAnyArrayBuffer(value) {
  // Fallback implementation for React Native
  // Returns true if value is an ArrayBuffer or SharedArrayBuffer
  return (
    value instanceof ArrayBuffer ||
    (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer)
  )
}

// Export as both named and default for compatibility
export default {
  isAnyArrayBuffer,
}
