import { describe, expect, it, vi } from "vitest"

import {
  runLegacyInstallReset,
  type LegacyInstallResetDeps,
  type OwnRegistryUser,
} from "../../src/onboarding/legacyInstallReset"

const OWN_L2 = "0x" + "11".repeat(32)
const NAMEHASH_ALICE = "0x" + "aa".repeat(32)
const NAMEHASH_OTHER = "0x" + "bb".repeat(32)
const ROLLUP = 7n

function makeDeps(overrides: Partial<LegacyInstallResetDeps>): LegacyInstallResetDeps {
  return {
    readOwnUser: async () => null,
    composeNameHash: (tag) => (tag === "alice" ? NAMEHASH_ALICE : NAMEHASH_OTHER),
    localTag: "alice",
    ownL2Address: OWN_L2,
    currentRollupVersion: ROLLUP,
    discardLocalTag: vi.fn(async () => undefined),
    claimFreshTag: vi.fn(async () => ({ status: "registered" as const, tag: "fresh-tag" })),
    persistTag: vi.fn(async () => undefined),
    ...overrides,
  }
}

function registered(user: Partial<OwnRegistryUser> = {}): () => Promise<OwnRegistryUser> {
  return async () => ({
    nameHash: NAMEHASH_ALICE,
    l2Address: OWN_L2,
    rollupVersion: ROLLUP,
    ...user,
  })
}

describe("runLegacyInstallReset", () => {
  it("keeps a matching registration and touches nothing (idempotent)", async () => {
    const deps = makeDeps({ readOwnUser: registered() })
    const outcome = await runLegacyInstallReset(deps)
    expect(outcome).toEqual({ status: "kept", tag: "alice", stale: false })
    expect(deps.discardLocalTag).not.toHaveBeenCalled()
    expect(deps.claimFreshTag).not.toHaveBeenCalled()
    expect(deps.persistTag).not.toHaveBeenCalled()
  })

  it("keeps a matching registration but flags a stale profile (rolled rollupVersion)", async () => {
    const deps = makeDeps({ readOwnUser: registered({ rollupVersion: ROLLUP - 1n }) })
    const outcome = await runLegacyInstallReset(deps)
    expect(outcome).toEqual({ status: "kept", tag: "alice", stale: true })
    expect(deps.claimFreshTag).not.toHaveBeenCalled()
  })

  it("flags a stale profile on an obsolete l2Address too", async () => {
    const deps = makeDeps({ readOwnUser: registered({ l2Address: "0x" + "99".repeat(32) }) })
    const outcome = await runLegacyInstallReset(deps)
    expect(outcome).toEqual({ status: "kept", tag: "alice", stale: true })
  })

  it("discards the local tag when registered under a different nameHash — zero signup attempts", async () => {
    const deps = makeDeps({ readOwnUser: registered({ nameHash: NAMEHASH_OTHER }) })
    const outcome = await runLegacyInstallReset(deps)
    expect(outcome).toEqual({ status: "discarded" })
    expect(deps.discardLocalTag).toHaveBeenCalledTimes(1)
    expect(deps.claimFreshTag).not.toHaveBeenCalled()
    expect(deps.persistTag).not.toHaveBeenCalled()
  })

  it("lands discarded without a discard write when registered and no local tag exists", async () => {
    const deps = makeDeps({ readOwnUser: registered(), localTag: null })
    const outcome = await runLegacyInstallReset(deps)
    expect(outcome).toEqual({ status: "discarded" })
    expect(deps.discardLocalTag).not.toHaveBeenCalled()
  })

  it("claims fresh when unregistered, offering the legacy tag as the preferred candidate", async () => {
    const claimFreshTag = vi.fn(async (preferred: string | null) => ({
      status: "registered" as const,
      tag: preferred ?? "fresh-tag",
    }))
    const deps = makeDeps({ claimFreshTag })
    const outcome = await runLegacyInstallReset(deps)
    expect(claimFreshTag).toHaveBeenCalledWith("alice")
    expect(outcome).toEqual({ status: "claimed", tag: "alice" })
    expect(deps.persistTag).toHaveBeenCalledWith("alice")
  })

  it("persists whatever fresh tag the claim landed when the legacy name is gone", async () => {
    const deps = makeDeps({})
    const outcome = await runLegacyInstallReset(deps)
    expect(outcome).toEqual({ status: "claimed", tag: "fresh-tag" })
    expect(deps.persistTag).toHaveBeenCalledWith("fresh-tag")
  })

  it("fails without touching local state when the claim errors (retry next launch)", async () => {
    const boom = new Error("sponsor down")
    const deps = makeDeps({
      claimFreshTag: vi.fn(async () => {
        throw boom
      }),
    })
    const outcome = await runLegacyInstallReset(deps)
    expect(outcome).toEqual({ status: "failed", error: boom })
    expect(deps.discardLocalTag).not.toHaveBeenCalled()
    expect(deps.persistTag).not.toHaveBeenCalled()
  })

  it("fails on claim exhaustion", async () => {
    const deps = makeDeps({
      claimFreshTag: vi.fn(async () => ({ status: "exhausted" as const })),
    })
    const outcome = await runLegacyInstallReset(deps)
    expect(outcome.status).toBe("failed")
  })

  it("fails closed when the Registry read itself throws (decide nothing on a missing read)", async () => {
    const boom = new Error("RPC 503")
    const deps = makeDeps({
      readOwnUser: async () => {
        throw boom
      },
    })
    const outcome = await runLegacyInstallReset(deps)
    expect(outcome).toEqual({ status: "failed", error: boom })
    expect(deps.discardLocalTag).not.toHaveBeenCalled()
    expect(deps.claimFreshTag).not.toHaveBeenCalled()
  })
})
