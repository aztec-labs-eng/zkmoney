import { describe, expect, it, vi } from "vitest"

import {
  isTerminalResetOutcome,
  runLegacyInstallReset,
  type LegacyInstallResetDeps,
  type OwnRegistryUser,
} from "../../src/onboarding/legacyInstallReset"

const OWN_L2 = "0x" + "11".repeat(32)
const NAMEHASH_ALICE = "0x" + "aa".repeat(32)
const NAMEHASH_OTHER = "0x" + "bb".repeat(32)
const ROLLUP = 7n
const FROZEN = 3n

function makeDeps(overrides: Partial<LegacyInstallResetDeps>): LegacyInstallResetDeps {
  return {
    readOwnUser: async () => null,
    composeNameHash: (tag) => (tag === "alice" ? NAMEHASH_ALICE : NAMEHASH_OTHER),
    localTag: "alice",
    ownL2Address: OWN_L2,
    currentRollupVersion: ROLLUP,
    isMigrationCompletedFor: vi.fn(async () => false),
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
    expect(deps.isMigrationCompletedFor).not.toHaveBeenCalled()
  })

  it("flags a stale profile on an obsolete l2Address (current rollup — no completion consult)", async () => {
    const deps = makeDeps({ readOwnUser: registered({ l2Address: "0x" + "99".repeat(32) }) })
    const outcome = await runLegacyInstallReset(deps)
    expect(outcome).toEqual({ status: "kept", tag: "alice", stale: true })
    expect(deps.isMigrationCompletedFor).not.toHaveBeenCalled()
  })

  it("defers a frozen-rollup record whose migration has not completed — hands off", async () => {
    const deps = makeDeps({ readOwnUser: registered({ rollupVersion: FROZEN }) })
    const outcome = await runLegacyInstallReset(deps)
    expect(outcome).toEqual({ status: "deferred" })
    expect(deps.isMigrationCompletedFor).toHaveBeenCalledWith(FROZEN)
  })

  it("flags stale on a frozen-rollup record once its migration completed (retry engine)", async () => {
    const deps = makeDeps({
      readOwnUser: registered({ rollupVersion: FROZEN }),
      isMigrationCompletedFor: vi.fn(async () => true),
    })
    const outcome = await runLegacyInstallReset(deps)
    expect(outcome).toEqual({ status: "kept", tag: "alice", stale: true })
  })

  it("noops when unregistered — no claim, no local mutation", async () => {
    const outcome = await runLegacyInstallReset(makeDeps({}))
    expect(outcome).toEqual({ status: "noop" })
  })

  it("noops when registered but no local tag exists", async () => {
    const outcome = await runLegacyInstallReset(makeDeps({ readOwnUser: registered(), localTag: null }))
    expect(outcome).toEqual({ status: "noop" })
  })

  it("noops when registered under a different nameHash — no discard, no writes", async () => {
    const outcome = await runLegacyInstallReset(
      makeDeps({ readOwnUser: registered({ nameHash: NAMEHASH_OTHER }) }),
    )
    expect(outcome).toEqual({ status: "noop" })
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
    expect(deps.isMigrationCompletedFor).not.toHaveBeenCalled()
  })
})

describe("isTerminalResetOutcome", () => {
  it("only kept gates future launches with the terminal marker", () => {
    expect(isTerminalResetOutcome({ status: "kept", tag: "alice", stale: false })).toBe(true)
    expect(isTerminalResetOutcome({ status: "noop" })).toBe(false)
    expect(isTerminalResetOutcome({ status: "deferred" })).toBe(false)
    expect(isTerminalResetOutcome({ status: "failed", error: new Error("x") })).toBe(false)
  })
})
