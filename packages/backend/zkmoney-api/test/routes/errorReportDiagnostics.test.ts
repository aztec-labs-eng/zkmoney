/**
 * The passkey snapshot a refusal or failure sheet sends with its report: stored or forwarded only
 * whole and only in its schema's shape. The snapshot here comes from passkey-web's own builder, so a
 * field the builder adds or reshapes fails this route's schema here first.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import { parseUserAgent } from "../../../../passkey-web/src/browser/userAgentInfo.ts"
import { noPrf } from "../../../../passkey-web/src/refusals/passkeyErrors.ts"
import {
  type PasskeyDiagnostics,
  passkeyDiagnosticsFor,
} from "../../../../passkey-web/src/telemetry/passkeyDiagnostics.ts"
import { createErrorReportsRouter } from "../../src/routes/errorReports.js"
import { sentryDelivery } from "../../src/sentry.js"
import type { Pool } from "../../src/db/pool.js"

const query = vi.fn(async () => ({ rows: [] }))
const pool = { query } as unknown as Pool
const DSN = `https://${"0a".repeat(16)}@o1234.ingest.us.sentry.io/42`
const sentry = vi.fn(
  async (_url: string | URL | Request, _init?: RequestInit) => new Response(null, { status: 200 }),
)

const app = express()
app.use(express.json({ limit: "16kb" }))
app.use("/error-reports", createErrorReportsRouter(pool, "staging", [], null))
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
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Mobile/15E148 Safari/604.1"
const ICLOUD = "fbfc3007-154e-4ecc-8c0b-6e020557d7bd"

type SnapshotInput = Parameters<typeof passkeyDiagnosticsFor>[0]

/** A creation iCloud Keychain answered without PRF, refused for it. */
const input = {
  reference: "ABCD-2345",
  takenAt: Date.UTC(2026, 11, 2, 9, 30),
  environment: {
    posture: "phone",
    userAgent: parseUserAgent({ userAgent: IPHONE }),
    device: { userAgent: IPHONE, maxTouchPoints: 5 },
  },
  attempt: { ceremony: "create", flow: "onboarding" },
  call: {
    kind: "create",
    route: "same_device",
    request: {
      rpId: "zk.money",
      rpName: "zk.money",
      userName: "@alice",
      authenticatorAttachment: "platform",
      hints: ["client-device"],
      prfFirstSalt: new Uint8Array(32).fill(1),
      prfSecondSalt: new Uint8Array(32).fill(2),
    },
    evidence: {
      aaguid: ICLOUD,
      authenticatorAttachment: "platform",
      transports: ["internal", "hybrid"],
      flags: { userPresent: true, userVerified: true, backupEligible: true, backupState: true },
      reportedRk: true,
      prf: { enabled: false },
    },
  },
  error: noPrf(),
  classification: { outcome: "refused", reason: "no_prf" },
  sameError: true,
  capabilities: {
    clientCapabilities: { state: "read", value: { hybridTransport: true } },
    platformAuthenticator: { state: "timeout" },
  },
} as SnapshotInput
const diagnostics: PasskeyDiagnostics = passkeyDiagnosticsFor(input)

const report = { title: "Passkey refused", message: "no prf", context: "passkey:onboarding" }
const stored = () => {
  expect(query).toHaveBeenCalledOnce()
  const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]]
  expect(sql).toContain("diagnostics")
  return params[9]
}
const event = () => JSON.parse(String(sentry.mock.calls[0]![1]!.body).split("\n")[2]!)

