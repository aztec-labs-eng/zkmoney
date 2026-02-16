import { Fr } from "@aztec/foundation/curves/bn254"

/**
 * Convert an array of fields to bytes.
 * Each field is packed with 31 bytes of data (as done by bytes_to_fields in Noir).
 * This is the reverse operation of bytes_to_fields.
 *
 * @param fields - Array of fields to convert
 * @returns Byte array with 31 bytes per field
 */
export function fieldsToBytes(fields: Fr[]): Uint8Array {
  // Each field contains 31 bytes (bytes_to_fields packs 31 bytes per field)
  const totalBytes = fields.length * 31
  const result = new Uint8Array(totalBytes)

  for (let i = 0; i < fields.length; i++) {
    const fieldBytes = fields[i].toBuffer() // 32 bytes
    // Extract 31 bytes (skip first byte which should be 0 for properly packed fields)
    result.set(fieldBytes.subarray(1, 32), i * 31)
  }

  return result
}

/**
 * Convert bytes to an array of fields.
 * Each field represents 32 bytes (as done by fields_to_bytes in Noir).
 * This is the reverse operation of fields_to_bytes.
 *
 * @param bytes - Byte array to convert
 * @returns Array of fields, each representing 32 bytes
 */
export function bytesToFields(bytes: Uint8Array): Fr[] {
  // Original serialization used 32 bytes per field (fields_to_bytes)
  const numFields = Math.ceil(bytes.length / 32)
  const fields: Fr[] = []

  for (let i = 0; i < numFields; i++) {
    const start = i * 32
    const end = Math.min(start + 32, bytes.length)

    // Create a 32-byte buffer, zero-padded if needed
    const fieldBytes = Buffer.alloc(32, 0)
    const chunk = bytes.subarray(start, end)
    fieldBytes.set(chunk, 0)

    fields.push(Fr.fromBuffer(fieldBytes))
  }

  return fields
}

/**
 * Decode the expanded metadata field from a message.
 * The expanded metadata packs the message type ID (upper 64 bits)
 * and message metadata (lower 64 bits) into a single field.
 *
 * Based on encoding.nr:131-136
 *
 * @param expandedMetadata - The packed metadata field
 * @returns Tuple of [msgTypeId, msgMetadata]
 */
export function decodeExpandedMetadata(expandedMetadata: bigint): [bigint, bigint] {
  const value = expandedMetadata

  // Lower 64 bits are the message metadata
  const msgMetadata = value & ((1n << 64n) - 1n)

  // Upper 64 bits are the message type ID
  const msgTypeId = value >> 64n

  return [msgTypeId, msgMetadata]
}
