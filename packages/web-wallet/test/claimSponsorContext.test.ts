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
import { RAIL_REGISTERED } from "../src/features/onboarding/rails"

const POLICY = { root: "0xpolicy" }
const BUNDLED = { name: "ClaimFPC:bundled" }
const REGISTERED = { name: "ClaimFPC:registered" }
/** The deployment's second rail: what the wallet's declared name resolves to. */
const SPONSORED_RAIL = { railId: 1, name: RAIL_REGISTERED, gate: "nameClaim", policy: POLICY }

const address = (s: string) => ({ toString: () => s } as never)

function deps(fpc: string, account: string) {
  loadClaimFpcPolicy.mockResolvedValue({ rail: SPONSORED_RAIL, fpcAddress: address(fpc) })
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

    const sponsor = await claimSponsorContext(deps("0xfpc1", "0xacc1"), RAIL_REGISTERED)

    // A read against an unregistered FPC throws, and the throw reads as "unsubscribed" — which
    // replays the rail's one-per-identity nullifier on any device whose PXE never held the FPC.
    expect(order).toEqual(["register", "read"])
    // The read runs against the registered artifact, not the bundled one it was built from.
    expect(hasClaimFpcSubscription.mock.calls[0][2]).toBe(REGISTERED)
    expect(sponsor.fpcArtifact).toBe(REGISTERED)
    expect(sponsor.subscribe).toBeUndefined()
  })

  it("carries the id, gate and policy of the rail it was asked for", async () => {
    registerSponsorFpc.mockReset()
    hasClaimFpcSubscription.mockReset()
    registerSponsorFpc.mockResolvedValue(REGISTERED)
    hasClaimFpcSubscription.mockResolvedValue(true)

    const sponsor = await claimSponsorContext(deps("0xfpc3", "0xacc3"), RAIL_REGISTERED)

    // The wallet declares a NAME; the deployment's manifest decides which rail_id that is, and
    // every leg of the batch — the entrypoint's rail_id, the policy it proves against, the
    // subscription it reads — has to come from that one answer.
    expect(loadClaimFpcPolicy.mock.calls[0][1]).toBe(RAIL_REGISTERED)
    expect(sponsor.railId).toBe(SPONSORED_RAIL.railId)
    expect(sponsor.gate).toBe(SPONSORED_RAIL.gate)
    expect(sponsor.policy).toBe(POLICY)
    // The subscription read is scoped to the same rail.
    expect(hasClaimFpcSubscription.mock.calls[0][4]).toBe(SPONSORED_RAIL.railId)
  })

  it("registers on every sponsored op, including one riding the memoized answer", async () => {
    registerSponsorFpc.mockReset()
    hasClaimFpcSubscription.mockReset()
    registerSponsorFpc.mockResolvedValue(REGISTERED)
    hasClaimFpcSubscription.mockResolvedValue(true)

    await claimSponsorContext(deps("0xfpc2", "0xacc2"), RAIL_REGISTERED)
    await claimSponsorContext(deps("0xfpc2", "0xacc2"), RAIL_REGISTERED)

    // The FPC's entrypoint needs the instance in the PXE whichever leg the batch rides, so
    // registration is per op; only the chain answer is memoized.
    expect(registerSponsorFpc).toHaveBeenCalledTimes(2)
    expect(hasClaimFpcSubscription).toHaveBeenCalledTimes(1)
  })
})
