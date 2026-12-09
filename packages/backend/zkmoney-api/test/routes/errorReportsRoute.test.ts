import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"
import { sentryEnabled } from "@obsidion/metrics-policy/config"

import { createErrorReportsRouter } from "../../src/routes/errorReports.js"
import { sentryDelivery } from "../../src/sentry.js"
import type { Pool } from "../../src/db/pool.js"
import { omit } from "../support/omit.js"

// Route-level coverage without a live Postgres: a stub pool captures the INSERT.
const query = vi.fn(async () => ({ rows: [] }))
const pool = { query } as unknown as Pool

const app = express()
app.use(express.json({ limit: "16kb" }))
// No limiters, so the body tests never trip the per-IP limit.
app.use("/error-reports", createErrorReportsRouter(pool, "staging", []))
app.use("/limited", createErrorReportsRouter(pool, "staging"))

const DSN = `https://${"0a".repeat(16)}@o1234.ingest.us.sentry.io/42`
const sentry = vi.fn(
  async (_url: string | URL | Request, _init?: RequestInit) => new Response(null, { status: 200 }),
)
app.use(
  "/sentry",
  createErrorReportsRouter(pool, "production", [], sentryDelivery({ SENTRY_DSN: DSN }, sentry)),
)

let server: Server
let baseUrl: string

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve())
  })
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

beforeEach(() => {
  query.mockClear()
  sentry.mockClear()
})

const post = (body: unknown, path = "/error-reports") =>
  fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "test-agent/1.0" },
    body: JSON.stringify(body),
  })

const insertedParams = () => {
  expect(query).toHaveBeenCalledOnce()
  const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]]
  expect(sql).toContain("INSERT INTO error_reports")
  return params
}

const env = {
  device_class: "laptop",
  os: "macos",
  os_major: 15,
  browser: "chrome",
  browser_major: 140,
  provider: "icloud_keychain",
}

describe("POST /error-reports", () => {
  it("accepts a report with a stack and inserts the row", async () => {
    const res = await post({
      title: "Unexpected error",
      message: "Paylink creation failed: sponsor unreachable",
      detail: "Error: Paylink creation failed\n    at createPaylink (paylink.ts:42)",
      context: "unhandled",
      session_id: "s1",
      platform: "web",
      app_version: "1.2.3",
    })
    expect(res.status).toBe(204)
    expect(insertedParams()).toEqual([
      "Unexpected error",
      "Paylink creation failed: sponsor unreachable",
      "Error: Paylink creation failed\n    at createPaylink (paylink.ts:42)",
      "unhandled",
      "s1",
      "web",
      "1.2.3",
      "test-agent/1.0",
      "staging",
      null,
      null,
    ])
  })

  it.each([
    [
      "frames as a stack, newest call first",
      [
        { filename: "[external]" },
        { filename: "/assets/index-BX12.js", function: "sendTx", lineno: 10, colno: 2345 },
      ],
      "WalletError\n    at sendTx (/assets/index-BX12.js:10:2345)\n    at ? ([external])",
    ],
    ["class name when it has no frames", undefined, "WalletError"],
  ])("stores a report's %s", async (_case, frames, detail) => {
    const res = await post({
      title: "Unexpected error",
      message: "tx.failed",
      type: "WalletError",
      frames,
    })
    expect(res.status).toBe(204)
    expect(insertedParams()[2]).toBe(detail)
  })

  it("stores a valid env as JSON", async () => {
    const res = await post({ title: "t", message: "m", env })
    expect(res.status).toBe(204)
    const stored = insertedParams()[9]
    expect(typeof stored).toBe("string")
    expect(JSON.parse(stored as string)).toEqual(env)
  })

  it.each([["Chrome's", "adce0002-35bc-c60a-648b-0b25f1f05503"]])(
    "stores an unnamed provider's AAGUID, %s",
    async (_case, aaguid) => {
      const withId = { ...env, provider: "other", aaguid }
      expect((await post({ title: "t", message: "m", env: withId })).status).toBe(204)
      expect(JSON.parse(insertedParams()[9] as string)).toEqual(withId)
    },
  )

  it("stores an env without majors", async () => {
    const families = omit(env, "os_major", "browser_major")
    expect((await post({ title: "t", message: "m", env: families })).status).toBe(204)
    expect(JSON.parse(insertedParams()[9] as string)).toEqual(families)
  })

  it.each([
    ["an unlisted provider", { ...env, provider: "lastpass" }],
    ["a fractional major", { ...env, os_major: 15.5 }],
    ["a string major", { ...env, os_major: "15" }],
    ["an extra key", { ...env, credential_id: "c1" }],
    ["an uppercase AAGUID", { ...env, aaguid: "ADCE0002-35BC-C60A-648B-0B25F1F05503" }],
    ["an AAGUID that is not UUID-shaped", { ...env, aaguid: "adce000235bcc60a648b0b25f1f05503" }],
    ["a numeric AAGUID", { ...env, aaguid: 1 }],
    ["a missing family", { device_class: "phone", os: "ios", browser: "safari" }],
    ["a non-object", "laptop"],
    ["null", null],
  ])("accepts the report and stores a null env for %s", async (_case, invalid) => {
    const res = await post({ title: "Unexpected error", message: "m", env: invalid })
    expect(res.status).toBe(204)
    const params = insertedParams()
    expect(params.slice(0, 2)).toEqual(["Unexpected error", "m"])
    expect(params[9]).toBeNull()
  })

  it("rejects a body without title/message and does not insert", async () => {
    const res = await post({ detail: "stack only" })
    expect(res.status).toBe(400)
    expect(query).not.toHaveBeenCalled()
  })

  it("rejects an oversized detail", async () => {
    const res = await post({ title: "t", message: "m", detail: "x".repeat(10_001) })
    expect(res.status).toBe(400)
    expect(query).not.toHaveBeenCalled()
  })

  it("limits one address to five reports a minute by default", async () => {
    const statuses: number[] = []
    for (let i = 0; i < 6; i++) {
      statuses.push((await post({ title: "t", message: "m" }, "/limited")).status)
    }
    expect(statuses).toEqual([204, 204, 204, 204, 204, 429])
    expect(query).toHaveBeenCalledTimes(5)
  })
})