describe("POST /error-reports with passkey diagnostics", () => {
  it("stores the snapshot passkey-web builds as JSON, at its hour and without the user agent", async () => {
    expect((await post({ ...report, diagnostics })).status).toBe(204)
    const { userAgent: _userAgent, ...device } = diagnostics.device
    expect(JSON.parse(stored() as string)).toEqual({
      ...diagnostics,
      takenAt: "2026-12-02T09:00:00.000Z",
      device,
    })
  })

  it("stores a null snapshot for a report without one", async () => {
    expect((await post(report)).status).toBe(204)
    expect(stored()).toBeNull()
  })

  const bytes = Buffer.from(new Uint8Array(32).fill(7)).toString("base64url")
  it.each([
    ["an extra top-level key", { ...diagnostics, credentialId: bytes }],
    [
      "PRF output in place of its length",
      { ...diagnostics, response: { ...diagnostics.response, prf: { first: bytes } } },
    ],
    ["an unknown version", { ...diagnostics, version: 2 }],
    ["a reference that is not one", { ...diagnostics, reference: "alice" }],
    [
      "an unlisted provider",
      { ...diagnostics, response: { ...diagnostics.response, provider: "lastpass" } },
    ],
    [
      "an extra device key",
      { ...diagnostics, device: { ...diagnostics.device, userHandle: bytes } },
    ],
    [
      "a capability key a scrub could hide a value in",
      {
        ...diagnostics,
        capabilities: {
          ...diagnostics.capabilities,
          clientCapabilities: { state: "read", value: { [bytes + "/x"]: true } },
        },
      },
    ],
    ["a non-object", "ABCD-2345"],
  ])("accepts the report and stores a null snapshot for %s", async (_case, invalid) => {
    expect((await post({ ...report, diagnostics: invalid })).status).toBe(204)
    expect(stored()).toBeNull()
  })

  it("sends Sentry the snapshot as a context without the user agent, and its reference as a tag", async () => {
    expect((await post({ ...report, diagnostics }, "/sentry")).status).toBe(204)
    expect(query).not.toHaveBeenCalled()
    const sent = event()
    expect(sent.tags["passkey.reference"]).toBe("ABCD-2345")
    const { userAgent: _userAgent, ...device } = diagnostics.device
    expect(sent.contexts.passkey).toEqual({ ...diagnostics, device })
    expect(JSON.stringify(sent)).not.toContain("iPhone OS")
  })

  it("scrubs the browser's message before Sentry sees it", async () => {
    const withMessage = {
      ...diagnostics,
      outcome: {
        ...diagnostics.outcome,
        error: { name: "NotAllowedError", message: "Denied on https://wallet.example/pay/alice" },
      },
    }
    expect((await post({ ...report, diagnostics: withMessage }, "/sentry")).status).toBe(204)
    expect(event().contexts.passkey.outcome.error).toEqual({
      name: "NotAllowedError",
      message: "Denied on [url]",
    })
  })

  it("sends no passkey context or tag for a report without a snapshot", async () => {
    expect((await post(report, "/sentry")).status).toBe(204)
    const sent = event()
    expect(sent).not.toHaveProperty("contexts")
    expect(sent.tags).not.toHaveProperty("passkey.reference")
  })
})

describe("POST /error-reports with the snapshot of a real device", () => {
  const CHROMEOS =
    "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.235 Safari/537.36"
  const LINUX_CHROME =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

  /** The builder's snapshot of a laptop that reads its device from `snapshot`, with `overrides`. */
  const laptop = (
    snapshot: Parameters<typeof parseUserAgent>[0],
    overrides: Partial<SnapshotInput> = {},
  ): PasskeyDiagnostics =>
    passkeyDiagnosticsFor({
      ...input,
      environment: {
        posture: "laptop",
        userAgent: parseUserAgent(snapshot),
        device: { userAgent: snapshot.userAgent, maxTouchPoints: 0 },
      },
      ...overrides,
    })

  const named = (name: string) => Object.assign(new Error("refused"), { name })
  /** A snapshot without the two fields the route cuts before storing it, which the test above checks. */
  const comparable = ({
    takenAt: _takenAt,
    device: { userAgent: _userAgent, ...device },
    ...rest
  }: PasskeyDiagnostics) => ({ ...rest, device })

  it.each([
    ["ChromeOS, by its user agent", laptop({ userAgent: CHROMEOS })],
    [
      "ChromeOS, by Client Hints",
      laptop({
        userAgent: LINUX_CHROME,
        userAgentData: {
          platform: "Chrome OS",
          platformVersion: "16093.68.0",
          brands: [{ brand: "Google Chrome", version: "131" }],
        },
      }),
    ],
    [
      "a user agent longer than the route keeps",
      laptop({ userAgent: `${LINUX_CHROME} ${"Extension/1.0 ".repeat(50)}` }),
    ],
    [
      "an error and a refusal whose name has a space",
      laptop({ userAgent: LINUX_CHROME }, { error: named("Passkey Error") }),
    ],
    [
      "transports the route cannot name",
      laptop(
        { userAgent: LINUX_CHROME },
        {
          call: {
            ...input.call!,
            evidence: {
              ...input.call!.evidence!,
              transports: ["smart card", ...Array.from({ length: 9 }, (_, i) => `t${i}`)],
            },
          },
        },
      ),
    ],
  ])("stores the snapshot of %s", async (_case, snapshot) => {
    expect((await post({ ...report, diagnostics: snapshot })).status).toBe(204)
    expect(comparable(JSON.parse(stored() as string))).toEqual(comparable(snapshot))
  })

  it("sends Sentry the snapshot of a ChromeOS laptop", async () => {
    const snapshot = laptop({ userAgent: CHROMEOS })
    expect((await post({ ...report, diagnostics: snapshot }, "/sentry")).status).toBe(204)
    expect(event().contexts.passkey.device).toMatchObject({
      os: "chromeos",
      osVersion: "14541.0.0",
    })
  })
})
