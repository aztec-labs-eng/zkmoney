import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ORIGIN_VERIFY_HEADER } from "../lib/originTrust"

const { readSecretKeys } = vi.hoisted(() => ({ readSecretKeys: vi.fn() }))
vi.mock("../src/api/aws/secrets", () => ({ readSecretKeys }))

const event = (stamp: string) => ({ headers: { [ORIGIN_VERIFY_HEADER]: stamp } })
let handler: typeof import("../src/api/authorizer").handler

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.setSystemTime(0)
  vi.stubEnv("CAMPAIGN_SECRETS_ARN", "test-api-secret")
  readSecretKeys.mockReset().mockResolvedValue({ CAMPAIGN_ORIGIN_SECRET: "current" })
  handler = (await import("../src/api/authorizer")).handler
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe("origin authorizer", () => {
  it("accepts current and previous stamps but denies forged ones", async () => {
    readSecretKeys.mockResolvedValue({
      CAMPAIGN_ORIGIN_SECRET: " current ",
      CAMPAIGN_ORIGIN_SECRET_PREVIOUS: " previous ",
    })
    for (const value of ["current", "previous"]) {
      expect(await handler(event(value))).toEqual({ isAuthorized: true })
    }
    for (const value of ["forged!", "CURRENT", " current ", "ééééééé"]) {
      expect(await handler(event(value))).toEqual({ isAuthorized: false })
    }
    expect(readSecretKeys).toHaveBeenCalledTimes(1)
  })

  it("bounds reads during distinct wrong-stamp requests and picks up rotation after 60s", async () => {
    await handler(event("current"))
    readSecretKeys.mockResolvedValue({
      CAMPAIGN_ORIGIN_SECRET: "new",
      CAMPAIGN_ORIGIN_SECRET_PREVIOUS: "current",
    })
    for (let i = 0; i < 100; i++) await handler(event(`wrong-${i}`))
    expect(readSecretKeys).toHaveBeenCalledTimes(1)
    vi.setSystemTime(60_000)
    expect(await handler(event("new"))).toEqual({ isAuthorized: true })
    expect(await handler(event("current"))).toEqual({ isAuthorized: true })
    expect(readSecretKeys).toHaveBeenCalledTimes(2)
  })

  it("retires a previously matching value even if no mismatches ever arrive", async () => {
    readSecretKeys.mockResolvedValue({
      CAMPAIGN_ORIGIN_SECRET: "new",
      CAMPAIGN_ORIGIN_SECRET_PREVIOUS: "current",
    })
    expect(await handler(event("current"))).toEqual({ isAuthorized: true })
    readSecretKeys.mockResolvedValue({ CAMPAIGN_ORIGIN_SECRET: "new" })
    vi.setSystemTime(60_000)
    expect(await handler(event("current"))).toEqual({ isAuthorized: false })
    expect(await handler(event("new"))).toEqual({ isAuthorized: true })
  })

  it("shares an in-flight read between concurrent invocations", async () => {
    const replies = await Promise.all(Array.from({ length: 10 }, () => handler(event("current"))))
    expect(replies.every((reply) => reply.isAuthorized)).toBe(true)
    expect(readSecretKeys).toHaveBeenCalledTimes(1)
  })

  it("fails closed after cache expiry during a secret outage and recovers on retry", async () => {
    await handler(event("current"))
    vi.setSystemTime(60_000)
    readSecretKeys.mockRejectedValueOnce(new Error("private document details"))
    await expect(handler(event("current"))).rejects.toThrow(
      "Origin authorizer could not load valid credentials",
    )
    expect(await handler(event("current"))).toEqual({ isAuthorized: true })
  })

  it("treats a missing current secret as a config error, even if a previous key exists", async () => {
    readSecretKeys.mockResolvedValue({ CAMPAIGN_ORIGIN_SECRET_PREVIOUS: "current" })
    await expect(handler(event("current"))).rejects.toThrow("could not load valid credentials")
  })

})
