import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { zeroAddress, type Address, type Hex } from "viem"
import {
  NameClaimStore,
  PendingRegistrationStore,
  type OxideResumeDeps,
  type OxideSignDeps,
  type PendingRegistrationRecord,
  type XSessionCredential,
} from "@obsidion/front-core"

const { readNameClaimLog, fireEvent } = vi.hoisted(() => ({
  readNameClaimLog: vi.fn(),
  fireEvent: vi.fn(),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  readNameClaimLog,
}))
vi.mock("../src/lib/analytics", () => ({ fireEvent }))

import {
  abandonPendingRegistration,
  acknowledgeLostRegistration,
  applyIdentityOutcome,
  getPendingStore,
  hasCustody,
  hasDetectionSettled,
  isTagPresentationPending,
  lostRegistrationNotice,
  pendingNoCustodyRecord,
  resetDetectionSettledForTests,
  runDetectionTick,
  startDetectionLoop,
} from "../src/features/onboarding/webRegistration"
import type { WebWalletConfig } from "../src/config/env"
import { buildRetrySignDeps, type OnboardingKeys } from "../src/features/onboarding/oxideOnboarding"
import { WebStorageAdapter } from "../src/platform/storage/WebStorageAdapter"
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
const LOG_ENTRY = {
  nameHash: NAME_HASH,
  signature: `0x${"ce".repeat(65)}` as Hex,
  nonce: "7",
  deadline: "1700021600",
}

function resetStore(): PendingRegistrationStore {
  ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
  NameClaimStore.resetForTests()
  localStorage.clear()
  NameClaimStore.get(new WebStorageAdapter())
  return getPendingStore()
}

function record(over: Partial<PendingRegistrationRecord> = {}): Omit<PendingRegistrationRecord, "account"> {
  return {
    tag: "alice",
    nameHash: NAME_HASH,
    l2Address: L2_ADDRESS,
    l1ChainId: 11155111,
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
      getUser: vi.fn(async () => ({
        nameHash: `0x${"00".repeat(32)}`,
        l2Address: L2_ADDRESS,
        rollupVersion: 3n,
      })),
      getUserOpHash: vi.fn(async () => `0x${"ab".repeat(32)}`),
      getAuthKeys: vi.fn(async () => []),
      getCode: vi.fn(async () => undefined),
      ...l1Over,
    },
    readClient: {
      receipt: vi.fn(async () => ({ receipt: null })),
    },
    pendingStore: store,
    // A stub client: readNameClaimLog is mocked, so only its presence matters.
    publicClient: {},
    // No getSignDeps: boot detection is credential-free by construction.
  } as unknown as OxideResumeDeps
}

beforeEach(() => {
  resetDetectionSettledForTests()
  resetStore()
  clearWalletIdentity()
  readNameClaimLog.mockReset()
  readNameClaimLog.mockResolvedValue(LOG_ENTRY)
  fireEvent.mockReset()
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

  it("gates a pending identity — only a confirmation write opens it", () => {
    expect(isTagPresentationPending(pendingIdentity)).toBe(true)
  })

  it("stays shut for a pending identity whose record is already gone", () => {
    // The fail-closed case: nothing about a missing record proves the name was ever won.
    expect(isTagPresentationPending(pendingIdentity)).toBe(true)
  })

  it("never gates a non-pending identity", () => {
    expect(isTagPresentationPending({ ...pendingIdentity, pending: undefined })).toBe(false)
    expect(isTagPresentationPending(null)).toBe(false)
  })
})

