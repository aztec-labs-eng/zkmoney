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
    asyncEnabled: true,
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

// Only the flag matters here; the real module pulls the SDK barrel and the Expo native runtime.
vi.mock("../../../src/config", () => ({
  get ASYNC_ONBOARDING_ENABLED() {
    return mocks.asyncEnabled
  },
}))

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

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  mocks.asyncEnabled = true
  resetPendingRegistrationStore()
})

afterEach(() => {
  vi.useRealTimers()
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
    await store.upsert(REG_ACCOUNT, {}, registrationFallback({ startTime: Date.now() }))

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

  it("stays inert on the sync path", async () => {
    mocks.asyncEnabled = false
    const store = freshPendingRegistrationStore()
    await store.upsert(REG_ACCOUNT, {}, registrationFallback({ startTime: Date.now() - 60_000 }))

    render(<RegistrationResumeMount />)
    await settle()
    expect(mocks.resume).not.toHaveBeenCalled()
    expect(mocks.appStateListeners.size).toBe(0)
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
