import { describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"

import { waitForUserOpReceipt } from "../../src/oxide/oxideRegistration"

const USER_OP_HASH = `0x${"ab".repeat(32)}` as Hex
const RECEIPT = { txHash: `0x${"dd".repeat(32)}` as Hex, success: true }

describe("waitForUserOpReceipt", () => {
  it("polls until the receipt appears", async () => {
    const receipt = vi
      .fn()
      .mockResolvedValueOnce({ receipt: null })
      .mockResolvedValueOnce({ receipt: null })
      .mockResolvedValue({ receipt: RECEIPT })
    const out = await waitForUserOpReceipt({ receipt }, USER_OP_HASH, async () => {})
    expect(out).toEqual(RECEIPT)
    expect(receipt).toHaveBeenCalledTimes(3)
  })

  it("throws once the timeout elapses with no receipt", async () => {
    const receipt = vi.fn().mockResolvedValue({ receipt: null })
    await expect(
      waitForUserOpReceipt({ receipt }, USER_OP_HASH, async () => {}, 0),
    ).rejects.toThrow(/not included within/)
  })
})
