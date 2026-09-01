// @vitest-environment node
import { describe, expect, it, vi } from "vitest"

const { loadClaimFpcPolicy, registerSponsorFpc, hasClaimFpcSubscription } = vi.hoisted(() => ({
  loadClaimFpcPolicy: vi.fn(),
  registerSponsorFpc: vi.fn(),
  hasClaimFpcSubscription: vi.fn(),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  loadClaimFpcPolicy,
  registerSponsorFpc,
  hasClaimFpcSubscription,
}))
// The wallet boots from a config profile, so getConfig() throws until one resolves. This suite is
// about registration ordering and never reads a config field, so it stubs the accessor rather than
// standing up a profile fetch.
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ network: "sandbox" }),
}))

import { claimSponsorContext } from "../src/features/onboarding/accountSetup"

const POLICY = { root: "0xpolicy" }
const BUNDLED = { name: "ClaimFPC:bundled" }
const REGISTERED = { name: "ClaimFPC:registered" }

const address = (s: string) => ({ toString: () => s } as never)

function deps(fpc: string, account: string) {
  loadClaimFpcPolicy.mockResolvedValue({ policy: POLICY, fpcAddress: address(fpc) })
  return {
    wallet: { pxe: {}, node: {} },
    account: { getAddress: () => address(account) },
    contractService: { getArtifactForContract: vi.fn().mockResolvedValue(BUNDLED) },
  } as never
}

describe("claimSponsorContext", () => {
  it("registers the FPC before reading its subscription utility", async () => {
    const order: string[] = []
    registerSponsorFpc.mockImplementation(async () => {
      order.push("register")
      return REGISTERED
    })
    hasClaimFpcSubscription.mockImplementation(async () => {
      order.push("read")
      return true
    })

    const sponsor = await claimSponsorContext(deps("0xfpc1", "0xacc1"))

    // A read against an unregistered FPC throws, and the throw reads as "unsubscribed" — which
    // replays the one-per-account claim nullifier on any device whose PXE never held the FPC.
    expect(order).toEqual(["register", "read"])
    // The read runs against the registered artifact, not the bundled one it was built from.
    expect(hasClaimFpcSubscription.mock.calls[0][2]).toBe(REGISTERED)
    expect(sponsor.fpcArtifact).toBe(REGISTERED)
    expect(sponsor.subscribe).toBeUndefined()
  })

  it("registers on every sponsored op, including one riding the memoized answer", async () => {
    registerSponsorFpc.mockReset()
    hasClaimFpcSubscription.mockReset()
    registerSponsorFpc.mockResolvedValue(REGISTERED)
    hasClaimFpcSubscription.mockResolvedValue(true)

    await claimSponsorContext(deps("0xfpc2", "0xacc2"))
    await claimSponsorContext(deps("0xfpc2", "0xacc2"))

    // The FPC's entrypoint needs the instance in the PXE whichever leg the batch rides, so
    // registration is per op; only the chain answer is memoized.
    expect(registerSponsorFpc).toHaveBeenCalledTimes(2)
    expect(hasClaimFpcSubscription).toHaveBeenCalledTimes(1)
  })
})
