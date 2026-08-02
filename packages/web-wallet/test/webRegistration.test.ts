import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { zeroAddress, type Address, type Hex } from "viem"
import {
  PendingRegistrationStore,
  type OxideResumeDeps,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"

import {
  applyIdentityOutcome,
  getPendingStore,
  hasCustody,
  hasDetectionSettled,
  isTagPresentationPending,
  pendingL2SetupRecord,
  pendingNoCustodyRecord,
  completeL2Setup,
  resetDetectionSettledForTests,
  runDetectionTick,
  startDetectionLoop,
} from "../src/features/onboarding/webRegistration"
import type { WebWalletConfig } from "../src/config/env"
import {
  clearWalletIdentity,
  confirmWalletIdentity,
  loadWalletIdentity,
  retractPendingWalletIdentity,
  saveWalletIdentity,
  type WalletIdentity,
} from "../src/features/identity/walletIdentity"

const ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address
const OTHER = "0x00000000000000000000000000000000000000bb" as Address
const NAME_HASH = `0x${"77".repeat(32)}` as Hex
const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex

function resetStore(): PendingRegistrationStore {
  ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
  localStorage.clear()
  return getPendingStore()
}

function record(over: Partial<PendingRegistrationRecord> = {}): Omit<PendingRegistrationRecord, "account"> {
  return {
    tag: "alice",
    nameHash: NAME_HASH,
    l2Address: L2_ADDRESS,
    l1ChainId: 11155111,
    claim: { signature: `0x${"ce".repeat(65)}` as Hex, nonce: "1", deadline: "999" },
    phase: "submitted",
    retries: 0,
    startTime: Date.now(),
    ...over,
  }
}

function detectionDeps(store: PendingRegistrationStore, l1Over: Record<string, unknown> = {}) {
  return {
    env: {
      registry: OTHER,
      factory: OTHER,
      entryPoint: OTHER,
      ensDomain: "oxidestaging.eth",
      resolver: OTHER,
      rollupVersion: 3n,
      l1ChainId: 11155111,
    },
    l1: {
      predictAccountAddress: vi.fn(async () => ACCOUNT),
      getAccountNonce: vi.fn(async () => 0n),
      readUserAddress: vi.fn(async () => zeroAddress),
      getUser: vi.fn(async () => ({ nameHash: `0x${"00".repeat(32)}`, l2Address: L2_ADDRESS })),
      getUserOpHash: vi.fn(async () => `0x${"ab".repeat(32)}`),
      getAuthKeys: vi.fn(async () => []),
      getCode: vi.fn(async () => undefined),
      ...l1Over,
    },
    readClient: {
      status: vi.fn(async () => ({ deployed: false, registered: false })),
      receipt: vi.fn(async () => ({ receipt: null })),
    },
    pendingStore: store,
    // No getSignDeps: boot detection is credential-free by construction.
  } as unknown as OxideResumeDeps
}

beforeEach(() => {
  resetDetectionSettledForTests()
  resetStore()
  clearWalletIdentity()
})

describe("walletIdentity — phase helpers", () => {
  it("round-trips the pending marker and confirms it away", () => {
    saveWalletIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1, pending: true })
    expect(loadWalletIdentity()?.pending).toBe(true)
    confirmWalletIdentity()
    const settled = loadWalletIdentity()
    expect(settled?.handle).toBe("alice")
    expect(settled?.pending).toBeUndefined()
  })

  it("retracts only a pending identity — a settled one is never cleared", () => {
    saveWalletIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1 })
    retractPendingWalletIdentity()
    expect(loadWalletIdentity()).not.toBeNull()

    saveWalletIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1, pending: true })
    retractPendingWalletIdentity()
    expect(loadWalletIdentity()).toBeNull()
  })
})

describe("tag presentation gate", () => {
  const pendingIdentity: WalletIdentity = {
    handle: "alice",
    address: L2_ADDRESS,
    claimedAt: 1,
    pending: true,
  }

  it("renders claiming-in-progress until the first detection settles", () => {
    expect(isTagPresentationPending(pendingIdentity, false, null)).toBe(true)
  })

  it("keeps pending presentation while a non-terminal record remains after settle", () => {
    const rec = { ...record(), account: ACCOUNT } as PendingRegistrationRecord
    expect(isTagPresentationPending(pendingIdentity, true, rec)).toBe(true)
  })

  it("settles once detection ran and no live record remains", () => {
    expect(isTagPresentationPending(pendingIdentity, true, null)).toBe(false)
  })

  it("never gates a non-pending identity", () => {
    expect(isTagPresentationPending({ ...pendingIdentity, pending: undefined }, false, null)).toBe(
      false,
    )
  })
})

