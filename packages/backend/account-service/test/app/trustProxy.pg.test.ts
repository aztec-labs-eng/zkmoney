import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"

import { createApp } from "../../app.js"
import { createPool } from "../../src/db/pool.js"
import { BOOTSTRAP_SIGNATURE_HEADER } from "../../src/gating/bootstrapKeyCredential.js"
import { ONBOARDING_GATED_MAX } from "../../src/gating/rateLimiting.js"
import { domainOnlyConfig } from "../harness/config.js"
import { resetLimiterCounters } from "../harness/limiters.js"
import { withServer } from "../harness/withServer.js"

const NAME = ("0x" + "11".repeat(32)) as Hex
const ADDR = ("0x" + "22".repeat(20)) as Address
const NONCE = ("0x" + "00".repeat(31) + "07") as Hex
const KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"

// One edge server fronting two viewers — the header shape the ALB passes through.
const EDGE = "198.51.100.7"
const VIEWER_A = "203.0.113.10"
const VIEWER_B = "203.0.113.11"

// Imported, never copied: a local constant silently desyncs the next time a budget moves.
const BUDGET = ONBOARDING_GATED_MAX

// Counters are shared storage; without a reset this suite inherits earlier counts.
const pool = createPool()

beforeEach(async () => {
  await resetLimiterCounters(pool)
})

afterAll(async () => {
  await pool.end()
})

// Live limiters (IS_TEST_MODE false) with the anvil signing key — the two ways this suite
// deliberately departs from the shared literal.
const config = () => domainOnlyConfig({ IS_TEST_MODE: false, domainOwnerPrivateKey: KEY as Hex })

/** A distinct name per request: the budget is charged per name, so a repeat would ride free. */
const nameNo = (i: number): Hex => `0x${i.toString(16).padStart(64, "0")}`

/** Credential-less /domain/sign — passes schema validation, so the limiter runs before the gate 401s. */
function sign(base: string, forwardedFor?: string, nameHash: Hex = NAME): Promise<Response> {
  return fetch(`${base}/domain/sign`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(forwardedFor ? { "x-forwarded-for": forwardedFor } : {}),
    },
    body: JSON.stringify({ keyId: "k", nameHash, userAddress: ADDR, nonce: NONCE }),
  })
}

describe("client IP resolution behind CloudFront → ALB", () => {
  it("budgets each viewer separately when they arrive through one edge", async () => {
    const { app, shutdown } = await createApp(config())
    try {
      await withServer(app, async (base) => {
        for (let i = 0; i < BUDGET; i++) {
          expect((await sign(base, `${VIEWER_A}, ${EDGE}`, nameNo(i))).status).toBe(401)
        }
        expect((await sign(base, `${VIEWER_A}, ${EDGE}`, nameNo(BUDGET))).status).toBe(429)
        // Same edge, different viewer: spending A's budget must not touch B's.
        expect((await sign(base, `${VIEWER_B}, ${EDGE}`, nameNo(0))).status).toBe(401)
      })
    } finally {
      await shutdown()
    }
  })
})

// A browser refuses to send a header the preflight omits, so the credential never reaches the gate.
describe("CORS preflight", () => {
  it("allows the bootstrap-key signature header", async () => {
    const { app, shutdown } = await createApp(config())
    try {
      await withServer(app, async (base) => {
        const res = await fetch(`${base}/domain/sign`, {
          method: "OPTIONS",
          headers: {
            "Origin": "https://wallet.example",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": `content-type,${BOOTSTRAP_SIGNATURE_HEADER}`,
          },
        })
        expect(res.status).toBe(204)
        const allowed = (res.headers.get("access-control-allow-headers") ?? "")
          .split(",")
          .map((h) => h.trim().toLowerCase())
        expect(allowed).toContain(BOOTSTRAP_SIGNATURE_HEADER.toLowerCase())
      })
    } finally {
      await shutdown()
    }
  })
})