describe("boot reconcile — the record close and the identity write are not one write", () => {
  const pendingIdentity: WalletIdentity = {
    handle: "alice",
    address: L2_ADDRESS,
    claimedAt: 1,
    pending: true,
  }

  /** Seeds storage as if the tick crashed between closing the record and updating the identity. */
  async function crashedAfterClose(phase: PendingRegistrationRecord["phase"]) {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record())
    await store.close(ACCOUNT, phase)
    saveWalletIdentity(pendingIdentity)
    return store
  }

  async function boot() {
    const { runBootDetection } = await import("../src/features/onboarding/webRegistration")
    return runBootDetection({} as never)
  }

  it("retracts a pending identity whose race was lost", async () => {
    const store = await crashedAfterClose("failed_taken")
    expect(await boot()).toBe("idle")
    expect(loadWalletIdentity()).toBeNull()
    expect(isTagPresentationPending(loadWalletIdentity())).toBe(false)
    // The steer survives: the closed record is what tells the user which name went.
    expect(lostRegistrationNotice()).toEqual({ kind: "taken", tag: "alice" })
    expect(store.current()).toBeNull()
  })

  it("retracts a pending identity whose claim was abandoned", async () => {
    await crashedAfterClose("failed_terminal")
    await boot()
    expect(loadWalletIdentity()).toBeNull()
  })

  it("settles a pending identity whose record confirmed in another tab", async () => {
    await crashedAfterClose("confirmed")
    await boot()
    expect(loadWalletIdentity()?.pending).toBeUndefined()
    expect(isTagPresentationPending(loadWalletIdentity())).toBe(false)
  })

  it("retracts on the durable recovery marker, which closes its record confirmed", async () => {
    // needs_recovery closes the record `confirmed` — only the marker distinguishes it from a win.
    resetStore()
    saveWalletIdentity(pendingIdentity)
    applyIdentityOutcome("needs_recovery")
    saveWalletIdentity(pendingIdentity)

    await boot()
    expect(loadWalletIdentity()).toBeNull()
  })

  it("leaves a pending identity gated when nothing resolves it", async () => {
    resetStore()
    saveWalletIdentity(pendingIdentity)
    expect(await boot()).toBe("idle")
    expect(isTagPresentationPending(loadWalletIdentity())).toBe(true)
  })

  it("leaves a live record to the tick rather than deciding it from an older close", async () => {
    const store = resetStore()
    await store.upsert(OTHER, {}, record({ startTime: Date.now() - 60_000 }))
    await store.close(OTHER, "failed_taken")
    await store.upsert(ACCOUNT, {}, record())
    saveWalletIdentity(pendingIdentity)

    // The deps build fails (no config), but the reconcile ran first and must not have retracted.
    await expect(boot()).rejects.toBeDefined()
    expect(loadWalletIdentity()?.pending).toBe(true)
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

describe("custody discovery", () => {
  it("offers a record whose op never reached the bundler as no-custody", async () => {
    const store = resetStore()
    await store.upsert(
      ACCOUNT,
      {},
      record({ attempt: { userOpHash: `0x${"ab".repeat(32)}` as Hex, attemptedAt: 1 } }),
    )
    expect(pendingNoCustodyRecord()?.account).toBe(ACCOUNT)
  })

  it("offers a record left by a credential failure (attempt cleared, nothing sent)", async () => {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record({ attempt: undefined }))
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

describe("confirmed side effects", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** A record the tick will close confirmed, plus deps that read the name back as ours. */
  async function confirmingWorld(over: Partial<PendingRegistrationRecord> = {}) {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record({ submittedAt: Date.now() - 4_000, ...over }))
    return { store, deps: detectionDeps(store, { readUserAddress: vi.fn(async () => ACCOUNT) }) }
  }

  it("caches the NameClaimed log entry, keyed by L2 account", async () => {
    const { deps } = await confirmingWorld()
    expect(await runDetectionTick(deps)).toBe("confirmed")

    await vi.waitFor(async () =>
      expect(await NameClaimStore.get().get(L2_ADDRESS)).toEqual({
        address: L2_ADDRESS,
        handle: "alice",
        nameHash: LOG_ENTRY.nameHash,
        signature: LOG_ENTRY.signature,
        nonce: LOG_ENTRY.nonce,
        deadline: LOG_ENTRY.deadline,
      }),
    )
    expect(readNameClaimLog.mock.calls[0][2]).toBe(ACCOUNT)
  })

  it("still confirms when the log read throws — the cache is not a gate", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    readNameClaimLog.mockRejectedValue(new Error("rpc down"))
    const { deps } = await confirmingWorld()
    saveWalletIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1, pending: true })

    expect(await runDetectionTick(deps)).toBe("confirmed")
    expect(loadWalletIdentity()?.pending).toBeUndefined()
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalled())
    expect(await NameClaimStore.get().get(L2_ADDRESS)).toBeNull()
  })

  it("still confirms when the cache write throws", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const { deps } = await confirmingWorld()
    vi.spyOn(NameClaimStore.get(), "put").mockRejectedValue(new Error("quota exceeded"))
    saveWalletIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1, pending: true })

    expect(await runDetectionTick(deps)).toBe("confirmed")
    expect(loadWalletIdentity()?.pending).toBeUndefined()
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalled())
  })

  it("fires onboarding_tag_claimed with the durable custody→confirmed duration", async () => {
    const { deps } = await confirmingWorld({ submittedAt: Date.now() - 4_000 })
    await runDetectionTick(deps)

    expect(fireEvent).toHaveBeenCalledWith("onboarding_tag_claimed", {
      custody_to_confirmed_ms: expect.any(Number),
    })
    expect(fireEvent.mock.calls[0][1].custody_to_confirmed_ms).toBeGreaterThanOrEqual(4_000)
  })

  it("fires nothing when custody was never established", async () => {
    const { deps } = await confirmingWorld({ submittedAt: undefined })
    await runDetectionTick(deps)
    expect(fireEvent).not.toHaveBeenCalled()
  })
})