describe("runDetectionTick — identity consequences + settle", () => {
  it("a lost race retracts the pending identity and marks detection settled", async () => {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record())
    saveWalletIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1, pending: true })

    const deps = detectionDeps(store, { readUserAddress: vi.fn(async () => OTHER) })
    expect(await runDetectionTick(deps)).toBe("taken")
    expect(loadWalletIdentity()).toBeNull()
    expect(store.get(ACCOUNT)?.phase).toBe("failed_taken")
    expect(hasDetectionSettled()).toBe(true)
  })

  it("a confirmed registration settles the pending identity", async () => {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record())
    saveWalletIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1, pending: true })

    const deps = detectionDeps(store, { readUserAddress: vi.fn(async () => ACCOUNT) })
    expect(await runDetectionTick(deps)).toBe("confirmed")
    expect(loadWalletIdentity()?.pending).toBeUndefined()
  })

  it("performs no gated calls — detection works with only open routes and public reads", async () => {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record())
    const deps = detectionDeps(store)
    await runDetectionTick(deps)
    // The deps carry no sign half at all; the record stays pending with zero budget consumed.
    expect(store.get(ACCOUNT)?.retries).toBe(0)
  })

  it("marks settled even when the tick itself fails — a blip must not pin pending copy forever", async () => {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record())
    const deps = detectionDeps(store, {
      readUserAddress: vi.fn(async () => {
        throw new Error("rpc down")
      }),
    })
    // The machine swallows transient failures into a backed-off "pending" — never a rejection.
    await expect(runDetectionTick(deps)).resolves.toBe("pending")
    expect(hasDetectionSettled()).toBe(true)
    expect(store.get(ACCOUNT)?.nextAttemptAt).toBeDefined()
  })

  it("applyIdentityOutcome retracts on failed and needs_recovery too", () => {
    saveWalletIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1, pending: true })
    applyIdentityOutcome("failed")
    expect(loadWalletIdentity()).toBeNull()

    saveWalletIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1, pending: true })
    applyIdentityOutcome("needs_recovery")
    expect(loadWalletIdentity()).toBeNull()
  })
})

describe("runBootDetection", () => {
  it("settles the presentation gate even when the deps build fails", async () => {
    // A cold-boot RPC blip must not pin the tag surfaces in claiming-in-progress for the session.
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record())
    const { runBootDetection } = await import("../src/features/onboarding/webRegistration")
    await expect(
      runBootDetection({ l1RpcUrl: "http://127.0.0.1:1" } as never),
    ).rejects.toBeDefined()
    expect(hasDetectionSettled()).toBe(true)
  })

  it("settles without building RPC deps when no record exists", async () => {
    resetStore()
    const { runBootDetection } = await import("../src/features/onboarding/webRegistration")
    expect(await runBootDetection({} as never)).toBe("idle")
    expect(hasDetectionSettled()).toBe(true)
  })
})

