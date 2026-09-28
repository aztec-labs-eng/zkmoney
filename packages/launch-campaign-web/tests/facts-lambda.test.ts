import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  ssmSend: vi.fn(),
  ssmRegion: vi.fn(),
  readSecretKeys: vi.fn(),
  createDb: vi.fn(),
  closeDb: vi.fn(),
  forwardFacts: vi.fn(),
  readDeployedFactsKey: vi.fn(),
}))

vi.mock("@aws-sdk/client-ssm", () => ({
  GetParametersCommand: class { constructor(public input: unknown) {} },
  SSMClient: class {
    constructor(config: { region: string }) { mocks.ssmRegion(config.region) }
    send(command: { input: unknown }) { return mocks.ssmSend(command.input) }
    destroy() {}
  },
}))
vi.mock("../src/api/aws/secrets", () => ({ readSecretKeys: mocks.readSecretKeys }))
vi.mock("../src/api/aws/factsKey", () => ({ readDeployedFactsKey: mocks.readDeployedFactsKey }))
vi.mock("../src/api/db", () => ({
  createDb: mocks.createDb, closeDb: mocks.closeDb,
  dbAll: vi.fn(), dbRun: vi.fn(), dbTransaction: vi.fn(),
}))
vi.mock("../src/api/factsForward", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/api/factsForward")>(),
  forwardFacts: mocks.forwardFacts,
}))

import { handler, loadFactsDbEnv, loadFactsPosthogConfig } from "../src/api/aws/facts-lambda"

function parameters(values: Record<string, string>) {
  mocks.ssmSend.mockResolvedValue({ Parameters: Object.entries(values).map(([Name, Value]) => ({ Name, Value })) })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.createDb.mockResolvedValue({ kind: "postgres", pool: {} })
  mocks.closeDb.mockResolvedValue(undefined)
  mocks.readDeployedFactsKey.mockResolvedValue("facts-key")
  mocks.forwardFacts.mockResolvedValue({ sent: { signup: 1, invite_reserved: 0 }, dry: false, keyBinding: "matched" })
  vi.spyOn(console, "log").mockImplementation(() => {})
  vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("facts Lambda configuration", () => {
  it.each([
    ["staging", "STAGING", "staging"],
    ["prod", "PRODUCTION", "production"],
  ] as const)("loads %s from the canonical eu-west-2 parameters", async (tier, selected, environment) => {
    const prefix = `/obsidion/${tier}/zkmoney-api/`
    parameters({
      [`${prefix}POSTHOG_${selected}_API_KEY`]: "capture-token",
      [`${prefix}POSTHOG_${selected}_PROJECT_ID`]: "42",
      [`${prefix}POSTHOG_HOST`]: "https://eu.i.posthog.com",
    })
    expect(await loadFactsPosthogConfig({ CAMPAIGN_ENV: tier, FACTS_SSM_REGION: "eu-west-2" })).toEqual({
      key: "capture-token", host: "https://eu.i.posthog.com", projectId: "42", environment,
    })
    expect(mocks.ssmRegion).toHaveBeenCalledWith("eu-west-2")
    expect(mocks.ssmSend).toHaveBeenCalledWith({
      Names: [`${prefix}POSTHOG_${selected}_API_KEY`, `${prefix}POSTHOG_${selected}_PROJECT_ID`, `${prefix}POSTHOG_${selected}_HOST`, `${prefix}POSTHOG_HOST`],
      WithDecryption: true,
    })
  })

  it("prefers the selected tier-specific host over the shared host", async () => {
    const prefix = "/obsidion/prod/zkmoney-api/"
    parameters({
      [`${prefix}POSTHOG_PRODUCTION_API_KEY`]: "capture-token",
      [`${prefix}POSTHOG_PRODUCTION_HOST`]: "https://eu.i.posthog.com",
      [`${prefix}POSTHOG_HOST`]: "https://us.i.posthog.com",
    })
    expect(await loadFactsPosthogConfig({ CAMPAIGN_ENV: "prod", FACTS_SSM_REGION: "eu-west-2" })).toMatchObject({
      host: "https://eu.i.posthog.com",
      environment: "production",
    })
  })

  it("defaults optional values, but requires the selected key and an HTTPS host", async () => {
    const env = { CAMPAIGN_ENV: "staging", FACTS_SSM_REGION: "eu-west-2" }
    parameters({ "/obsidion/staging/zkmoney-api/POSTHOG_STAGING_API_KEY": "key" })
    expect(await loadFactsPosthogConfig(env)).toMatchObject({ host: "https://us.i.posthog.com", projectId: "unknown" })
    parameters({})
    await expect(loadFactsPosthogConfig(env)).rejects.toThrow()
    parameters({
      "/obsidion/staging/zkmoney-api/POSTHOG_STAGING_API_KEY": "key",
      "/obsidion/staging/zkmoney-api/POSTHOG_HOST": "http://example.com",
    })
    await expect(loadFactsPosthogConfig(env)).rejects.toThrow()
  })
})

describe("facts Lambda handler", () => {
  function hostedEnv(mode = "rds-proxy-iam") {
    vi.stubEnv("CAMPAIGN_ENV", "staging")
    vi.stubEnv("FACTS_SSM_REGION", "eu-west-2")
    vi.stubEnv("DATABASE_CONNECTION_MODE", mode)
    vi.stubEnv("DATABASE_PROXY_HOST", "proxy.example.com")
    vi.stubEnv("DATABASE_PROXY_DATABASE", "campaign")
    vi.stubEnv("DATABASE_PROXY_USER", "campaign_app")
    vi.stubEnv("DATABASE_PROXY_AWS_REGION", "us-east-1")
  }

  it("uses proxy config, refetches SSM on warm invocation, closes, and sanitizes failures", async () => {
    hostedEnv()
    parameters({ "/obsidion/staging/zkmoney-api/POSTHOG_STAGING_API_KEY": "key-one" })
    const event = { lcwTask: "lcw.facts-forward", argv: [] }
    expect(await handler(event)).toMatchObject({ environment: "staging", sent: { signup: 1 }, keyBinding: "matched" })
    expect(mocks.createDb.mock.calls[0][0].rdsProxy.host).toBe("proxy.example.com")
    expect(mocks.readSecretKeys).not.toHaveBeenCalled()
    expect(mocks.closeDb).toHaveBeenCalledTimes(1)
    parameters({ "/obsidion/staging/zkmoney-api/POSTHOG_STAGING_API_KEY": "key-two" })
    await handler(event)
    expect(mocks.ssmSend).toHaveBeenCalledTimes(2)
    expect(mocks.closeDb).toHaveBeenCalledTimes(2)
    expect(mocks.readDeployedFactsKey).toHaveBeenCalledTimes(2)
    vi.clearAllMocks()
    await expect(handler({ lcwTask: "lcw.facts-forward", argv: [17] })).rejects.toThrow("facts worker failed: event-validation")
    expect(mocks.ssmSend).not.toHaveBeenCalled()
    expect(mocks.createDb).not.toHaveBeenCalled()
    expect(JSON.parse(vi.mocked(console.error).mock.calls[0][0] as string)).toMatchObject({
      job: "lcw.facts-forward", stage: "event-validation", status: "failed",
    })
    parameters({ "/obsidion/staging/zkmoney-api/POSTHOG_STAGING_API_KEY": "private-key" })
    mocks.forwardFacts.mockRejectedValue(new Error("private-key and email@example.com"))
    await expect(handler(event)).rejects.toThrow("facts worker failed: forward")
    expect(console.error).toHaveBeenCalledWith(expect.not.stringContaining("private-key"))
  })

  it("reports close failures without emitting a success record", async () => {
    hostedEnv()
    parameters({ "/obsidion/staging/zkmoney-api/POSTHOG_STAGING_API_KEY": "key" })
    mocks.closeDb.mockRejectedValue(new Error("connection URL with password"))
    await expect(handler({ lcwTask: "lcw.facts-forward", argv: [] })).rejects.toThrow("facts worker failed: database-close")
    expect(console.log).not.toHaveBeenCalled()
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('"stage":"database-close"'))
    expect(console.error).toHaveBeenCalledWith(expect.not.stringContaining("password"))
  })

  it("requires the facts key before opening the database", async () => {
    hostedEnv()
    parameters({ "/obsidion/staging/zkmoney-api/POSTHOG_STAGING_API_KEY": "key" })
    mocks.readDeployedFactsKey.mockRejectedValue(new Error("secret-value"))
    await expect(handler({ lcwTask: "lcw.facts-forward", argv: [] })).rejects.toThrow("facts worker failed: facts-key")
    expect(mocks.createDb).not.toHaveBeenCalled()
    expect(console.error).toHaveBeenCalledWith(expect.not.stringContaining("secret-value"))
  })

  it("passes manual dry, reset, and limit flags to the existing forwarder", async () => {
    hostedEnv()
    parameters({ "/obsidion/staging/zkmoney-api/POSTHOG_STAGING_API_KEY": "key" })
    mocks.forwardFacts.mockResolvedValue({ sent: { signup: 2 }, dry: true, keyBinding: "would bind" })
    const result = await handler({ lcwTask: "lcw.facts-forward", argv: ["--dry", "--reset", "--limit", "2"] })
    expect(mocks.forwardFacts).toHaveBeenCalledWith(expect.anything(), expect.any(Function), "facts-key", { dry: true, reset: true, limit: 2 })
    expect(result.dry).toBe(true)
    expect(result.keyBinding).toBe("would bind")
  })
})

