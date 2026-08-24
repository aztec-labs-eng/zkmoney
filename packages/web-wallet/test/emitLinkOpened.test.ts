import { beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_CONTRACTS, Network } from "@obsidion/core/constants"

const FRAGMENT = "secretbearerfragment"
const PH = "ph".repeat(32)
const ROLLUP_ADDRESS = "0x" + "ab".repeat(20)
const KEY_BYTES = new Uint8Array(64).fill(7)

const firePaylinkEvent = vi.fn()
const paylinkPh = vi.fn(async (..._args: unknown[]) => PH)
const amountBucket = vi.fn((..._args: unknown[]) => "<50")
const decodePaylinkInline = vi.fn()

vi.mock("../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/analytics")>()),
  firePaylinkEvent: (...args: unknown[]) => firePaylinkEvent(...args),
  paylinkPh: (...args: unknown[]) => paylinkPh(...args),
  amountBucket: (...args: unknown[]) => amountBucket(...args),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  decodePaylinkInline: (...args: unknown[]) => decodePaylinkInline(...args),
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: Network.SANDBOX }) }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: () => ({}) }))

const { emitLinkOpened } = await import("../src/features/paylink/sponsoredPaylink")

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("emitLinkOpened", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    decodePaylinkInline.mockReturnValue({
      paylinkType: "0xsomedirecttype",
      taggingPublicKey: { toBuffer: () => KEY_BYTES },
      amount: 25n,
    })
  })

  it("emits one link_opened carrying only stage/flavor/bucket/hash — never the fragment or key", async () => {
    emitLinkOpened(ROLLUP_ADDRESS, FRAGMENT)
    await flush()
    expect(firePaylinkEvent).toHaveBeenCalledTimes(1)
    expect(firePaylinkEvent).toHaveBeenCalledWith({
      stage: "link_opened",
      flavor: "direct",
      amount_bucket: "<50",
      paylink_ph: PH,
    })
    // The hash is derived from the tagging key + network identity, on-device.
    expect(paylinkPh).toHaveBeenCalledWith({
      rollupAddress: ROLLUP_ADDRESS,
      taggingPublicKey: expect.objectContaining({ toBuffer: expect.any(Function) }),
    })
    // Privacy: nothing in the wire payload contains the fragment or raw key bytes.
    const wire = JSON.stringify(firePaylinkEvent.mock.calls)
    expect(wire).not.toContain(FRAGMENT)
    expect(wire).not.toContain("7,7,7")
  })

  it("labels the email paylink type as the email flavor", async () => {
    decodePaylinkInline.mockReturnValue({
      paylinkType: DEFAULT_CONTRACTS.paylinkEmail,
      taggingPublicKey: { toBuffer: () => KEY_BYTES },
      amount: 25n,
    })
    emitLinkOpened(ROLLUP_ADDRESS, FRAGMENT)
    await flush()
    expect(firePaylinkEvent).toHaveBeenCalledWith(expect.objectContaining({ flavor: "email" }))
  })

  it("swallows a malformed fragment — the screen owns the error card", async () => {
    decodePaylinkInline.mockImplementation(() => {
      throw new Error("bad fragment")
    })
    expect(() => emitLinkOpened(ROLLUP_ADDRESS, "garbage")).not.toThrow()
    await flush()
    expect(firePaylinkEvent).not.toHaveBeenCalled()
  })

  it("swallows a hash-derivation failure", async () => {
    paylinkPh.mockRejectedValueOnce(new Error("no subtle crypto"))
    expect(() => emitLinkOpened(ROLLUP_ADDRESS, FRAGMENT)).not.toThrow()
    await flush()
    expect(firePaylinkEvent).not.toHaveBeenCalled()
  })
})
