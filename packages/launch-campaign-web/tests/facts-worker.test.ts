import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { send, clients, destroy, secrets, createDb, closeDb, forward } = vi.hoisted(() => ({
  send: vi.fn(),
  clients: vi.fn(),
  destroy: vi.fn(),
  secrets: vi.fn(),
  createDb: vi.fn(),
  closeDb: vi.fn(),
  forward: vi.fn(),
}))
vi.mock("@aws-sdk/client-ssm", () => ({
  SSMClient: class {
    constructor(config: unknown) {
      clients(config)
    }
    send = send
    destroy = destroy
  },
  GetParametersCommand: class {
    constructor(public input: unknown) {}
  },
}))
vi.mock("../src/api/aws/secrets", () => ({ loadSecretsIntoEnv: secrets }))
vi.mock("../src/api/db", () => ({ createDb, closeDb }))
vi.mock("../src/api/factsForward", async (original) => ({
  ...(await original<typeof import("../src/api/factsForward")>()),
  forwardFacts: forward,
}))
import { readFactsConfig } from "../src/api/aws/facts-config"
import { handler } from "../src/api/aws/facts-worker"

function parameters(tier = "staging", key = "ssm-key", host?: string, fallback?: string) {
  const prefix = `/obsidion/${tier}/zkmoney-api/`
  const selected = tier === "prod" ? "POSTHOG_PRODUCTION" : "POSTHOG_STAGING"
  return {
    Parameters: Object.entries({
      [`${selected}_API_KEY`]: key,
      [`${selected}_PROJECT_ID`]: "123",
      [`${selected}_HOST`]: host,
      POSTHOG_HOST: fallback,
    }).map(([name, Value]) => ({ Name: prefix + name, Value })),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("CAMPAIGN_ENV", "staging")
  vi.stubEnv("FACTS_SSM_REGION", "eu-west-2")
  vi.stubEnv("CAMPAIGN_SECRETS_ARN", "campaign-secret")
  vi.stubEnv("DATABASE_CONNECTION_MODE", "direct")
  vi.stubEnv("DATABASE_URL", "postgres://test.invalid/campaign")
  send.mockResolvedValue(parameters())
  createDb.mockResolvedValue({ kind: "postgres" })
  closeDb.mockResolvedValue(undefined)
  forward.mockResolvedValue({ dry: false, sent: { signup: 0 } })
  vi.spyOn(process.stdout, "write").mockImplementation(() => true)
  vi.spyOn(process.stderr, "write").mockImplementation(() => true)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("facts SSM configuration", () => {
  it.each(["staging", "prod"])("reads only %s settings in the explicit region", async (tier) => {
    send.mockResolvedValue(parameters(tier))
    const config = await readFactsConfig({ CAMPAIGN_ENV: tier, FACTS_SSM_REGION: "eu-west-2" })
    expect(config.environment).toBe(tier === "prod" ? "production" : "staging")
    expect(clients).toHaveBeenCalledWith({ region: "eu-west-2" })
    const selected = tier === "prod" ? "POSTHOG_PRODUCTION" : "POSTHOG_STAGING"
    expect(send.mock.calls[0][0].input).toEqual({
      Names: [
        `${selected}_API_KEY`,
        `${selected}_HOST`,
        `${selected}_PROJECT_ID`,
        "POSTHOG_HOST",
      ].map((name) => `/obsidion/${tier}/zkmoney-api/${name}`),
      WithDecryption: true,
    })
    expect(destroy).toHaveBeenCalledOnce()
  })
  it.each([
    ["https://eu.i.posthog.com/", "https://fallback.invalid", "https://eu.i.posthog.com"],
    ["", "https://eu.i.posthog.com", "https://eu.i.posthog.com"],
    [undefined, undefined, "https://us.i.posthog.com"],
  ])("selects host override %s and fallback %s", async (host, fallback, expected) => {
    send.mockResolvedValue(parameters("staging", "key", host, fallback))
    expect((await readFactsConfig()).host).toBe(expected)
  })
  it("rejects missing region, tier, token and project", async () => {
    await expect(readFactsConfig({ CAMPAIGN_ENV: "staging" })).rejects.toThrow("FACTS_SSM_REGION")
    await expect(readFactsConfig({ FACTS_SSM_REGION: "eu-west-2" })).rejects.toThrow("CAMPAIGN_ENV")
    for (const missing of ["API_KEY", "PROJECT_ID"]) {
      const response = parameters()
      response.Parameters = response.Parameters.filter((p) => !p.Name.endsWith(missing))
      send.mockResolvedValue(response)
      await expect(readFactsConfig()).rejects.toThrow("required in SSM")
    }
  })
  it("refreshes credentials for every invocation and ignores campaign-secret settings", async () => {
    send
      .mockResolvedValueOnce(parameters("staging", "first"))
      .mockResolvedValueOnce(parameters("staging", "rotated"))
    secrets.mockImplementation(async () => {
      vi.stubEnv("POSTHOG_STAGING_API_KEY", "stale")
      vi.stubEnv("POSTHOG_STAGING_HOST", "https://stale.invalid")
    })
    const fetcher = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal("fetch", fetcher)
    forward.mockImplementation(async (_db, sender) => {
      await sender([
        { event: "campaign_signup", timestamp: "2020-01-01T00:00:00.000Z", properties: {} },
      ])
      return { dry: false, sent: { signup: 1 } }
    })
    await handler({ lcwTask: "lcw.facts-forward", argv: [] })
    await handler({ lcwTask: "lcw.facts-forward", argv: [] })
    expect(fetcher.mock.calls.map(([url, init]) => [url, JSON.parse(init.body).api_key])).toEqual([
      ["https://us.i.posthog.com/batch/", "first"],
      ["https://us.i.posthog.com/batch/", "rotated"],
    ])
  })
})

describe("facts handler outcomes", () => {
  it.each([null, {}, { lcwTask: "lcw.db-migrate" }, { lcwTask: "lcw.facts-forward", argv: [123] }])(
    "rejects unrelated or malformed payload %j",
    async (payload) => {
      await expect(handler(payload)).rejects.toThrow("payload")
      expect(send).not.toHaveBeenCalled()
    },
  )
  it("emits success for an empty live run only after forwarding and closing finish", async () => {
    closeDb.mockImplementation(async () => {
      expect(process.stdout.write).not.toHaveBeenCalled()
    })
    expect(await handler({ lcwTask: "lcw.facts-forward", argv: [] })).toMatchObject({
      status: "success",
      dry: false,
      sent: { signup: 0 },
    })
    expect(JSON.parse(String(vi.mocked(process.stdout.write).mock.calls[0][0]))).toMatchObject({
      status: "success",
      durationMs: expect.any(Number),
    })
  })
  it("does not emit live success for dry runs", async () => {
    forward.mockResolvedValue({ dry: true, sent: { signup: 5 } })
    expect(await handler({ lcwTask: "lcw.facts-forward", argv: ["--dry"] })).toMatchObject({
      status: "dry-run",
      dry: true,
    })
    expect(forward.mock.calls[0][2]).toEqual({ dry: true })
  })
  it.each(["ssm", "database", "forward", "close"])(
    "reports sanitized %s failure without success",
    async (failure) => {
      const error = new Error("secret-and-personal-data")
      if (failure === "ssm") send.mockRejectedValueOnce(error)
      if (failure === "database") createDb.mockRejectedValueOnce(error)
      if (failure === "forward") forward.mockRejectedValueOnce(error)
      if (failure === "close") closeDb.mockRejectedValueOnce(error)
      await expect(handler({ lcwTask: "lcw.facts-forward", argv: [] })).rejects.toThrow(
        "Facts forwarding failed at",
      )
      expect(process.stdout.write).not.toHaveBeenCalled()
      expect(JSON.stringify(vi.mocked(process.stderr.write).mock.calls)).not.toContain(
        error.message,
      )
      expect(JSON.parse(String(vi.mocked(process.stderr.write).mock.calls[0][0])).status).toBe("failure")
    },
  )
})
