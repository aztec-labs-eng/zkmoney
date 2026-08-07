/**
 * EnrollmentProvider retry-loop tests.
 *
 * Uses a FakeSponsorZkService so we can precisely control when callbacks
 * fire, then exercises the provider's timer-driven retry machinery with
 * vitest fake timers.
 */
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"

// ------------------------------------------------------------------------
// Fake service that the mocked module will return
// ------------------------------------------------------------------------

type FakeCallbacks = {
  onProgress?: (p: { stage: string; detail?: string }) => void
  onError?: (err: Error) => void
  onComplete?: () => void
}

class FakeSponsorZkService {
  public enrollCalls = 0
  public resetCalls = 0
  public recoverCalls = 0
  public currentState: "idle" | "enrolling" | "enrolled" | "error" = "idle"
  public lastCallbacks: FakeCallbacks | null = null

  get state() {
    return this.currentState
  }

  async checkAndRecoverEnrollment(): Promise<boolean> {
    this.recoverCalls++
    return false
  }

  enrollInBackground(
    _m: unknown,
    _vk: string,
    _taggingPublicKey: unknown,
    cbs?: FakeCallbacks,
  ) {
    this.enrollCalls++
    this.currentState = "enrolling"
    this.lastCallbacks = cbs ?? null
  }

  async reset(): Promise<void> {
    this.resetCalls++
    this.currentState = "idle"
  }

  fireComplete() {
    this.currentState = "enrolled"
    this.lastCallbacks?.onComplete?.()
  }

  fireError(msg = "boom") {
    this.currentState = "error"
    this.lastCallbacks?.onError?.(new Error(msg))
  }
}

let latestService: FakeSponsorZkService | null = null

// ------------------------------------------------------------------------
// Module mocks — must be declared before importing the provider
// ------------------------------------------------------------------------

const accountState: { accountExists: boolean | undefined } = { accountExists: undefined }
const mockAddress = { equals: () => true }
const mockTaggingPublicKey = { x: {}, y: {} }
const mockObsidionAccount = {
  getAddress: () => mockAddress,
  // v5: the raw tagging point is re-derived from the account secret, not read
  // from PXE-registered PublicKeys (which now only carries its hash).
  getTaggingPublicKey: async () => mockTaggingPublicKey,
}
const mockObsidionWallet = { pxe: {} }

vi.mock("@obsidion/front-core", () => ({
  useAccountContext: () => ({
    accountExists: accountState.accountExists,
    obsidionAccount: accountState.accountExists ? mockObsidionAccount : null,
  }),
  useAztecContext: () => ({ obsidionWallet: mockObsidionWallet }),
}))

vi.mock("../../src/config", () => ({ IS_SIMULATOR: false, USE_SPONSOR_FPC: false }))

vi.mock("../../src/platform/appAttest/appAttestCircuit", () => ({
  getAppAttestCircuitManifest: () => ({ bytecode: "b", abi: {} }),
  getAppAttestVkBase64: () => "vk",
}))

vi.mock("../../src/platform", () => ({
  SponsorZkService: class {
    constructor() {
      latestService = new FakeSponsorZkService()
      return latestService as unknown as this
    }
  },
}))

import { EnrollmentProvider, useEnrollment } from "../../src/contexts/EnrollmentContext"

// ------------------------------------------------------------------------
// Test harness
// ------------------------------------------------------------------------

function ContextProbe({ onRender }: { onRender: (ctx: ReturnType<typeof useEnrollment>) => void }) {
  const ctx = useEnrollment()
  onRender(ctx)
  return null
}