describe("lost-race notice", () => {
  const pending: WalletIdentity = {
    handle: "alice",
    address: L2_ADDRESS,
    claimedAt: 1,
    pending: true,
  }

  it("tells the user their name was taken, once", async () => {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record())
    saveWalletIdentity(pending)

    await runDetectionTick(detectionDeps(store, { readUserAddress: vi.fn(async () => OTHER) }))
    // The identity is gone; the closed record is the only thing left that knows why.
    expect(loadWalletIdentity()).toBeNull()
    expect(lostRegistrationNotice()).toEqual({ kind: "taken", tag: "alice" })

    acknowledgeLostRegistration()
    expect(lostRegistrationNotice()).toBeNull()
  })

  it("steers a terminal failure differently from a lost race", async () => {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record())
    await store.close(ACCOUNT, "failed_terminal")
    expect(lostRegistrationNotice()).toEqual({ kind: "failed", tag: "alice" })
  })

  it("says nothing about a confirmed registration", async () => {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record())
    await store.close(ACCOUNT, "confirmed")
    expect(lostRegistrationNotice()).toBeNull()
  })

  it("carries needs_recovery, which closes its record confirmed and hides from the query", () => {
    resetStore()
    saveWalletIdentity(pending)
    applyIdentityOutcome("needs_recovery")
    expect(lostRegistrationNotice()).toEqual({ kind: "recovery", tag: "alice" })

    // Marked once: a second outcome must not overwrite the tag that actually lost the name.
    saveWalletIdentity({ ...pending, handle: "bob" })
    applyIdentityOutcome("needs_recovery")
    expect(lostRegistrationNotice()).toEqual({ kind: "recovery", tag: "alice" })

    acknowledgeLostRegistration()
    expect(lostRegistrationNotice()).toBeNull()
  })

  it("never fires for a settled identity — nothing was lost", () => {
    resetStore()
    saveWalletIdentity({ ...pending, pending: undefined })
    applyIdentityOutcome("needs_recovery")
    expect(loadWalletIdentity()).not.toBeNull()
    expect(lostRegistrationNotice()).toBeNull()
  })

  it("start-over closes an escalated record with no custody so the tag surfaces reopen", async () => {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record({ retries: 3 }))
    saveWalletIdentity(pending)

    expect(await abandonPendingRegistration()).toBe(true)
    expect(store.current()).toBeNull()
    expect(loadWalletIdentity()).toBeNull()
    // The user chose this exit, so it is not also reported back to them as a failure.
    expect(lostRegistrationNotice()).toBeNull()
    expect(isTagPresentationPending(loadWalletIdentity())).toBe(false)
  })

  it("refuses start-over while the op may still land, keeping the record and its identity", async () => {
    const store = resetStore()
    await store.upsert(
      ACCOUNT,
      {},
      record({ userOpHash: `0x${"ab".repeat(32)}` as Hex, retries: 3 }),
    )
    saveWalletIdentity(pending)

    expect(await abandonPendingRegistration()).toBe(false)
    expect(store.current()?.phase).toBe("submitted")
    expect(loadWalletIdentity()?.pending).toBe(true)
  })

  it("refuses start-over on a stamped attempt — the POST may have been accepted", async () => {
    const store = resetStore()
    await store.upsert(
      ACCOUNT,
      {},
      record({ attempt: { userOpHash: `0x${"ab".repeat(32)}` as Hex, attemptedAt: 1 } }),
    )
    expect(await abandonPendingRegistration()).toBe(false)
    expect(store.current()).not.toBeNull()
  })

  it("acknowledges the event, not the account — a later failure surfaces its own notice", async () => {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record())
    await store.close(ACCOUNT, "failed_taken")
    acknowledgeLostRegistration()
    expect(lostRegistrationNotice()).toBeNull()

    // Same deterministic account, a second claim, a second loss.
    await store.upsert(ACCOUNT, { phase: "submitted", tag: "bob", endTime: undefined })
    await store.close(ACCOUNT, "failed_terminal")
    expect(lostRegistrationNotice()).toEqual({ kind: "failed", tag: "bob" })
  })

  it("a recovery dismissal never acknowledges an unrelated failed record", async () => {
    const store = resetStore()
    await store.upsert(OTHER, {}, record({ startTime: Date.now() - 60_000 }))
    await store.close(OTHER, "failed_taken")
    saveWalletIdentity(pending)
    applyIdentityOutcome("needs_recovery")

    expect(lostRegistrationNotice()).toEqual({ kind: "recovery", tag: "alice" })
    acknowledgeLostRegistration()
    // The taken record was never shown, so it is still owed.
    expect(lostRegistrationNotice()).toEqual({ kind: "taken", tag: "alice" })
  })
})

