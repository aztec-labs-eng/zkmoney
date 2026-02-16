import { Fr } from "@aztec/foundation/curves/bn254"
import { PrivateNoteProcessor } from "../src/private_note_processor.js"
import { fieldsToBytes, bytesToFields, decodeExpandedMetadata } from "../src/encoding_utils.js"
import { MESSAGE_CIPHERTEXT_LEN, PRIVATE_NOTE_MSG_TYPE_ID } from "../src/constants.js"
import type { MessageContext } from "../src/types.js"
import { describe, it, beforeEach, expect } from "vitest"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

// ok the tests are passing, but will need to make sure that it
// has parity with the Noir code.

describe("PrivateNoteProcessor", () => {
  let processor: PrivateNoteProcessor

  beforeEach(() => {
    processor = new PrivateNoteProcessor()
  })

  describe("Input validation", () => {
    it("should throw error for invalid ciphertext length", async () => {
      const invalidCiphertext = [Fr.random(), Fr.random()] // Only 2 fields instead of 17
      const messageContext: MessageContext = {
        txHash: Fr.random(),
        uniqueNoteHashesInTx: [Fr.random()],
        firstNullifierInTx: Fr.random(),
        recipient: await AztecAddress.random(),
      }
      const addressSecret = Fr.random()

      await expect(
        processor.processMessage(invalidCiphertext, messageContext, addressSecret),
      ).rejects.toThrow(`Invalid ciphertext length. Expected ${MESSAGE_CIPHERTEXT_LEN}`)
    })
  })

  describe("Encoding utilities", () => {
    describe("fieldsToBytes", () => {
      it("should convert fields to bytes (31 bytes per field)", () => {
        const fields = [
          Fr.fromString("0x0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20"),
        ]
        const bytes = fieldsToBytes(fields)

        // Each field produces 31 bytes (skipping the first byte)
        expect(bytes.length).toBe(31)
        expect(bytes[0]).toBe(0x02) // First byte after skipping leading 0x01
      })

      it("should handle multiple fields", () => {
        const fields = [Fr.random(), Fr.random(), Fr.random()]
        const bytes = fieldsToBytes(fields)

        expect(bytes.length).toBe(3 * 31)
      })
    })

    describe("bytesToFields", () => {
      it("should convert bytes to fields (32 bytes per field)", () => {
        const bytes = new Uint8Array(64) // 2 fields worth
        bytes.fill(0x42)

        const fields = bytesToFields(bytes)

        expect(fields.length).toBe(2)
      })

      it("should handle partial fields with padding", () => {
        const bytes = new Uint8Array(50) // 1.5 fields worth
        bytes.fill(0xff)

        const fields = bytesToFields(bytes)

        expect(fields.length).toBe(2) // Should pad to 2 fields
      })
    })

    describe("decodeExpandedMetadata", () => {
      it("should decode msg type and metadata", () => {
        // Create metadata with msg_type_id = 0 (private note) and note_type_id = 42
        const noteTypeId = 42n
        const msgTypeId = PRIVATE_NOTE_MSG_TYPE_ID
        const expandedMetadata = (msgTypeId << 64n) | noteTypeId

        const [decodedMsgType, decodedNoteType] = decodeExpandedMetadata(expandedMetadata)

        expect(decodedMsgType).toBe(msgTypeId)
        expect(decodedNoteType).toBe(noteTypeId)
      })

      it("should handle max values", () => {
        const noteTypeId = (1n << 64n) - 1n // Max u64
        const msgTypeId = (1n << 64n) - 1n // Max u64
        const expandedMetadata = (msgTypeId << 64n) | noteTypeId

        const [decodedMsgType, decodedNoteType] = decodeExpandedMetadata(expandedMetadata)

        expect(decodedMsgType).toBe(msgTypeId)
        expect(decodedNoteType).toBe(noteTypeId)
      })
    })
  })

  describe("Round-trip encoding", () => {
    it("should preserve data through fields->bytes->fields conversion", () => {
      const originalFields = [Fr.random(), Fr.random(), Fr.random()]

      // Note: This won't be a perfect round-trip because:
      // - fieldsToBytes extracts 31 bytes per field
      // - bytesToFields expects 32 bytes per field
      // So we need to be careful about what we're testing

      const bytes = fieldsToBytes(originalFields)
      expect(bytes.length).toBe(3 * 31)

      // If we want to test round-trip, we need to pad the bytes back to 32-byte chunks
      const paddedBytes = new Uint8Array(3 * 32)
      for (let i = 0; i < 3; i++) {
        // Copy 31 bytes from the packed representation
        paddedBytes.set(bytes.subarray(i * 31, (i + 1) * 31), i * 32 + 1)
      }

      const resultFields = bytesToFields(paddedBytes)
      expect(resultFields.length).toBe(3)

      // The fields should match (with the first byte zeroed)
      for (let i = 0; i < 3; i++) {
        const originalWithZeroedFirstByte = Fr.fromBuffer(
          Buffer.concat([Buffer.from([0]), originalFields[i].toBuffer().subarray(1)]),
        )
        expect(resultFields[i].equals(originalWithZeroedFirstByte)).toBe(true)
      }
    })
  })
})
