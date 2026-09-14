import { beforeEach, describe, expect, it, vi } from "vitest"
import { CLAIM_STASH_KEY } from "../src/features/paylink/claimStash"
import type { WebWalletConfig } from "../src/config/env"

const h = vi.hoisted(() => ({
  redeem: vi.fn(),
}))

vi.mock("../src/features/onboarding/goldenTicket", () => ({
  redeemGoldenTicketForLink: h.redeem,
}))

const { redeemLinkedGoldenTicket } = await import("../src/features/onboarding/oxideOnboarding")

const keys = {
  account: { getAddress: () => ({ toString: () => "0x1" }) },
  secretKey: { toString: () => "0x11" },
  authProvider: {},
  pubkeyHex: "0x22",
} as never

const config = { accountServiceUrl: "http://127.0.0.1:5060" } as WebWalletConfig

describe("redeemLinkedGoldenTicket", () => {
  beforeEach(() => {
    h.redeem.mockReset()
    sessionStorage.clear()
  })

  it("no-ops without a stashed fragment", async () => {
    await expect(redeemLinkedGoldenTicket(keys, config, undefined)).resolves.toBeUndefined()
    expect(h.redeem).not.toHaveBeenCalled()
  })

  it("throws when a fragment is stashed but the PXE wallet is not ready", async () => {
    sessionStorage.setItem(CLAIM_STASH_KEY, "paylink-frag")
    await expect(redeemLinkedGoldenTicket(keys, config, undefined)).rejects.toThrow(
      /wallet is still starting/,
    )
    expect(h.redeem).not.toHaveBeenCalled()
  })

  it("throws when a stashed paylink cannot redeem a ticket", async () => {
    sessionStorage.setItem(CLAIM_STASH_KEY, "paylink-frag")
    h.redeem.mockResolvedValueOnce("unavailable")
    await expect(redeemLinkedGoldenTicket(keys, config, { wallet: true } as never)).rejects.toThrow(
      /not issuing paylink tickets/,
    )
    h.redeem.mockResolvedValueOnce("below_threshold")
    await expect(redeemLinkedGoldenTicket(keys, config, { wallet: true } as never)).rejects.toThrow(
      /below the amount that waives/,
    )
  })
})