async function renderProvider(onCtx: (ctx: ReturnType<typeof useEnrollment>) => void = () => {}) {
  const utils = await act(async () => {
    return render(
      <EnrollmentProvider>
        <ContextProbe onRender={onCtx} />
      </EnrollmentProvider>,
    )
  })
  return utils
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

// ------------------------------------------------------------------------
// Tests
// ------------------------------------------------------------------------

describe("EnrollmentProvider auto-enroll loop", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    latestService = null
    accountState.accountExists = undefined
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it("does nothing when accountExists is undefined", async () => {
    await renderProvider()
    await flush()
    expect(latestService).not.toBeNull()
    expect(latestService!.enrollCalls).toBe(0)
  })

  it("does nothing when accountExists is false", async () => {
    accountState.accountExists = false
    await renderProvider()
    await flush()
    expect(latestService!.enrollCalls).toBe(0)
  })

  it("calls enroll once when accountExists becomes true", async () => {
    accountState.accountExists = true
    await renderProvider()
    await flush()
    expect(latestService!.enrollCalls).toBe(1)
  })

  it("does not call enroll again on unrelated re-renders while enrolling", async () => {
    accountState.accountExists = true
    const { rerender } = await renderProvider()
    await flush()
    expect(latestService!.enrollCalls).toBe(1)

    await act(async () => {
      rerender(
        <EnrollmentProvider>
          <ContextProbe onRender={() => {}} />
        </EnrollmentProvider>,
      )
    })
    await flush()
    expect(latestService!.enrollCalls).toBe(1)
  })

  it("stops auto-enroll once state reaches enrolled", async () => {
    accountState.accountExists = true
    await renderProvider()
    await flush()

    await act(async () => {
      latestService!.fireComplete()
    })
    await flush()

    expect(latestService!.enrollCalls).toBe(1)
    // Advancing any amount of time should not schedule another enroll.
    await act(async () => {
      vi.advanceTimersByTime(60 * 60 * 1000)
    })
    expect(latestService!.enrollCalls).toBe(1)
  })

  it("schedules retries following the backoff schedule 5s → 15s → 60s → 5m → 15m", async () => {
    accountState.accountExists = true
    await renderProvider()
    await flush()

    const expectedDelays = [5_000, 15_000, 60_000, 300_000, 900_000]

    for (let attempt = 0; attempt < expectedDelays.length; attempt++) {
      await act(async () => {
        latestService!.fireError(`fail-${attempt}`)
      })
      await flush()

      const priorEnrollCalls = latestService!.enrollCalls
      // Advance JUST BEFORE the expected delay; should not fire yet.
      await act(async () => {
        vi.advanceTimersByTime(expectedDelays[attempt] - 1)
      })
      await flush()
      expect(latestService!.enrollCalls).toBe(priorEnrollCalls)

      // Cross the threshold; reset() runs, state → idle, enroll re-fires.
      await act(async () => {
        vi.advanceTimersByTime(1)
      })
      await flush()
      expect(latestService!.enrollCalls).toBe(priorEnrollCalls + 1)
    }
  })

  it("caps backoff at 15 minutes for attempts beyond the schedule", async () => {
    accountState.accountExists = true
    await renderProvider()
    await flush()

    // Burn through all 5 scheduled delays to exceed the schedule.
    const delays = [5_000, 15_000, 60_000, 300_000, 900_000]
    for (const d of delays) {
      await act(async () => {
        latestService!.fireError()
      })
      await flush()
      await act(async () => {
        vi.advanceTimersByTime(d)
      })
      await flush()
    }

    // Now a 6th+ failure should schedule at the 15-min cap, not beyond.
    await act(async () => {
      latestService!.fireError()
    })
    await flush()

    const before = latestService!.enrollCalls
    await act(async () => {
      vi.advanceTimersByTime(900_000 - 1)
    })
    await flush()
    expect(latestService!.enrollCalls).toBe(before)

    await act(async () => {
      vi.advanceTimersByTime(1)
    })
    await flush()
    expect(latestService!.enrollCalls).toBe(before + 1)
  })

  it("resets attemptRef to 0 after a successful enrollment", async () => {
    accountState.accountExists = true
    await renderProvider()
    await flush()

    // Fail twice so attemptRef would be at 2 (next error should use 60_000).
    for (const d of [5_000, 15_000]) {
      await act(async () => {
        latestService!.fireError()
      })
      await flush()
      await act(async () => {
        vi.advanceTimersByTime(d)
      })
      await flush()
    }

    // Now succeed. This should reset attemptRef.
    await act(async () => {
      latestService!.fireComplete()
    })
    await flush()

    // No retry should be scheduled while enrolled.
    expect(latestService!.enrollCalls).toBeGreaterThan(0)
    const callsAfterSuccess = latestService!.enrollCalls

    // Simulate a later error (e.g. forced re-enroll after some invalidation):
    // Force state back via a reset + error flow. We do this by driving the
    // fake service back to idle and then enrolling manually, then erroring.
    await act(async () => {
      await latestService!.reset()
    })
    // The provider doesn't observe .reset() directly, but state will move
    // on the next enroll attempt. Trigger a state change through fireError
    // AFTER the provider re-enrolls (which it will, since state is now idle
    // via a re-render? No — we changed the service field, not React state.)
    //
    // Simpler: directly verify that attemptRef reset happened by causing one
    // more retry cycle and observing the delay is 5_000, not 60_000.
    await act(async () => {
      latestService!.fireError()
    })
    await flush()

    // If attemptRef was reset, the next retry must fire at 5s.
    const before = latestService!.enrollCalls
    await act(async () => {
      vi.advanceTimersByTime(5_000)
    })
    await flush()
    expect(latestService!.enrollCalls).toBe(before + 1)
    // And we can confirm we did advance past the first success.
    expect(callsAfterSuccess).toBeLessThan(latestService!.enrollCalls)
  })

  it("clears any pending retry timer on unmount", async () => {
    accountState.accountExists = true
    const { unmount } = await renderProvider()
    await flush()

    await act(async () => {
      latestService!.fireError()
    })
    await flush()

    unmount()
    const callsBefore = latestService!.enrollCalls
    await act(async () => {
      vi.advanceTimersByTime(10_000)
    })
    expect(latestService!.enrollCalls).toBe(callsBefore)
  })
})