describe("finish-pending-setup discovery", () => {
  it("finds a live record still carrying its claim once custody is proven", async () => {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record({ userOpHash: `0x${"ab".repeat(32)}` as Hex }))
    expect(pendingL2SetupRecord()?.account).toBe(ACCOUNT)
  })

  describe("custody gate", () => {
    it("refuses a record whose op never reached the bundler", async () => {
      // The ClaimFPC subscription is one per account ever — spending it for an op that may not
      // exist is unrecoverable, so an ambiguous or credential-failed record is not completable.
      const store = resetStore()
      await store.upsert(
        ACCOUNT,
        {},
        record({ attempt: { userOpHash: `0x${"ab".repeat(32)}` as Hex, attemptedAt: 1 } }),
      )
      expect(pendingL2SetupRecord()).toBeNull()
      expect(pendingNoCustodyRecord()?.account).toBe(ACCOUNT)
    })

    it("refuses a record left by a credential failure (attempt cleared, nothing sent)", async () => {
      const store = resetStore()
      await store.upsert(ACCOUNT, {}, record({ attempt: undefined }))
      expect(pendingL2SetupRecord()).toBeNull()
      expect(pendingNoCustodyRecord()?.account).toBe(ACCOUNT)
    })

    it("hasCustody accepts a promoted hash or a confirmed close, nothing else", async () => {
      const base = { ...record(), account: ACCOUNT } as PendingRegistrationRecord
      expect(hasCustody(base)).toBe(false)
      expect(hasCustody({ ...base, userOpHash: `0x${"ab".repeat(32)}` as Hex })).toBe(true)
      expect(hasCustody({ ...base, phase: "confirmed" })).toBe(true)
    })

    it("a custody-bearing record is not offered as no-custody", async () => {
      const store = resetStore()
      await store.upsert(ACCOUNT, {}, record({ userOpHash: `0x${"ab".repeat(32)}` as Hex }))
      expect(pendingNoCustodyRecord()).toBeNull()
    })
  })

  it("finds a record closed confirmed before the L2 step — invisible to current()", async () => {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record())
    await store.close(ACCOUNT, "confirmed")
    expect(store.current()).toBeNull()
    const found = pendingL2SetupRecord()
    expect(found?.account).toBe(ACCOUNT)
    expect(found?.claim).toBeDefined()
  })

  it("returns nothing once the L2 step completed", async () => {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record())
    await completeL2Setup(ACCOUNT)
    await store.close(ACCOUNT, "confirmed")
    expect(pendingL2SetupRecord()).toBeNull()
  })

  it("completeL2Setup is a no-op without a record (the sync path creates none)", async () => {
    resetStore()
    await expect(completeL2Setup(ACCOUNT)).resolves.toBeUndefined()
  })
})

describe("startDetectionLoop", () => {
  const config = {} as WebWalletConfig

  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(Math, "random").mockReturnValue(0)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("an in-session record re-arms the loop and a confirming tick closes it without a reload", async () => {
    const store = resetStore()
    const tick = vi.fn(async () => {
      await store.close(ACCOUNT, "confirmed")
      return "confirmed" as const
    })
    const stop = startDetectionLoop(config, { buildDeps: async () => detectionDeps(store), tick })
    await store.upsert(ACCOUNT, {}, record())
    await vi.advanceTimersByTimeAsync(5_000)
    expect(tick).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(300_000)
    expect(tick).toHaveBeenCalledTimes(1)
    stop()
  })

  it("polls fast inside the first minute, then slows to the 45s cadence", async () => {
    const store = resetStore()
    const tick = vi.fn(async () => "pending" as const)
    const stop = startDetectionLoop(config, { buildDeps: async () => detectionDeps(store), tick })
    await store.upsert(ACCOUNT, {}, record())
    await vi.advanceTimersByTimeAsync(60_000)
    const fastTicks = tick.mock.calls.length
    expect(fastTicks).toBeGreaterThanOrEqual(10)
    await vi.advanceTimersByTimeAsync(45_000)
    expect(tick.mock.calls.length).toBe(fastTicks + 1)
    stop()
  })

  it("leaves a record younger than the grace window alone on an immediate tick", async () => {
    const store = resetStore()
    const tick = vi.fn(async () => "pending" as const)
    const stop = startDetectionLoop(config, { buildDeps: async () => detectionDeps(store), tick })
    await store.upsert(ACCOUNT, {}, record())
    document.dispatchEvent(new Event("visibilitychange"))
    await vi.advanceTimersByTimeAsync(0)
    expect(tick).not.toHaveBeenCalled()
    stop()
  })

  it("stop() disarms the loop for good", async () => {
    const store = resetStore()
    const tick = vi.fn(async () => "pending" as const)
    const stop = startDetectionLoop(config, { buildDeps: async () => detectionDeps(store), tick })
    await store.upsert(ACCOUNT, {}, record())
    stop()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(tick).not.toHaveBeenCalled()
  })

  it("reuses the deps build across ticks and rebuilds after a failed one", async () => {
    const store = resetStore()
    const buildDeps = vi.fn(async () => detectionDeps(store))
    const tick = vi
      .fn<(deps: OxideResumeDeps) => Promise<"pending">>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue("pending")
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const stop = startDetectionLoop(config, { buildDeps, tick })
    await store.upsert(ACCOUNT, {}, record())
    await vi.advanceTimersByTimeAsync(15_000)
    expect(tick.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(buildDeps).toHaveBeenCalledTimes(2)
    stop()
  })
})
