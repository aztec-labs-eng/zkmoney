import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  SessionRefusedError,
  admit,
  hasAdmitted,
  isRefused,
  refuse,
  resetSessionAdmission,
  subscribeAdmitted,
  whenNothingAdmitted,
  withAdmission,
} from "../../../src/core/services/operations/sessionAdmission"

describe("sessionAdmission", () => {
  beforeEach(() => resetSessionAdmission())

  it("counts admissions across scopes until each is released, once", () => {
    const releaseA = admit()
    const releaseB = admit()
    expect(hasAdmitted()).toBe(true)
    releaseA()
    releaseA()
    expect(hasAdmitted()).toBe(true)
    releaseB()
    expect(hasAdmitted()).toBe(false)
  })

  it("refuse makes admit throw and leaves existing admissions counted", () => {
    const release = admit()
    refuse()
    expect(isRefused()).toBe(true)
    expect(() => admit()).toThrow(SessionRefusedError)
    expect(hasAdmitted()).toBe(true)
    release()
    expect(hasAdmitted()).toBe(false)
  })

  it("subscribeAdmitted fires on the transition to none", () => {
    const listener = vi.fn()
    subscribeAdmitted(listener)
    const releaseA = admit()
    const releaseB = admit()
    releaseA()
    expect(listener).not.toHaveBeenCalled()
    releaseB()
    expect(listener).toHaveBeenCalledWith(false)
  })

  it("whenNothingAdmitted resolves at once when idle, and after the last release otherwise", async () => {
    await expect(whenNothingAdmitted()).resolves.toBeUndefined()
    const release = admit()
    let settled = false
    const waiting = whenNothingAdmitted().then(() => {
      settled = true
    })
    await Promise.resolve()
    expect(settled).toBe(false)
    release()
    await waiting
    expect(settled).toBe(true)
  })

  it("withAdmission admits before running, releases when the run settles, and answers a refusal without running", async () => {
    let live: boolean | undefined
    await expect(
      withAdmission(async () => {
        live = hasAdmitted()
        return 1
      }),
    ).resolves.toBe(1)
    expect(live).toBe(true)
    expect(hasAdmitted()).toBe(false)
    await expect(
      withAdmission(async () => {
        throw new Error("boom")
      }),
    ).rejects.toThrow("boom")
    expect(hasAdmitted()).toBe(false)
    await expect(
      withAdmission(() => {
        throw new Error("sync")
      }),
    ).rejects.toThrow("sync")
    expect(hasAdmitted()).toBe(false)

    refuse()
    const run = vi.fn(async () => 1)
    await expect(withAdmission(run)).rejects.toBeInstanceOf(SessionRefusedError)
    await expect(withAdmission(run, () => 2)).resolves.toBe(2)
    expect(run).not.toHaveBeenCalled()
    expect(hasAdmitted()).toBe(false)
  })
})