describe("POST /error-reports with a Sentry DSN", () => {
  it("sends Sentry scrubbed text and checked values only, and stores nothing", async () => {
    const res = await post(
      {
        title: "Sweep failed for @alice",
        message: `Failed to fetch alice@private.example from https://rpc.example/v2/KEY for 0x${"ab".repeat(
          20,
        )}`,
        detail:
          "TypeError: Failed to fetch alice@private.example\n    at https://wallet.example/pay/alice",
        type: "TypeError",
        frames: [
          {
            filename: "chrome-extension://abcdefgh/inject.js",
            function: "hook",
            lineno: 1,
            colno: 9,
          },
          { filename: "/pay/alice", function: "inline", lineno: 3, colno: 1 },
          { filename: "/assets/index-BX12.js", function: "sendTx", lineno: 10, colno: 2345 },
        ],
        context: "deposit:send",
        session_id: "5b2f7c1e-9a4d-4c3b-8f6e-2d1a0b9c8e7f",
        platform: "web",
        app_version: "1.2.3",
        env,
      },
      "/sentry",
    )
    expect(res.status).toBe(204)
    expect(query).not.toHaveBeenCalled()
    expect(sentry).toHaveBeenCalledOnce()
    const [url, init] = sentry.mock.calls[0]!
    expect(url).toBe("https://o1234.ingest.us.sentry.io/api/42/envelope/")
    expect(init!.headers).toEqual({ "content-type": "application/x-sentry-envelope" })
    const [header, item, event] = String(init!.body)
      .split("\n")
      .map((line) => JSON.parse(line))
    expect(header).toEqual({ event_id: event.event_id, sent_at: expect.any(String), dsn: DSN })
    expect(item).toEqual({ type: "event" })
    expect(event).toEqual({
      event_id: expect.stringMatching(/^[0-9a-f]{32}$/),
      timestamp: expect.any(Number),
      platform: "javascript",
      level: "error",
      environment: "production",
      release: "1.2.3",
      sdk: { name: "zkmoney-api", version: "1", settings: { infer_ip: "never" } },
      user: { id: "5b2f7c1e-9a4d-4c3b-8f6e-2d1a0b9c8e7f" },
      tags: {
        "title": "Sweep failed for [tag]",
        "context": "deposit:send",
        "client": "web",
        "env.device_class": "laptop",
        "env.os": "macos",
        "env.os_major": "15",
        "env.browser": "chrome",
        "env.browser_major": "140",
        "env.provider": "icloud_keychain",
      },
      exception: {
        values: [
          {
            type: "TypeError",
            value: "Failed to fetch [email] from [url] for [hex]",
            stacktrace: {
              frames: [
                { filename: "[external]", in_app: false },
                { filename: "[external]", in_app: false },
                {
                  filename: "/assets/index-BX12.js",
                  function: "sendTx",
                  lineno: 10,
                  colno: 2345,
                  in_app: true,
                },
              ],
            },
          },
        ],
      },
    })
  })

  it.each([
    ["0.0.1+202611271002", "0.0.1+202611271002"],
    ["0.0.1+29409840", "0.0.1+29409840"],
    ["0.0.1+abc", undefined],
  ])("sends the app build %s as the release %s", async (version, release) => {
    const res = await post(
      { title: "t", message: "m", platform: "ios", app_version: version },
      "/sentry",
    )
    expect(res.status).toBe(204)
    const event = JSON.parse(String(sentry.mock.calls[0]![1]!.body).split("\n")[2]!)
    expect(event.release).toBe(release)
  })

  // Each value fits the request, and each could name a user.
  it.each([
    [
      "the scrub would change",
      {
        type: `Owner_0x${"ab".repeat(20)}`,
        frames: [{ filename: "/alice@private.example/pay.js", function: "pay", lineno: 1 }],
        context: `0x${"ab".repeat(20)}`,
        session_id: "alice.zk",
        platform: `0x${"ab".repeat(8)}`,
        app_version: `0x${"ab".repeat(20)}`,
      },
    ],
    [
      "the scrub leaves alone but its field does not take",
      {
        type: "[hex]",
        frames: [{ filename: "/pay/alice", function: "pay", lineno: 1 }],
        context: "pay alice",
        session_id: "ab".repeat(20),
        platform: "web/alice",
        app_version: "alice.zk",
      },
    ],
  ])("leaves out a value that %s", async (_case, values) => {
    const res = await post({ title: "t", message: "m", ...values }, "/sentry")
    expect(res.status).toBe(204)
    const event = JSON.parse(String(sentry.mock.calls[0]![1]!.body).split("\n")[2]!)
    expect(event.tags).toEqual({ title: "t" })
    expect(event).not.toHaveProperty("user")
    expect(event).not.toHaveProperty("release")
    expect(event.exception.values).toEqual([
      {
        type: "Error",
        value: "m",
        stacktrace: { frames: [{ filename: "[external]", in_app: false }] },
      },
    ])
  })

  it.each([
    ["refuses the report", async () => new Response(null, { status: 429 })],
    [
      "cannot be reached",
      async () => {
        throw new TypeError("fetch failed")
      },
    ],
  ])("answers 502 and stores nothing when Sentry %s", async (_case, answer) => {
    sentry.mockImplementationOnce(answer)
    const res = await post({ title: "t", message: "m" }, "/sentry")
    expect(res.status).toBe(502)
    expect(query).not.toHaveBeenCalled()
  })

  // The gate must stop exactly the DSNs this service would refuse to start on.
  it.each([
    ["a US-region DSN", DSN, "sentry"],
    ["a US-region DSN with spaces around it", ` ${DSN}\n`, "sentry"],
    ["no DSN", undefined, "postgres"],
    ["a blank DSN", "  ", "postgres"],
    ["Sentry's EU region", DSN.replace(".us.", ".de."), "refused"],
    ["Sentry's host with no region", DSN.replace(".us.", "."), "refused"],
    [
      "a host that is not Sentry's",
      DSN.replace("o1234.ingest.us.sentry.io", "reports.example"),
      "refused",
    ],
    ["a host that only ends like Sentry's", DSN.replace("@", "@evil.example/"), "refused"],
    ["a host with a dot replaced", DSN.replace("us.sentry", "us-sentry"), "refused"],
    ["a port", DSN.replace(".io/", ".io:443/"), "refused"],
    ["plain http", DSN.replace("https:", "http:"), "refused"],
    ["a key with an uppercase digit", DSN.replace("0a", "0A"), "refused"],
    ["a key one digit short", DSN.replace("0a", "0"), "refused"],
    ["a key one digit long", DSN.replace("0a", "0a0"), "refused"],
    ["a secret after the key", DSN.replace("@", ":secret@"), "refused"],
    ["an organization with no number", DSN.replace("o1234", "o"), "refused"],
    ["a project that is not a number", DSN.replace("/42", "/wallet"), "refused"],
    ["a path after the project", `${DSN}/`, "refused"],
    ["a query string", `${DSN}?x=1`, "refused"],
    ["the unseeded placeholder", "REPLACE", "refused"],
  ])("decides %s as the deploy gate does", (_case, dsn, outcome) => {
    const decided = (decide: () => unknown) => {
      try {
        return decide() ? "sentry" : "postgres"
      } catch (error) {
        return /US-region/.test(String(error)) ? "refused" : error
      }
    }
    expect(decided(() => sentryDelivery({ SENTRY_DSN: dsn }))).toBe(outcome)
    expect(decided(() => sentryEnabled({ SENTRY_DSN: dsn }))).toBe(outcome)
  })
})
