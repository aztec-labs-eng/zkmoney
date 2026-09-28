import { DatabaseSync } from "node:sqlite"
import type { GetParameterCommandOutput } from "@aws-sdk/client-ssm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { dbAll, dbRun, type Db } from "../src/api/db"
import { factUuid } from "../src/api/factsForward"
import { migrate } from "../src/api/migrate"

// No SSM, Secrets Manager or database connection leaves the test: the AWS clients and the
// database factory are replaced, and fetch is stubbed per test.
const mocks = vi.hoisted(() => ({
  region: vi.fn(),
  send: vi.fn(),
  destroy: vi.fn(),
  createDb: vi.fn(),
}))

vi.mock("@aws-sdk/client-ssm", () => ({
  SSMClient: class {
    constructor(config: { region: string }) {
      mocks.region(config.region)
    }
    send = mocks.send
    destroy = mocks.destroy
  },
  GetParameterCommand: class {
    constructor(readonly input: unknown) {}
  },
}))
vi.mock("../src/api/aws/secrets", () => ({ loadSecretsIntoEnv: vi.fn(async () => {}) }))
vi.mock("../src/api/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api/db")>()),
  createDb: mocks.createDb,
  closeDb: vi.fn(async () => {}),
}))

const { loadFactsKeyFromSsm, readDeployedFactsKey } = await import("../src/api/aws/factsKey")
const { runDbAdminTask } = await import("../src/api/aws/db-admin")

const KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"
const OTHER_KEY = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100"
const PARAMETER = "/obsidion/staging/launch-campaign-facts/FACTS_UUID_KEY"

function awsError(name: string): Error {
  const error = new Error(`${name}: request failed`)
  error.name = name
  return error
}

function secureString(value: string): GetParameterCommandOutput {
  return { $metadata: {}, Parameter: { Name: PARAMETER, Type: "SecureString", Value: value } }
}

