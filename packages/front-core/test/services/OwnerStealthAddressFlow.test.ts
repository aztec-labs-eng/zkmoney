/**
 * OwnerStealthAddressFlow — owner-path orchestration + the reveal-after-2xx gate.
 *
 * The gate is the load-bearing safety property: `register` resolves ONLY on a 2xx
 * ack (→ UI reveals); any failure throws (→ UI blocks). And retries reuse the
 * SAME allocated pair — the allocator is never re-invoked — so a transient
 * failure can't show one address then fund/watch a different one.
 */

import { describe, it, expect, vi } from "vitest"

import { OwnerStealthAddressFlow } from "../../src/core/services/OwnerStealthAddressFlow"
import type {
  StealthAddressAllocator,
  AllocatedStealthAddress,
} from "../../src/core/services/StealthAddressAllocator"
import type { StealthAddressRegistrationService } from "../../src/core/services/StealthAddressRegistrationService"

const TAG = "alice"
const USER_KEYS = {
  spendingPublicKey: `0x02${"11".repeat(32)}`,
  l2Address: `0x${"22".repeat(32)}`,
  viewingKeyNodeXpriv: "xprv-test",
  refundBasePublicKey: `0x03${"33".repeat(32)}`,
} as const

const ALLOCATED: AllocatedStealthAddress = {
  nonce: 5n,
  derivation: {
    depositAddress: `0x${"de".repeat(20)}`,
    salt: `0x${"00".repeat(32)}`,
    recipientHash: `0x${"00".repeat(32)}`,
    refundAddress: `0x${"00".repeat(20)}`,
    ephemeralPublicKey: `0x${"00".repeat(33)}`,
    sharedSecret: 0n,
  },
}

function makeFlow(opts: {
  allocate?: ReturnType<typeof vi.fn>
  register?: ReturnType<typeof vi.fn>
  sign?: ReturnType<typeof vi.fn>
  now?: () => number
}) {
  const allocate = opts.allocate ?? vi.fn().mockResolvedValue(ALLOCATED)
  const register =
    opts.register ??
    vi
      .fn()
      .mockResolvedValue({ depositAddress: ALLOCATED.derivation.depositAddress, status: "pending" })
  const sign = opts.sign ?? vi.fn().mockResolvedValue(`0x${"cd".repeat(65)}`)
  const flow = new OwnerStealthAddressFlow({
    allocator: { allocate } as unknown as StealthAddressAllocator,
    registration: { register } as unknown as StealthAddressRegistrationService,
    rollupId: "rollup-1",
    sign,
    now: opts.now ?? (() => 1_717_200_000),
  })
  return { flow, allocate, register, sign }
}

describe("OwnerStealthAddressFlow", () => {
  it("allocate() delegates to the allocator", async () => {
    const { flow, allocate } = makeFlow({})
    const result = await flow.allocate(TAG, USER_KEYS)
    expect(result).toBe(ALLOCATED)
    expect(allocate).toHaveBeenCalledWith(TAG, USER_KEYS)
  })

  it("register() signs the bound message and resolves with the watched status on 2xx", async () => {
    const { flow, sign, register } = makeFlow({})
    const result = await flow.register(TAG, ALLOCATED)

    expect(result.status).toBe("pending")
    // Signed message binds the allocated nonce/address, the gateway rollup, and the clock.
    expect(sign).toHaveBeenCalledWith({
      tag: TAG,
      addressNonce: 5n,
      depositAddress: ALLOCATED.derivation.depositAddress,
      rollupId: "rollup-1",
      timestamp: 1_717_200_000,
    })
    // The signature + same fields are forwarded to the HTTP client.
    const sent = register.mock.calls[0][0]
    expect(sent.addressNonce).toBe(5n)
    expect(sent.depositAddress).toBe(ALLOCATED.derivation.depositAddress)
    expect(sent.signature).toBe(`0x${"cd".repeat(65)}`)
  })

  it("THE GATE: register() rejects (does not resolve) when the gateway fails", async () => {
    const register = vi.fn().mockRejectedValue(new Error("4xx ADDRESS_MISMATCH"))
    const { flow } = makeFlow({ register })
    // A rejected promise is what blocks reveal in the UI — it must never resolve.
    await expect(flow.register(TAG, ALLOCATED)).rejects.toThrow("ADDRESS_MISMATCH")
  })

  it("retries reuse the SAME allocated pair — the allocator is never re-invoked", async () => {
    const register = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        depositAddress: ALLOCATED.derivation.depositAddress,
        status: "pending",
      })
    const { flow, allocate } = makeFlow({ register })

    const allocated = await flow.allocate(TAG, USER_KEYS)
    await expect(flow.register(TAG, allocated)).rejects.toThrow("offline")
    const ok = await flow.register(TAG, allocated) // retry with the SAME pair
    expect(ok.status).toBe("pending")

    // allocate called exactly once (the initial allocate) — retry never reallocated.
    expect(allocate).toHaveBeenCalledTimes(1)
    // Both register attempts used the same address + nonce.
    expect(register.mock.calls[0][0].depositAddress).toBe(register.mock.calls[1][0].depositAddress)
    expect(register.mock.calls[0][0].addressNonce).toBe(register.mock.calls[1][0].addressNonce)
  })

  it("re-signs with a fresh timestamp on each attempt (retry not stale)", async () => {
    let t = 1_000
    const sign = vi.fn().mockResolvedValue(`0x${"cd".repeat(65)}`)
    const register = vi
      .fn()
      .mockRejectedValueOnce(new Error("stale"))
      .mockResolvedValueOnce({
        depositAddress: ALLOCATED.derivation.depositAddress,
        status: "pending",
      })
    const { flow } = makeFlow({ sign, register, now: () => (t += 1_000) })

    await flow.register(TAG, ALLOCATED).catch(() => {})
    await flow.register(TAG, ALLOCATED)

    expect(sign.mock.calls[0][0].timestamp).not.toBe(sign.mock.calls[1][0].timestamp)
  })
})
