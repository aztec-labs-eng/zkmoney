import { describe, it, expect } from "vitest"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FunctionSelector, FunctionType } from "@aztec/stdlib/abi"
import { RecoveryPayload, RECOVERY_MAX_CALLS } from "../../src/obsidion/recovery/RecoveryPayload.js"
import type { FunctionCall } from "@aztec/stdlib/abi"

function makeDummyCall(index: number): FunctionCall {
  return {
    name: `call_${index}`,
    to: AztecAddress.fromBigInt(BigInt(index + 1)),
    selector: FunctionSelector.fromField(new Fr(index + 100)),
    type: FunctionType.PRIVATE,
    hideMsgSender: false,
    isStatic: false,
    args: [new Fr(index)],
    returnTypes: [],
  }
}

describe("RecoveryPayload (unit)", () => {
  describe("fromCalls", () => {
    it("creates payload from calls with random nonce by default", async () => {
      const calls = [makeDummyCall(0), makeDummyCall(1)]
      const payload = await RecoveryPayload.fromCalls(calls)

      expect(payload.txNonce).toBeDefined()
      expect(payload.txNonce.toBigInt()).toBeGreaterThan(0n)
      expect(payload.encodedCalls).toBeDefined()
    })

    it("creates payload from calls with explicit nonce", async () => {
      const calls = [makeDummyCall(0)]
      const nonce = new Fr(42)
      const payload = await RecoveryPayload.fromCalls(calls, nonce)

      expect(payload.txNonce.toString()).toBe(nonce.toString())
    })

    it("handles empty calls array", async () => {
      const payload = await RecoveryPayload.fromCalls([])
      expect(payload.encodedCalls).toBeDefined()
    })

    it("handles up to RECOVERY_MAX_CALLS", async () => {
      const calls = Array.from({ length: RECOVERY_MAX_CALLS }, (_, i) => makeDummyCall(i))
      const payload = await RecoveryPayload.fromCalls(calls)
      expect(payload.encodedCalls).toBeDefined()
    })
  })

  describe("hash", () => {
    it("produces consistent hash for same calls and nonce", async () => {
      const calls = [makeDummyCall(0)]
      const nonce = new Fr(123)

      const payload1 = await RecoveryPayload.fromCalls(calls, nonce)
      const payload2 = await RecoveryPayload.fromCalls(calls, nonce)

      const hash1 = await payload1.hash()
      const hash2 = await payload2.hash()

      expect(hash1.toString()).toBe(hash2.toString())
    })

    it("produces different hash for different nonces", async () => {
      const calls = [makeDummyCall(0)]

      const payload1 = await RecoveryPayload.fromCalls(calls, new Fr(1))
      const payload2 = await RecoveryPayload.fromCalls(calls, new Fr(2))

      const hash1 = await payload1.hash()
      const hash2 = await payload2.hash()

      expect(hash1.toString()).not.toBe(hash2.toString())
    })

    it("produces non-zero hash", async () => {
      const payload = await RecoveryPayload.fromCalls([makeDummyCall(0)])
      const hash = await payload.hash()

      expect(hash.isZero()).toBe(false)
    })
  })

  describe("toAbiArg", () => {
    it("returns the encoded calls for entrypoint ABI", async () => {
      const payload = await RecoveryPayload.fromCalls([makeDummyCall(0)])
      const abiArg = payload.toAbiArg()

      expect(abiArg).toBe(payload.encodedCalls)
    })
  })
})
