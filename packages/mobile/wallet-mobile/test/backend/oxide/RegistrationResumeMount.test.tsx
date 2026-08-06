// @vitest-environment jsdom
/**
 * The background resume driver. Covers the mount tick, the grace window that leaves a
 * just-created record to its own foreground session, the AppState → active trigger, the
 * single-flight guard, and the unmount teardown.
 */

import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"

vi.mock("@obsidion/front-core", async () => await import("../../shims/frontCoreRegistration"))

const mocks = vi.hoisted(() => {
  const appStateListeners = new Set<(status: string) => void>()
  return {
    resume: vi.fn(async () => "pending" as const),
    appStateListeners,
    addEventListener: vi.fn((_event: string, listener: (status: string) => void) => {
      appStateListeners.add(listener)
      return { remove: () => appStateListeners.delete(listener) }
    }),
  }
})

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: mocks.addEventListener },
}))

// The real module pulls the SDK barrel, which jsdom cannot transform; only the chain id matters.
vi.mock("../../../src/wallet/config", () => ({ TARGET_CHAIN: { id: 11155111 } }))

// A fresh closure per call, exactly as the real hook behaves — the account context hands out a
// new `getSecretKey` on every render, so `resume`'s identity is never stable.
vi.mock("../../../src/hooks/useOxideAccountRegistration", () => ({
  useOxideRegistrationResume: () => () => mocks.resume(),
}))

const { RegistrationResumeMount } = await import(
  "../../../src/backend/oxide/RegistrationResumeMount"
)
const {
  freshPendingRegistrationStore,
  registrationFallback,
  resetPendingRegistrationStore,
  REG_ACCOUNT,
} = await import("../../helpers/pendingRegistration")

/** Lets the mount's async tick settle before assertions. */
const settle = () => act(async () => void (await Promise.resolve()))

/** Advance the poll clock without leaving the act() boundary. */
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

const notify = (status: string) =>
  act(async () => {
    mocks.appStateListeners.forEach((listener) => listener(status))
    await Promise.resolve()
  })

const HASH = `0x${"ab".repeat(32)}` as `0x${string}`
const realRandom = Math.random

beforeEach(() => {
  vi.clearAllMocks()
  // clearAllMocks leaves implementations in place, and one case below installs a resume that never
  // resolves — restate the default so a later case is not left awaiting it.
  mocks.resume.mockImplementation(async () => "pending" as const)
  vi.useFakeTimers({ shouldAdvanceTime: true })
  // Pin the jitter so a band boundary is an exact number rather than a range.
  Math.random = () => 0
  resetPendingRegistrationStore()
})

afterEach(() => {
  vi.useRealTimers()
  Math.random = realRandom
  resetPendingRegistrationStore()
  mocks.appStateListeners.clear()
})

