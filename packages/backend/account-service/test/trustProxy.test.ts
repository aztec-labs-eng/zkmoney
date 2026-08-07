import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { AddressInfo } from "node:net"
import type { Express } from "express"
import type { Address, Hex } from "viem"

import { createApp } from "../app.js"
import type { AccountServiceConfig } from "../src/config.js"
import { createPool } from "../src/db/pool.js"
import { ONBOARDING_GATED_MAX } from "../src/gating/rateLimiting.js"
import { resetLimiterCounters } from "./harness/limiters.js"

const NAME = ("0x" + "11".repeat(32)) as Hex
const ADDR = ("0x" + "22".repeat(20)) as Address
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

function domainOnlyConfig(): AccountServiceConfig {
  return {
    port: 0,
    enabledServices: ["domain"],
    IS_TEST_MODE: false,
    freeze: false,
    chainId: 31337n,
    registry: ("0x" + "11".repeat(20)) as Address,
    domainOwnerPrivateKey: KEY,
    domainValidityWindowSeconds: 3600,
    reservationLeaseSeconds: 120,
    maxClaimAttempts: 5,
    sponsorshipQuotaMax: 5,
    rateLimitPepper: "test-pepper",
    sponsorshipQuotaWindowSeconds: 86_400,
    paymasterValidityWindowSeconds: 3600,
    paymasterVerificationGasLimit: 100000n,
    paymasterPostOpGasLimit: 50000n,
    acceptedCredentials: ["app-attest"],
  }
}

async function withServer(app: Express, fn: (base: string) => Promise<void>): Promise<void> {
  const server = app.listen(0)
  await new Promise((r) => server.once("listening", r))
  const port = (server.address() as AddressInfo).port
  try {
    await fn(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

/** Credential-less /domain/sign — passes schema validation, so the limiter runs before the gate 401s. */
function sign(base: string, forwardedFor?: string): Promise<Response> {
  return fetch(`${base}/domain/sign`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(forwardedFor ? { "x-forwarded-for": forwardedFor } : {}),
    },
    body: JSON.stringify({ keyId: "k", nameHash: NAME, userAddress: ADDR }),
  })
}

describe("client IP resolution behind CloudFront → ALB", () => {
  it("budgets each viewer separately when they arrive through one edge", async () => {
    const { app, shutdown } = await createApp(domainOnlyConfig())
    try {
      await withServer(app, async (base) => {
        for (let i = 0; i < BUDGET; i++) {
          expect((await sign(base, `${VIEWER_A}, ${EDGE}`)).status).toBe(401)
        }
        expect((await sign(base, `${VIEWER_A}, ${EDGE}`)).status).toBe(429)
        // Same edge, different viewer: spending A's budget must not touch B's.
        expect((await sign(base, `${VIEWER_B}, ${EDGE}`)).status).toBe(401)
      })
    } finally {
      await shutdown()
    }
  })

  it("falls back to the socket address when no proxy header is present", async () => {
    const { app, shutdown } = await createApp(domainOnlyConfig())
    try {
      await withServer(app, async (base) => {
        expect((await sign(base)).status).toBe(401)
      })
    } finally {
      await shutdown()
    }
  })
})
