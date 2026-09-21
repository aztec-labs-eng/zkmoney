// Wire and on-disk form of the eligible-address tree: the sorted leaf hashes alone, each a 32-byte
// big-endian field element. No address appears in it — the client hashes its own candidate leaf and
// binary-searches for it — so the payload is ~9x smaller than a leaf listing and tells an observer
// nothing about who is eligible.

/** Bytes per packed field element. */
export const FIELD_BYTES = 32

/**
 * Where the packed leaves are served from. A static file in the build output, named by the root it
 * hashes to: too big for the API Lambda to answer with, immutable once written, and safe to cache
 * forever because a rotated root is a different name.
 */
export function treeArtifactPath(root: string): string {
  return `/eligibility/${root}.bin`
}

const LIMB = (1n << 64n) - 1n

export function packFields(values: bigint[]): Uint8Array {
  const bytes = new Uint8Array(values.length * FIELD_BYTES)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < values.length; i++) {
    const value = values[i]
    const at = i * FIELD_BYTES
    view.setBigUint64(at, (value >> 192n) & LIMB)
    view.setBigUint64(at + 8, (value >> 128n) & LIMB)
    view.setBigUint64(at + 16, (value >> 64n) & LIMB)
    view.setBigUint64(at + 24, value & LIMB)
  }
  return bytes
}

export function unpackFields(bytes: Uint8Array): bigint[] {
  if (bytes.byteLength % FIELD_BYTES !== 0) {
    throw new Error(
      `packed fields must be a multiple of ${FIELD_BYTES} bytes (${bytes.byteLength})`,
    )
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const values: bigint[] = new Array(bytes.byteLength / FIELD_BYTES)
  for (let i = 0; i < values.length; i++) {
    const at = i * FIELD_BYTES
    values[i] =
      (view.getBigUint64(at) << 192n) |
      (view.getBigUint64(at + 8) << 128n) |
      (view.getBigUint64(at + 16) << 64n) |
      view.getBigUint64(at + 24)
  }
  return values
}

/** Index of `value` in an ascending array, or -1. */
export function findSortedIndex(sorted: bigint[], value: bigint): number {
  let low = 0
  let high = sorted.length - 1
  while (low <= high) {
    const mid = (low + high) >>> 1
    const at = sorted[mid]
    if (at === value) return mid
    if (at < value) low = mid + 1
    else high = mid - 1
  }
  return -1
}
