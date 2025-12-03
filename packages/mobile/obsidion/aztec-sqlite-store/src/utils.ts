/**
 * Helper utilities for SQLite KV store
 */

/**
 * Recursively converts Uint8Array instances to Buffer.
 * This is needed because msgpackr returns Uint8Array for binary data,
 * but PXE expects Buffer objects with Buffer-specific methods.
 *
 * @param value - Any value that may contain Uint8Array instances
 * @returns The same value with all Uint8Array instances converted to Buffer
 */
export function ensureBuffers(value: any): any {
  // Convert Uint8Array to Buffer (but skip if already a Buffer)
  if (value instanceof Uint8Array && !Buffer.isBuffer(value)) {
    return Buffer.from(value);
  }

  // Recursively process arrays
  if (Array.isArray(value)) {
    return value.map(ensureBuffers);
  }

  // Recursively process plain objects
  if (value && typeof value === 'object' && value.constructor === Object) {
    const result: any = {};
    for (const [key, val] of Object.entries(value)) {
      result[key] = ensureBuffers(val);
    }
    return result;
  }

  // Return primitives and other types as-is
  return value;
}
