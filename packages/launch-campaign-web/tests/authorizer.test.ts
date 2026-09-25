import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ORIGIN_VERIFY_HEADER } from "../lib/originTrust"

const { readSecretKeys } = vi.hoisted(() => ({ readSecretKeys: vi.fn() }))
vi.mock("../src/api/aws/secrets", () => ({ readSecretKeys }))

const event = (stamp: string, forwardedHost?: string) => ({
  headers: { [ORIGIN_VERIFY_HEADER]: stamp, ...(forwardedHost ? { "x-forwarded-host": forwardedHost } : {}) },
})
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

  describe("the preview stamp is scoped to prod-backed campaign preview hosts", () => {
    beforeEach(() => {
      vi.stubEnv("CAMPAIGN_PREVIEW_HOST_SUFFIX", "preview.zk.money")
      readSecretKeys.mockResolvedValue({
        CAMPAIGN_ORIGIN_SECRET: "current",
        CAMPAIGN_PREVIEW_ORIGIN_SECRET: "preview",
      })
    })

    it("accepts it only when the edge forwarded a wallet-pr-<n> host under the suffix", async () => {
      expect(await handler(event("preview", "wallet-pr-812.preview.zk.money"))).toEqual({ isAuthorized: true })
      expect(await handler(event("preview", "WALLET-PR-812.Preview.zk.money"))).toEqual({ isAuthorized: true })
      for (const host of [
        undefined,
        "launch.zk.money",
        "preview.zk.money",
        "wallet-pr-812.staging.zk.money",
        "pr-812.preview.zk.money",
        "wallet-pr-812.preview.zk.money.attacker.example",
        "wallet-pr-812.launch.preview.zk.money",
        // The campaign preview's old host shape is no preview host any more.
        "launch-pr-812.preview.zk.money",
        "wallet-pr-x.preview.zk.money",
      ]) {
        expect(await handler(event("preview", host)), String(host)).toEqual({ isAuthorized: false })
      }
    })

    it("the canonical stamp is accepted on any host, forged ones on none", async () => {
      for (const host of [undefined, "launch.zk.money", "wallet-pr-812.preview.zk.money"]) {
        expect(await handler(event("current", host))).toEqual({ isAuthorized: true })
        expect(await handler(event("forged", host))).toEqual({ isAuthorized: false })
      }
    })

    it("is never accepted where no suffix is configured or no preview secret exists", async () => {
      vi.stubEnv("CAMPAIGN_PREVIEW_HOST_SUFFIX", "")
      expect(await handler(event("preview", "wallet-pr-812.preview.zk.money"))).toEqual({ isAuthorized: false })
      vi.stubEnv("CAMPAIGN_PREVIEW_HOST_SUFFIX", "preview.zk.money")
      readSecretKeys.mockResolvedValue({ CAMPAIGN_ORIGIN_SECRET: "current" })
      vi.setSystemTime(60_000)
      expect(await handler(event("preview", "wallet-pr-812.preview.zk.money"))).toEqual({ isAuthorized: false })
      expect(await handler(event("", "wallet-pr-812.preview.zk.money"))).toEqual({ isAuthorized: false })
    })
  })
})