describe("startDetectionLoop", () => {
  // The band's wrong-chain predicate compares against the config, so it must match the fixture.
  const config = { l1ChainId: 11155111 } as WebWalletConfig
  const HASH = `0x${"ab".repeat(32)}` as Hex

  let hidden = false

  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(Math, "random").mockReturnValue(0)
    hidden = false
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (hidden ? "hidden" : "visible"),
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    Reflect.deleteProperty(document, "visibilityState")
  })

  /** Flip the tab's visibility exactly as the browser does: state first, then the event. */
  const setHidden = (next: boolean) => {
    hidden = next
    document.dispatchEvent(new Event("visibilitychange"))
  }

  it("an in-session record re-arms the loop and a confirming tick closes it without a reload", async () => {
    const store = resetStore()
    const tick = vi.fn(async () => {
      await store.close(ACCOUNT, "confirmed")
      return "confirmed" as const
    })
    const stop = startDetectionLoop(config, { buildDeps: async () => detectionDeps(store), tick })
    await store.upsert(ACCOUNT, {}, record({ userOpHash: HASH }))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(tick).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(300_000)
    expect(tick).toHaveBeenCalledTimes(1)
    stop()
  })

  it("a custody record stays on the fast cadence however old it is", async () => {
    const store = resetStore()
    const tick = vi.fn(async () => "pending" as const)
    const stop = startDetectionLoop(config, { buildDeps: async () => detectionDeps(store), tick })
    await store.upsert(
      ACCOUNT,
      {},
      record({ userOpHash: HASH, startTime: Date.now() - 10 * 60_000 }),
    )
    await vi.advanceTimersByTimeAsync(60_000)
    expect(tick.mock.calls.length).toBeGreaterThanOrEqual(10)
    stop()
  })

  it("a record with no custody polls on the slow cadence — only a user action moves it", async () => {
    const store = resetStore()
    const tick = vi.fn(async () => "pending" as const)
    const stop = startDetectionLoop(config, { buildDeps: async () => detectionDeps(store), tick })
    await store.upsert(ACCOUNT, {}, record({ startTime: Date.now() - 60_000 }))
    // The list-change tick fires once immediately (the machine's own nextAttemptAt gate absorbs
    // it in production); the slow band governs everything after.
    await vi.advanceTimersByTimeAsync(0)
    expect(tick).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(44_000)
    expect(tick).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(tick).toHaveBeenCalledTimes(2)
    stop()
  })

  it("a custody-proven record for another chain is slow-banded — its tick stamps no backoff", async () => {
    const store = resetStore()
    const tick = vi.fn(async () => "pending" as const)
    const stop = startDetectionLoop(config, { buildDeps: async () => detectionDeps(store), tick })
    await store.upsert(
      ACCOUNT,
      {},
      record({ userOpHash: HASH, l1ChainId: 1, startTime: Date.now() - 60_000 }),
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(tick).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(44_000)
    expect(tick).toHaveBeenCalledTimes(1)
    stop()
  })

  it("an escalated record falls back to the slow cadence", async () => {
    const store = resetStore()
    const tick = vi.fn(async () => "pending" as const)
    const stop = startDetectionLoop(config, { buildDeps: async () => detectionDeps(store), tick })
    await store.upsert(
      ACCOUNT,
      {},
      record({ userOpHash: HASH, retries: 3, startTime: Date.now() - 60_000 }),
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(tick).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(44_000)
    expect(tick).toHaveBeenCalledTimes(1)
    stop()
  })

  it("the record's own backoff floors the fast band — a server Retry-After wins", async () => {
    const store = resetStore()
    const tick = vi.fn(async () => "pending" as const)
    const stop = startDetectionLoop(config, { buildDeps: async () => detectionDeps(store), tick })
    await store.upsert(
      ACCOUNT,
      {},
      record({
        userOpHash: HASH,
        startTime: Date.now() - 60_000,
        nextAttemptAt: Date.now() + 30_000,
      }),
    )
    // The immediate change tick still fires (the machine gates on nextAttemptAt itself); the
    // SCHEDULED cadence is what the floor stretches from 5s to 30s.
    await vi.advanceTimersByTimeAsync(0)
    expect(tick).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(29_000)
    expect(tick).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(tick).toHaveBeenCalledTimes(2)
    stop()
  })

  it("leaves a record younger than the grace window alone on an immediate tick", async () => {
    const store = resetStore()
    const tick = vi.fn(async () => "pending" as const)
    const stop = startDetectionLoop(config, { buildDeps: async () => detectionDeps(store), tick })
    await store.upsert(ACCOUNT, {}, record({ userOpHash: HASH }))
    document.dispatchEvent(new Event("visibilitychange"))
    await vi.advanceTimersByTimeAsync(0)
    expect(tick).not.toHaveBeenCalled()
    stop()
  })

  it("a list change past the grace window ticks immediately instead of waiting an interval", async () => {
    const store = resetStore()
    const tick = vi.fn(async () => "pending" as const)
    const stop = startDetectionLoop(config, { buildDeps: async () => detectionDeps(store), tick })
    await store.upsert(ACCOUNT, {}, record({ userOpHash: HASH, startTime: Date.now() - 60_000 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(tick).toHaveBeenCalledTimes(1)
    stop()
  })

  it("a tick that lands after the tab hides must not re-arm behind the handler", async () => {
    const store = resetStore()
    let release: () => void = () => {}
    const tick = vi.fn(
      () => new Promise<"pending">((resolve) => (release = () => resolve("pending"))),
    )
    const stop = startDetectionLoop(config, { buildDeps: async () => detectionDeps(store), tick })
    await store.upsert(ACCOUNT, {}, record({ userOpHash: HASH, startTime: Date.now() - 60_000 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(tick).toHaveBeenCalledTimes(1)

    // The tab goes away mid-tick: the handler disarms, and the tick's own trailing schedule()
    // is the one that would otherwise put the timer straight back.
    setHidden(true)
    release()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(tick).toHaveBeenCalledTimes(1)

    // Returning is what restores the loop — a tick now, and the cadence behind it.
    setHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(tick).toHaveBeenCalledTimes(2)
    release()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(tick).toHaveBeenCalledTimes(3)
    stop()
  })

  it("stop() disarms the loop for good", async () => {
    const store = resetStore()
    const tick = vi.fn(async () => "pending" as const)
    const stop = startDetectionLoop(config, { buildDeps: async () => detectionDeps(store), tick })
    await store.upsert(ACCOUNT, {}, record({ userOpHash: HASH }))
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
    await store.upsert(ACCOUNT, {}, record({ userOpHash: HASH }))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(tick.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(buildDeps).toHaveBeenCalledTimes(2)
    stop()
  })
})

describe("forced resume tick — sign-deps wiring (the pending step's retry path)", () => {
  const OLD_HASH = `0x${"ab".repeat(32)}` as Hex
  const NEW_HASH = `0x${"1a".repeat(32)}` as Hex
  const MASTER_SECRET = `0x${"11".repeat(32)}`
  const PIN = { account: ACCOUNT, nameHash: NAME_HASH }

  function makeSignDeps() {
    return {
      masterSecret: MASTER_SECRET,
      accountService: {
        signDomain: vi.fn(async () => ({
          signature: `0x${"cd".repeat(65)}` as Hex,
          nonce: "1",
          deadline: "9999999999",
        })),
        sponsor: vi.fn(async () => ({
          accountGasLimits: `0x${"00".repeat(32)}` as Hex,
          preVerificationGas: "21000",
          gasFees: `0x${"00".repeat(32)}` as Hex,
          paymasterAndData: "0x" as Hex,
          validUntil: "0",
          validAfter: "0",
        })),
        bundle: vi.fn(async () => ({ userOpHash: NEW_HASH })),
        receipt: vi.fn(async () => ({ receipt: null })),
      },
      attest: { ensureRegisteredKey: vi.fn(async () => "attest-key") },
    }
  }

  function signingDeps(store: PendingRegistrationStore, sign: ReturnType<typeof makeSignDeps>) {
    const getSignDeps = vi.fn(async () => sign as unknown as OxideSignDeps)
    return {
      deps: {
        ...detectionDeps(store, { getUserOpHash: vi.fn(async () => NEW_HASH) }),
        getSignDeps,
      } as OxideResumeDeps,
      getSignDeps,
    }
  }

  it("a live in-window attempt polls only — bookmarks intact, sign half untouched", async () => {
    const store = resetStore()
    await store.upsert(
      ACCOUNT,
      {},
      record({ attempt: { userOpHash: OLD_HASH, attemptedAt: Date.now() } }),
    )
    const { deps, getSignDeps } = signingDeps(store, makeSignDeps())

    expect(await runDetectionTick(deps, { force: true, expectedRecord: PIN })).toBe("pending")
    expect(getSignDeps).not.toHaveBeenCalled()
    const rec = store.get(ACCOUNT)!
    expect(rec.attempt?.userOpHash).toBe(OLD_HASH)
    expect(rec.retries).toBe(0)
  })

  it("an expired submit window re-signs and promotes on acceptance, never blanking the old hash", async () => {
    const store = resetStore()
    await store.upsert(
      ACCOUNT,
      {},
      record({
        userOpHash: OLD_HASH,
        submittedAt: Date.now() - 200_000,
        startTime: Date.now() - 200_000,
      }),
    )
    const sign = makeSignDeps()
    const { deps } = signingDeps(store, sign)
    const upsertSpy = vi.spyOn(store, "upsert")

    expect(await runDetectionTick(deps, { force: true, expectedRecord: PIN })).toBe("pending")
    expect(sign.accountService.signDomain).toHaveBeenCalledTimes(1)
    const rec = store.get(ACCOUNT)!
    expect(rec.userOpHash).toBe(NEW_HASH)
    expect(rec.retries).toBe(1)
    expect(rec.attempt).toBeUndefined()
    expect(rec.submittedAt).toBeDefined()
    // The promoted hash is only ever replaced by a promotion — no patch blanks it.
    for (const [, patch] of upsertSpy.mock.calls) {
      expect("userOpHash" in patch && patch.userOpHash === undefined).toBe(false)
    }
  })

  it("an escalated record reaches the re-sign branch only on a forced tick", async () => {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record({ retries: 3, startTime: Date.now() - 60_000 }))
    const sign = makeSignDeps()
    const { deps } = signingDeps(store, sign)

    expect(await runDetectionTick(deps)).toBe("pending")
    expect(sign.accountService.signDomain).not.toHaveBeenCalled()

    expect(await runDetectionTick(deps, { force: true, expectedRecord: PIN })).toBe("pending")
    expect(sign.accountService.signDomain).toHaveBeenCalledTimes(1)
    expect(store.get(ACCOUNT)?.userOpHash).toBe(NEW_HASH)
  })

  it("the receipt-confirming window stays detection-only even when forced", async () => {
    const store = resetStore()
    await store.upsert(
      ACCOUNT,
      {},
      record({
        userOpHash: OLD_HASH,
        submittedAt: Date.now() - 10_000,
        receiptConfirmedAt: Date.now() - 1_000,
      }),
    )
    const { deps, getSignDeps } = signingDeps(store, makeSignDeps())

    expect(await runDetectionTick(deps, { force: true, expectedRecord: PIN })).toBe("pending")
    expect(getSignDeps).not.toHaveBeenCalled()
    expect(store.get(ACCOUNT)?.nextAttemptAt).toBeDefined()
  })

  it("a credential that expires between deps build and the tick blocks the cycle — zero budget", async () => {
    const store = resetStore()
    await store.upsert(
      ACCOUNT,
      {},
      record({
        userOpHash: OLD_HASH,
        submittedAt: Date.now() - 200_000,
        startTime: Date.now() - 200_000,
      }),
    )
    const credential = { valid: true, subject: "subj" }
    const keys = {
      secretKey: { toString: () => `0x${"11".repeat(32)}` },
    } as unknown as OnboardingKeys
    const config = {
      accountServiceUrl: "http://127.0.0.1:1",
      accountServiceTestMode: false,
    } as WebWalletConfig
    const deps: OxideResumeDeps = {
      ...detectionDeps(store),
      getSignDeps: async () =>
        buildRetrySignDeps(keys, config, credential as unknown as XSessionCredential),
    }
    credential.valid = false

    expect(await runDetectionTick(deps, { force: true, expectedRecord: PIN })).toBe("pending")
    // Blocked at the sign-deps gate: no cycle armed, no budget spent, the old hash untouched.
    expect(store.get(ACCOUNT)?.retries).toBe(0)
    expect(store.get(ACCOUNT)?.userOpHash).toBe(OLD_HASH)
  })

  it("a stale expectedRecord pin makes the queued tick a no-op for the new record", async () => {
    const store = resetStore()
    await store.upsert(ACCOUNT, {}, record())
    const readUserAddress = vi.fn(async () => zeroAddress)
    const deps = detectionDeps(store, { readUserAddress })

    expect(
      await runDetectionTick(deps, {
        force: true,
        expectedRecord: { account: OTHER, nameHash: NAME_HASH },
      }),
    ).toBe("pending")
    expect(readUserAddress).not.toHaveBeenCalled()
    expect(store.get(ACCOUNT)?.nextAttemptAt).toBeUndefined()
  })
})
