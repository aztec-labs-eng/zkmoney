// @vitest-environment node
/** The page's browser claims and phone reach: probed once, when a view first reads them. */
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { phoneReach, userAgentClaims, userAgentInfoSoon } from "../../src/platform/userAgent"
import { testQuery } from "../support/query"

const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
const asked: ((values: { platformVersion: string }) => void)[] = []
const answer = (values: { platformVersion: string }) => asked.forEach((resolve) => resolve(values))
const getHighEntropyValues = vi.fn(
  () => new Promise<{ platformVersion: string }>((resolve) => asked.push(resolve)),
)

beforeEach(() => {
  vi.useFakeTimers()
  asked.length = 0
  getHighEntropyValues.mockClear()
  vi.stubGlobal("navigator", {
    userAgent: MAC,
    userAgentData: { platform: "macOS", brands: [], getHighEntropyValues },
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("probes nothing until a view subscribes", () => {
  const claims = userAgentClaims(testQuery())
  expect(claims.get()).toBeUndefined()
  expect(getHighEntropyValues).not.toHaveBeenCalled()
  claims.subscribe(() => {})
  expect(getHighEntropyValues).toHaveBeenCalled()
})

it("takes the string's claims after a bounded wait, and Client Hints' once they answer late", async () => {
  const claims = userAgentClaims(testQuery())
  claims.subscribe(() => {})
  await vi.advanceTimersByTimeAsync(1_000)
  expect(claims.get()).toMatchObject({ osFamily: "macos" })
  expect(claims.get()?.osVersionFromHints).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
  answer({ platformVersion: "26.0.0" })
  await vi.advanceTimersByTimeAsync(0)
  expect(claims.get()).toMatchObject({ osVersionFromHints: true })
})

it("takes Client Hints for a prompt when they answer within the wait, and leaves no timer behind", async () => {
  getHighEntropyValues.mockResolvedValueOnce({ platformVersion: "26.4.1" })
  expect(await userAgentInfoSoon()).toMatchObject({
    osVersionReported: "26.4.1",
    osVersionFromHints: true,
  })
  expect(vi.getTimerCount()).toBe(0)
})

it("keeps the string's claims for a prompt when Client Hints settle late, however they settle", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  for (const late of ["resolve", "reject"] as const) {
    let settle!: () => void
    getHighEntropyValues.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          settle =
            late === "resolve"
              ? () => resolve({ platformVersion: "26.4.1" })
              : () => reject(new Error("late"))
        }),
    )
    const reading = userAgentInfoSoon()
    await vi.advanceTimersByTimeAsync(1_000)
    settle()
    await vi.advanceTimersByTimeAsync(0)
    const info = await reading
    expect(info.osVersionReported).toBe("10.15.7")
    expect(info.osVersionFromHints).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  }
})

it("keeps the string's claims for a prompt when the Client Hints read throws, and leaves no timer behind", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  vi.stubGlobal("navigator", {
    userAgent: MAC,
    get userAgentData() {
      throw new Error("no hints")
    },
  })
  const info = await userAgentInfoSoon()
  expect(info).toMatchObject({ osFamily: "macos", osVersionReported: "10.15.7" })
  expect(info.osVersionFromHints).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
})

it("probes the phone reach once per page, and reads a failed probe as unknown", async () => {
  const probePhoneReach = vi.fn(async () => {
    throw new Error("no bluetooth")
  })
  const reach = phoneReach(testQuery(), { probePhoneReach })
  vi.spyOn(console, "warn").mockImplementation(() => {})
  reach.subscribe(() => {})()
  await vi.advanceTimersByTimeAsync(0)
  reach.subscribe(() => {})
  await vi.advanceTimersByTimeAsync(0)
  expect(reach.get()).toMatchObject({ status: "ready", value: "unknown" })
  expect(probePhoneReach).toHaveBeenCalledTimes(1)
})