async function failure(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => "",
    (error: unknown) => (error as Error).message,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

describe("loadFactsKeyFromSsm", () => {
  it("reads the tier's SecureString by name, with decryption", async () => {
    const send = vi.fn(async () => secureString(KEY))
    expect(await loadFactsKeyFromSsm("staging", { send })).toBe(KEY)
    expect(send).toHaveBeenCalledTimes(1)
    expect((send.mock.calls[0] as unknown[])[0]).toMatchObject({
      input: { Name: PARAMETER, WithDecryption: true },
    })
  })

  it("refuses an unknown tier before asking SSM", async () => {
    const send = vi.fn(async () => secureString(KEY))
    for (const tier of [undefined, "", "production", "staging "]) {
      expect(await failure(loadFactsKeyFromSsm(tier, { send }))).toBe(
        "CAMPAIGN_ENV must be dev, staging, or prod",
      )
    }
    expect(send).not.toHaveBeenCalled()
  })

  it("fails on a missing, unreadable, plain or malformed parameter without repeating a value", async () => {
    const cases: [() => Promise<unknown>, string][] = [
      [async () => Promise.reject(awsError("ParameterNotFound")), "(ParameterNotFound)"],
      [async () => Promise.reject(awsError("AccessDeniedException")), "(AccessDeniedException)"],
      [async () => ({ Parameter: { Type: "String", Value: KEY } }), "must be a SecureString"],
      [async () => ({}), "must be a SecureString"],
      [async () => secureString("REPLACE"), "is malformed"],
      [async () => secureString(`${KEY}\n`), "is malformed"],
      [async () => secureString(KEY.toUpperCase()), "is malformed"],
      [async () => secureString(""), "is not set"],
    ]
    for (const [send, expected] of cases) {
      const message = await failure(loadFactsKeyFromSsm("staging", { send: send as never }))
      expect(message).toContain(PARAMETER)
      expect(message).toContain(expected)
      expect(message.toLowerCase()).not.toContain(KEY)
      expect(message).not.toContain("REPLACE")
    }
  })

  it("uses the parameters' home region from any task region and closes the client", async () => {
    mocks.send.mockResolvedValueOnce(secureString(KEY))
    expect(await readDeployedFactsKey({ CAMPAIGN_ENV: "prod" })).toBe(KEY)
    expect(mocks.region).toHaveBeenCalledWith("eu-west-2")
    expect((mocks.send.mock.calls[0] as unknown[])[0]).toMatchObject({
      input: { Name: "/obsidion/prod/launch-campaign-facts/FACTS_UUID_KEY" },
    })
    expect(mocks.destroy).toHaveBeenCalledTimes(1)

    mocks.send.mockRejectedValueOnce(awsError("AccessDeniedException"))
    await expect(readDeployedFactsKey({ CAMPAIGN_ENV: "prod" })).rejects.toThrow("AccessDenied")
    expect(mocks.destroy).toHaveBeenCalledTimes(2)
  })
})

describe("lcw.facts-forward task", () => {
  let db: Db
  const batches: { uuid: string; event: string }[][] = []

  beforeEach(async () => {
    db = { kind: "sqlite", database: new DatabaseSync(":memory:") }
    await migrate(db)
    await dbRun(
      db,
      `insert into "user" ("id", "name", "sign_in_identifier", "email_verified", "created_at", "updated_at")
         values ('u1', 'u1', 'u1@x.invalid', false, ?, ?)`,
      ["2026-08-20T09:00:00.000Z", "2026-08-20T09:00:00.000Z"],
    )
    mocks.createDb.mockResolvedValue(db)
    batches.length = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        batches.push(JSON.parse(String(init.body)).batch)
        return { ok: true }
      }),
    )
    vi.stubEnv("AWS_LAMBDA_FUNCTION_NAME", "")
    vi.stubEnv("CAMPAIGN_SECRETS_ARN", "arn:aws:secretsmanager:us-east-1:000000000000:secret:test")
    vi.stubEnv("DATABASE_URL", "postgresql://127.0.0.1:1/unused")
    vi.stubEnv("CAMPAIGN_ENV", "staging")
    vi.stubEnv("POSTHOG_STAGING_API_KEY", "capture-token")
    // Present in the task's environment, and ignored: the deployed key comes from SSM only.
    vi.stubEnv("FACTS_UUID_KEY", OTHER_KEY)
  })

  const task = (argv: string[] = []) => runDbAdminTask({ lcwTask: "lcw.facts-forward", argv })
  const state = async () => ({
    cursors: await dbAll(db, `select * from "posthog_facts_cursor"`),
    binding: await dbAll(db, `select * from "posthog_facts_binding"`),
  })

  it("sends under the SSM key, and a restarted task sends the same UUIDs again", async () => {
    mocks.send.mockResolvedValue(secureString(KEY))
    expect(await task()).toMatch(/^forwarded\nkey: bound\nsignup: 1\n/)
    expect(await task(["--reset"])).toMatch(/^forwarded\nkey: matched\nsignup: 1\n/)
    expect(batches.map((batch) => batch.map((e) => e.uuid))).toEqual([
      [factUuid(KEY, "signup", "u1")],
      [factUuid(KEY, "signup", "u1")],
    ])
    expect(mocks.region).toHaveBeenCalledWith("eu-west-2")
    expect(mocks.destroy).toHaveBeenCalledTimes(2)
  })

  it("sends and writes nothing when SSM has no usable key", async () => {
    for (const reply of [
      () => mocks.send.mockRejectedValueOnce(awsError("ParameterNotFound")),
      () => mocks.send.mockResolvedValueOnce(secureString("REPLACE")),
    ]) {
      reply()
      await expect(task()).rejects.toThrow(PARAMETER)
      await expect(task(["--dry"])).rejects.toThrow()
    }
    expect(batches).toEqual([])
    expect(await state()).toEqual({ cursors: [], binding: [] })
  })

  it("refuses a changed SSM key without sending or moving a cursor", async () => {
    mocks.send.mockResolvedValueOnce(secureString(KEY))
    await task()
    const before = await state()
    await dbRun(
      db,
      `insert into "user" ("id", "name", "sign_in_identifier", "email_verified", "created_at", "updated_at")
         values ('u2', 'u2', 'u2@x.invalid', false, ?, ?)`,
      ["2026-08-21T09:00:00.000Z", "2026-08-21T09:00:00.000Z"],
    )
    mocks.send.mockResolvedValueOnce(secureString(OTHER_KEY))
    await expect(task()).rejects.toThrow("does not match the key this database is bound to")
    expect(batches).toHaveLength(1)
    expect(await state()).toEqual(before)
  })

  it("reads no key when forwarding is off", async () => {
    vi.stubEnv("POSTHOG_STAGING_API_KEY", "")
    expect(await task()).toContain("forwarding is off")
    expect(mocks.send).not.toHaveBeenCalled()
  })
})
