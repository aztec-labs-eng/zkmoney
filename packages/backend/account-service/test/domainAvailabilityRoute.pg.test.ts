import express from "express"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"

import { createPool } from "../src/db/pool.js"
import {
  AVAILABILITY_MAX,
  PROXY_TOKEN_HEADER,
  VIEWER_IP_HEADER,
} from "../src/gating/rateLimiting.js"
import { createDomainRouter } from "../src/services/domain/router.js"
import type { DomainService } from "../src/services/domain/domain_service.js"
import { liveLimiters, resetLimiterCounters } from "./harness/limiters.js"
import { withServer } from "./harness/withServer.js"

const pool = createPool()
const NAME_HASH = `0x${"ab".repeat(32)}`
const TOKEN = "trusted-proxy-token"

function buildApp(trustedProxyToken = "") {
  const checkAvailability = vi.fn(async () => ({ status: "available" as const, blocked: false }))
  const service = { checkAvailability } as unknown as DomainService
  const app = express()
  app.use(express.json())
  app.use(
    "/domain",
    createDomainRouter(
      service,
      { testMode: true, verifiers: [] },
      liveLimiters(pool, trustedProxyToken),
      "",
    ),
  )
  return { app, checkAvailability }
}

const get = (base: string, nameHash = NAME_HASH, headers: Record<string, string> = {}) =>
  fetch(`${base}/domain/available?nameHash=${nameHash}`, { headers })

beforeEach(async () => {
  await resetLimiterCounters(pool)
})

afterAll(async () => {
  await pool.end()
})

describe("GET /domain/available", () => {
  it("charges malformed probes before validation and keeps POST on its own budget", async () => {
    const { app, checkAvailability } = buildApp()
    await withServer(app, async (base) => {
      expect((await get(base, "bad-name")).status).toBe(400)
      expect(checkAvailability).not.toHaveBeenCalled()

      for (let i = 1; i < AVAILABILITY_MAX; i++) {
        expect((await get(base)).status).toBe(200)
      }
      const refused = await get(base)
      expect(refused.status).toBe(429)
      expect(await refused.json()).toEqual({ error: "Too many availability checks" })
      expect(checkAvailability).toHaveBeenCalledTimes(AVAILABILITY_MAX - 1)

      const grantProbe = await fetch(`${base}/domain/available`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nameHash: NAME_HASH, grantToken: "grant" }),
      })
      expect(grantProbe.status).toBe(200)
      expect(checkAvailability).toHaveBeenCalledTimes(AVAILABILITY_MAX)
    })
  })

  it("shares one viewer budget across router instances", async () => {
    const first = buildApp()
    const second = buildApp()
    await withServer(first.app, async (firstBase) => {
      await withServer(second.app, async (secondBase) => {
        for (let i = 0; i < AVAILABILITY_MAX; i++) {
          expect((await get(i % 2 ? firstBase : secondBase)).status).toBe(200)
        }
        expect((await get(firstBase)).status).toBe(429)
        expect((await get(secondBase)).status).toBe(429)
        expect(
          first.checkAvailability.mock.calls.length + second.checkAvailability.mock.calls.length,
        ).toBe(AVAILABILITY_MAX)
      })
    })
  })

  it("accepts a separate viewer budget only with the trusted proxy token", async () => {
    const { app } = buildApp(TOKEN)
    await withServer(app, async (base) => {
      for (let i = 0; i < AVAILABILITY_MAX; i++) {
        expect(
          (
            await get(base, NAME_HASH, {
              [PROXY_TOKEN_HEADER]: "wrong-token",
              [VIEWER_IP_HEADER]: `198.51.100.${i + 1}`,
            })
          ).status,
        ).toBe(200)
      }
      expect((await get(base, NAME_HASH, { [VIEWER_IP_HEADER]: "198.51.100.201" })).status).toBe(
        429,
      )
      expect(
        (
          await get(base, NAME_HASH, {
            [PROXY_TOKEN_HEADER]: TOKEN,
            [VIEWER_IP_HEADER]: "198.51.100.201",
          })
        ).status,
      ).toBe(200)
    })
  })
})