describe("facts database fallback", () => {
  it("reads only DATABASE_URL in direct mode and lets explicit env win", async () => {
    mocks.readSecretKeys.mockResolvedValue({ DATABASE_URL: "postgres://from-secret" })
    expect((await loadFactsDbEnv({ DATABASE_CONNECTION_MODE: "direct", CAMPAIGN_SECRETS_ARN: "secret" })).databaseUrl).toBe("postgres://from-secret")
    expect(mocks.readSecretKeys).toHaveBeenCalledWith("secret", ["DATABASE_URL"])
    vi.clearAllMocks()
    expect((await loadFactsDbEnv({ DATABASE_CONNECTION_MODE: "direct", DATABASE_URL: "postgres://explicit", CAMPAIGN_SECRETS_ARN: "secret" })).databaseUrl).toBe("postgres://explicit")
    expect(mocks.readSecretKeys).not.toHaveBeenCalled()
    await expect(loadFactsDbEnv({ DATABASE_CONNECTION_MODE: "direct" })).rejects.toThrow("facts database destination missing")
  })

  it("never reads the campaign secret in proxy mode", async () => {
    const config = await loadFactsDbEnv({
      DATABASE_CONNECTION_MODE: "rds-proxy-iam", DATABASE_PROXY_HOST: "proxy.example.com",
      DATABASE_PROXY_DATABASE: "campaign", DATABASE_PROXY_USER: "campaign_app",
      DATABASE_PROXY_AWS_REGION: "us-east-1", CAMPAIGN_SECRETS_ARN: "secret",
    })
    expect(config.rdsProxy?.host).toBe("proxy.example.com")
    expect(mocks.readSecretKeys).not.toHaveBeenCalled()
  })
})
