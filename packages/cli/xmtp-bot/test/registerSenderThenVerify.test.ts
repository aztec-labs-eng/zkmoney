import { describe, expect, test, vi } from "vitest"
import { registerSenderThenVerify } from "../src/aztec.ts"

const SENDER = "0x" + "0a".repeat(32)
const TX = "0x" + "00".repeat(31) + "ab"
const ACCOUNT = { getAddress: () => ({ toString: () => "0x" + "0b".repeat(32) }) as never }

function args() {
  return { senderL2Address: SENDER, amountAtomic: "100", txHash: TX, blockNumber: 0 }
}

describe("registerSenderThenVerify", () => {
  test("registers via registerTaggingSecretSource before verifying (v5 path)", async () => {
    const calls: string[] = []
    const pxe = {
      registerTaggingSecretSource: vi.fn(async () => calls.push("register")),
      registerSender: vi.fn(async () => calls.push("legacy-register")),
    }
    const tokenService = {
      verifyTransferClaims: vi.fn(async () => {
        calls.push("verify")
        return { ok: true }
      }),
    }
    const ok = await registerSenderThenVerify({ pxe, tokenService: tokenService as never, account: ACCOUNT }, args())
    expect(ok).toBe(true)
    expect(calls).toEqual(["register", "verify"])
    expect(pxe.registerSender).not.toHaveBeenCalled()
    expect(pxe.registerTaggingSecretSource).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "address-derived" }),
    )
  })

  test("falls back to registerSender when the v5 method is absent", async () => {
    const calls: string[] = []
    const pxe = { registerSender: vi.fn(async () => calls.push("register")) }
    const tokenService = {
      verifyTransferClaims: vi.fn(async () => {
        calls.push("verify")
        return { ok: true }
      }),
    }
    await registerSenderThenVerify({ pxe, tokenService: tokenService as never, account: ACCOUNT }, args())
    expect(calls).toEqual(["register", "verify"])
  })

  test("registration failure still verifies (warn, not throw)", async () => {
    const pxe = { registerSender: vi.fn(async () => { throw new Error("boom") }) }
    const tokenService = { verifyTransferClaims: vi.fn(async () => ({ ok: false })) }
    const ok = await registerSenderThenVerify({ pxe, tokenService: tokenService as never, account: ACCOUNT }, args())
    expect(ok).toBe(false)
    expect(tokenService.verifyTransferClaims).toHaveBeenCalled()
  })
})
