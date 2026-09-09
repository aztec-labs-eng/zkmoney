/**
 * The end-to-end run, as a test.
 *
 * Same phases as `pnpm tsx scripts/e2e.ts`, against the Postgres `globalSetup.ts` already brought
 * up. It asserts one thing the CLI only prints: that every faked interface is one of the three the
 * run is allowed to fake, so a future lane cannot quietly stub a fourth and stay green.
 */

import { describe, expect, it } from "vitest"

import { runE2E } from "../scripts/e2e/run.js"
import { withServer } from "./harness/withServer.js"

/** The three things a run genuinely cannot have. Anything else faked is a regression. */
const ALLOWED_FAKES = [
  "MailboxReader (no Gmail credential)",
  "Prover (no compiled circuit, no bb)",
  "BridgeApi (no Bridge account)",
]

describe("end to end", () => {
  it("carries one signed invoice from the mailbox to a payout attestation", async () => {
    const report = await runE2E({ databaseUrl: process.env.DATABASE_URL! })

    const failed = report.steps.filter((s) => !s.ok)
    expect(failed.map((s) => `${s.n}: ${s.error}`)).toEqual([])
    expect(report.steps).toHaveLength(7)

    expect(report.faked.sort()).toEqual([...ALLOWED_FAKES].sort())

    // The whole point: the account the invoice named and the account Bridge signed back are one.
    expect(report.ibanHash?.equal).toBe(true)
    expect(report.ibanHash?.fromProof).toMatch(/^0x[0-9a-f]{64}$/)

    // Every lane that is off says so, rather than falling back silently.
    expect(report.lanes?.escrow).toContain("unwired")
    expect(report.lanes?.supplierBook).toContain("none")
    expect(report.warnings.length).toBeGreaterThan(0)
  }, 180_000)
})

/**
 * The other half of the wiring: what the service refuses when a lane is not there.
 *
 * The fixed-rate quoter is a stand-in, and the moment a chain is configured it is withheld rather
 * than run — a number invented against a live pool is worse than a refusal. `/health` has to say so
 * too, because "the bank route silently fell back to the wallet route" is the failure this section
 * exists to make impossible.
 */
describe("what is not wired says so", () => {
  it("withholds the fixed-rate quoter once a chain is configured", async () => {
    const { createApp } = await import("../app.js")
    const { loadConfig } = await import("../src/config.js")

    Object.assign(process.env, {
      IS_TEST_MODE: "true",
      ALLOW_TEST_MODE: "true",
      INVOICE_SCANNER_MAILBOX: "guard@acme.example",
      INVOICE_SCANNER_TENANT: "guard",
      INVOICE_SCANNER_GOOGLE_CLIENT_ID: "guard.apps.googleusercontent.com",
      INVOICE_SCANNER_GOOGLE_CLIENT_SECRET: "guard-secret",
      INVOICE_SCANNER_GOOGLE_REDIRECT_URI: "http://127.0.0.1:8065/auth/google/callback",
      INVOICE_SCANNER_PROVER_URL: "http://127.0.0.1:1",
      INVOICE_SCANNER_WALLET_ORIGIN: "https://wallet.zk.money",
      INVOICE_SCANNER_L2_NODE_URL: "http://127.0.0.1:8080",
    })
    delete process.env.INVOICE_SCANNER_BRIDGE_API_KEY

    const { app, shutdown } = await createApp(loadConfig())
    try {
      await withServer(app, async (base) => {
        const health = await (await fetch(`${base}/health`)).json()
        expect(health.lanes.settlement).toContain("withheld")
        expect(health.lanes.payouts).toContain("off")
        expect(health.lanes.webhooks).toContain("refusing")

        const pay = await fetch(`${base}/tenants/guard/invoices/any/pay`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "quote", invoiced: { value: "1.00", currency: "EUR" } }),
        })
        expect(pay.status).toBe(503)
        expect((await pay.json()).error).toBe("no settlement route configured")

        // No key, so nothing Bridge could send is attributable and the endpoint says so.
        const webhook = await fetch(`${base}/webhooks/bridge`, { method: "POST", body: "{}" })
        expect(webhook.status).toBe(503)
      })
    } finally {
      await shutdown()
    }
  }, 60_000)
})