describe("RegistrationResumeMount", () => {
  it("ticks on mount so a record left over from a previous launch resumes", async () => {
    const store = freshPendingRegistrationStore()
    await store.upsert(
      REG_ACCOUNT,
      {},
      registrationFallback({ startTime: Date.now() - 60_000 }),
    )

    render(<RegistrationResumeMount />)
    await settle()
    expect(mocks.resume).toHaveBeenCalledTimes(1)
  })

  it("leaves a just-created record to its own foreground session", async () => {
    const store = freshPendingRegistrationStore()
    // Custody so the record sits in the FAST band — the grace window is what this test isolates.
    await store.upsert(
      REG_ACCOUNT,
      {},
      registrationFallback({ startTime: Date.now(), userOpHash: `0x${"ab".repeat(32)}` }),
    )

    render(<RegistrationResumeMount />)
    await settle()
    expect(mocks.resume).not.toHaveBeenCalled()

    // Once the grace window passes, the scheduled tick runs.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000)
    })
    expect(mocks.resume).toHaveBeenCalled()
  })

  it("stops scheduling once no record is open", async () => {
    freshPendingRegistrationStore()

    render(<RegistrationResumeMount />)
    await settle()
    expect(mocks.resume).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000)
    })
    expect(mocks.resume).toHaveBeenCalledTimes(1)
  })

  it("arms the loop once, not on every re-render", async () => {
    const store = freshPendingRegistrationStore()
    await store.upsert(REG_ACCOUNT, {}, registrationFallback({ startTime: Date.now() - 60_000 }))

    const { rerender } = render(<RegistrationResumeMount />)
    await settle()
    expect(mocks.resume).toHaveBeenCalledTimes(1)

    for (let i = 0; i < 5; i++) rerender(<RegistrationResumeMount />)
    await settle()
    expect(mocks.resume).toHaveBeenCalledTimes(1)
    expect(mocks.appStateListeners.size).toBe(1)
  })

  it("re-ticks when the app returns to the foreground", async () => {
    const store = freshPendingRegistrationStore()
    await store.upsert(REG_ACCOUNT, {}, registrationFallback({ startTime: Date.now() - 60_000 }))

    render(<RegistrationResumeMount />)
    await settle()
    mocks.resume.mockClear()

    await act(async () => {
      mocks.appStateListeners.forEach((listener) => listener("active"))
      await Promise.resolve()
    })
    expect(mocks.resume).toHaveBeenCalledTimes(1)
  })

  it("keeps ticks single-flight", async () => {
    const store = freshPendingRegistrationStore()
    await store.upsert(REG_ACCOUNT, {}, registrationFallback({ startTime: Date.now() - 60_000 }))
    let release: () => void = () => {}
    mocks.resume.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve("pending" as const))),
    )

    render(<RegistrationResumeMount />)
    await settle()

    await act(async () => {
      mocks.appStateListeners.forEach((listener) => listener("active"))
      await Promise.resolve()
    })
    expect(mocks.resume).toHaveBeenCalledTimes(1)

    await act(async () => {
      release()
      await Promise.resolve()
    })
  })

  describe("state-keyed cadence", () => {
    /** Mounts the driver over a single seeded record and settles the mount tick. */
    async function mountOver(over: Parameters<typeof registrationFallback>[0]) {
      const store = freshPendingRegistrationStore()
      await store.upsert(REG_ACCOUNT, {}, registrationFallback(over))
      render(<RegistrationResumeMount />)
      await settle()
      expect(mocks.resume).toHaveBeenCalledTimes(1)
      return store
    }

    it("keeps a custody record on the fast band however old it is", async () => {
      await mountOver({ userOpHash: HASH, startTime: Date.now() - 10 * 60_000 })
      await advance(60_000)
      expect(mocks.resume.mock.calls.length).toBeGreaterThanOrEqual(10)
    })

    it("polls a record with no custody on the slow band — only a user action moves it", async () => {
      await mountOver({ startTime: Date.now() - 60_000 })
      await advance(44_000)
      expect(mocks.resume).toHaveBeenCalledTimes(1)
      await advance(2_000)
      expect(mocks.resume).toHaveBeenCalledTimes(2)
    })

    it("slow-bands a custody-proven record from another chain — its tick stamps no backoff", async () => {
      await mountOver({ userOpHash: HASH, l1ChainId: 1, startTime: Date.now() - 60_000 })
      await advance(44_000)
      expect(mocks.resume).toHaveBeenCalledTimes(1)
    })

    it("slow-bands an escalated record", async () => {
      await mountOver({ userOpHash: HASH, retries: 3, startTime: Date.now() - 60_000 })
      await advance(44_000)
      expect(mocks.resume).toHaveBeenCalledTimes(1)
    })

    it("floors the fast band with the record's own backoff — a server Retry-After wins", async () => {
      await mountOver({
        userOpHash: HASH,
        startTime: Date.now() - 60_000,
        nextAttemptAt: Date.now() + 30_000,
      })
      await advance(29_000)
      expect(mocks.resume).toHaveBeenCalledTimes(1)
      await advance(2_000)
      expect(mocks.resume).toHaveBeenCalledTimes(2)
    })

    it("a tick that lands after the app backgrounds must not re-arm behind the handler", async () => {
      const store = freshPendingRegistrationStore()
      await store.upsert(
        REG_ACCOUNT,
        {},
        registrationFallback({ userOpHash: HASH, startTime: Date.now() - 60_000 }),
      )
      let release: () => void = () => {}
      mocks.resume.mockImplementation(
        () => new Promise((resolve) => (release = () => resolve("pending" as const))),
      )

      render(<RegistrationResumeMount />)
      await settle()
      expect(mocks.resume).toHaveBeenCalledTimes(1)

      // The app leaves mid-tick: the handler disarms, and the tick's own trailing schedule() is
      // the one that would otherwise put the timer straight back.
      await notify("background")
      await act(async () => {
        release()
        await Promise.resolve()
      })
      await advance(300_000)
      expect(mocks.resume).toHaveBeenCalledTimes(1)

      // Returning is what restores the loop — a tick now, and the cadence behind it.
      mocks.resume.mockImplementation(async () => "pending" as const)
      await notify("active")
      expect(mocks.resume).toHaveBeenCalledTimes(2)
      await advance(5_000)
      expect(mocks.resume).toHaveBeenCalledTimes(3)
    })
  })

  it("drops its AppState subscription on unmount", async () => {
    const store = freshPendingRegistrationStore()
    await store.upsert(REG_ACCOUNT, {}, registrationFallback({ startTime: Date.now() - 60_000 }))

    const { unmount } = render(<RegistrationResumeMount />)
    await settle()
    expect(mocks.appStateListeners.size).toBe(1)

    unmount()
    expect(mocks.appStateListeners.size).toBe(0)

    mocks.resume.mockClear()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000)
    })
    expect(mocks.resume).not.toHaveBeenCalled()
  })
})
