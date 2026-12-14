/**
 * The onboarding budgets as browsers and the campaign meet them, through the production app with
 * live limiters: a page on another site cannot spend its visitor's budgets, a body /domain/sign
 * refuses spends no name, and concurrent copies of a refused name are refused too.
 */
import { createHash, randomBytes } from "node:crypto"
import express from "express"
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts"
import type { Address, Hex } from "viem"

import { createApp } from "../../app.js"
import { createPool } from "../../src/db/pool.js"
import { BOOTSTRAP_SIGNATURE_HEADER } from "../../src/gating/bootstrapKeyCredential.js"
import {
  ONBOARDING_GATED_MAX,
  ONBOARDING_REQUEST_MAX,
  PROXY_TOKEN_HEADER,
  VIEWER_IP_HEADER,
} from "../../src/gating/rateLimiting.js"
import {
  DOMAIN_RESERVATION_PREIMAGE,
  DOMAIN_SIGN_PREIMAGE,
} from "../../src/services/domain/router.js"
import { domainOnlyConfig } from "../harness/config.js"
import { resetLimiterCounters } from "../harness/limiters.js"
import { withServer } from "../harness/withServer.js"

const KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex
const PROXY_TOKEN = "campaign-proxy-token"
const USER = `0x${"22".repeat(20)}` as Address
// One CloudFront edge in front of every viewer, as the ALB passes X-Forwarded-For through.
const EDGE = "198.51.100.7"
const VICTIM = "203.0.113.10"
const WALLET = "https://wallet.zk.money"
const ELSEWHERE = "https://evil.example"

const pool = createPool()

beforeEach(async () => {
  await resetLimiterCounters(pool)
  await pool.query("TRUNCATE domain_claims, name_reservations")
})

afterAll(async () => {
  await pool.end()
})

/** Where a request comes from: the viewer address, and the page origin a browser names. */
interface From {
  ip: string
  origin?: string
  headers?: Record<string, string>
}

/** A stand-in L1 on wall-clock time, where no name is registered yet. */
const l1 = express()
  .use(express.json())
  .post("/", (req, res) => {
    const { id, method } = req.body as { id: number; method: string }
    const now = `0x${Math.floor(Date.now() / 1000).toString(16)}`
    const result =
      method === "eth_getBlockByNumber" ? { number: "0x1", timestamp: now } : `0x${"00".repeat(32)}`
    res.json({ jsonrpc: "2.0", id, result })
  })

async function withApp(fn: (base: string) => Promise<void>): Promise<void> {
  await withServer(l1, async (l1RpcUrl) => {
    const { app, shutdown } = await createApp(
      domainOnlyConfig({
        IS_TEST_MODE: false,
        domainOwnerPrivateKey: KEY,
        trustedProxyToken: PROXY_TOKEN,
        l1RpcUrl,
      }),
    )
    try {
      await withServer(app, fn)
    } finally {
      await shutdown()
    }
  })
}

const freshName = (): Hex => `0x${randomBytes(32).toString("hex")}`
const sha = (s: string): Hex => `0x${createHash("sha256").update(s).digest("hex")}`
const newKey = (): PrivateKeyAccount => privateKeyToAccount(generatePrivateKey())

function headersFrom({ ip, origin, headers }: From): Record<string, string> {
  return { "x-forwarded-for": `${ip}, ${EDGE}`, ...(origin ? { origin } : {}), ...headers }
}

/** A signed /domain/sign as the wallet sends it: a new signup has a fresh bootstrap key. */
async function sign(base: string, from: From, nameHash = freshName(), who = newKey()) {
  const signature = await who.sign({ hash: sha(DOMAIN_SIGN_PREIMAGE(nameHash, USER)) })
  return fetch(`${base}/domain/sign`, {
    method: "POST",
    headers: {
      ...headersFrom(from),
      "content-type": "application/json",
      [BOOTSTRAP_SIGNATURE_HEADER]: signature,
    },
    body: JSON.stringify({ keyId: who.address.toLowerCase(), nameHash, userAddress: USER }),
  })
}

/** A signed /domain/reservation lookup as the wallet sends it. */
async function lookup(base: string, from: From, who = newKey()) {
  const keyId = who.address.toLowerCase()
  const timestamp = Math.floor(Date.now() / 1000)
  const signature = await who.sign({ hash: sha(DOMAIN_RESERVATION_PREIMAGE(keyId, timestamp)) })
  return fetch(`${base}/domain/reservation`, {
    method: "POST",
    headers: {
      ...headersFrom(from),
      "content-type": "application/json",
      [BOOTSTRAP_SIGNATURE_HEADER]: signature,
    },
    body: JSON.stringify({ keyId, timestamp }),
  })
}

/** What `fetch(url, { method: "POST", mode: "no-cors", body: "x" })` sends from a page on another
 * site: a CORS-safelisted request, so no preflight and no CORS check stands in its way. */
function noCors(base: string, path: string, ip: string) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      ...headersFrom({ ip, origin: ELSEWHERE }),
      "content-type": "text/plain;charset=UTF-8",
    },
    body: "x",
  })
}

async function counters(): Promise<unknown[]> {
  const { rows } = await pool.query(
    "SELECT namespace, hits FROM rate_limit_counters ORDER BY namespace",
  )
  return rows
}

describe("a page on another site", () => {
  it("cannot spend its visitor's name budget, with simple or preflighted requests", async () => {
    await withApp(async (base) => {
      const attacks: number[] = []
      for (let i = 0; i < ONBOARDING_GATED_MAX; i++) {
        attacks.push((await noCors(base, "/domain/sign", VICTIM)).status)
        // cors() answers any origin's preflight, so a page can also send JSON signed by a key it made.
        attacks.push((await sign(base, { ip: VICTIM, origin: ELSEWHERE })).status)
      }
      const own = await sign(base, { ip: VICTIM, origin: WALLET })
      expect(own.status).toBe(200)
      expect(attacks).toEqual(Array<number>(2 * ONBOARDING_GATED_MAX).fill(403))
    })
  })

  it("cannot spend its visitor's request ceiling", async () => {
    await withApp(async (base) => {
      for (let i = 0; i < ONBOARDING_REQUEST_MAX; i++)
        await noCors(base, "/domain/reservation", VICTIM)
      expect((await lookup(base, { ip: VICTIM, origin: WALLET })).status).toBe(200)
      expect((await sign(base, { ip: VICTIM, origin: WALLET })).status).toBe(200)
    })
  })

  it("leaves its visitor's counters as they were", async () => {
    await withApp(async (base) => {
      await noCors(base, "/domain/sign", VICTIM)
      await noCors(base, "/domain/reservation", VICTIM)
      await sign(base, { ip: VICTIM, origin: ELSEWHERE })
      expect(await counters()).toEqual([])
    })
  })
})

describe("zk.money's own callers", () => {
  it.each<[string, Omit<From, "ip">]>([
    ["the web wallet", { origin: WALLET }],
    ["a prod-backed wallet preview", { origin: "https://wallet-pr-12.preview.zk.money" }],
    ["the launch site", { origin: "https://launch.zk.money" }],
    ["the iOS app's wallet page", { origin: "zkm-engine://app" }],
    ["the Android app's wallet page", { origin: "https://appassets.androidplatform.net" }],
    [
      "the campaign's server, naming its viewer",
      { headers: { [PROXY_TOKEN_HEADER]: PROXY_TOKEN, [VIEWER_IP_HEADER]: VICTIM } },
    ],
  ])("%s signs and looks up", async (_who, from) => {
    await withApp(async (base) => {
      expect((await sign(base, { ip: VICTIM, ...from })).status).toBe(200)
      expect((await lookup(base, { ip: VICTIM, ...from })).status).toBe(200)
    })
  })
})

describe("one address's budgets", () => {
  const own: From = { ip: VICTIM, origin: WALLET }

  it("refuses a name past the budget however its copies arrive, and re-signs a paid name", async () => {
    await withApp(async (base) => {
      const paid = Array.from({ length: ONBOARDING_GATED_MAX }, () => ({
        name: freshName(),
        who: newKey(),
      }))
      for (const { name, who } of paid) expect((await sign(base, own, name, who)).status).toBe(200)

      const next = freshName()
      const refused = await sign(base, own, next)
      expect(refused.status).toBe(429)
      const retryAfter = Number(refused.headers.get("retry-after"))
      expect(retryAfter).toBeGreaterThan(0)
      expect(retryAfter).toBeLessThanOrEqual(600)
      expect((await sign(base, own, next)).status).toBe(429)

      const raced = Array.from({ length: 20 }, freshName)
      const answers = await Promise.all(
        raced.map((name) => Promise.all([sign(base, own, name), sign(base, own, name)])),
      )
      const statuses = answers.flat().map((r) => r.status)
      expect(statuses).toEqual(Array<number>(statuses.length).fill(429))
      const { rows } = await pool.query(
        "SELECT COUNT(*)::int AS n FROM name_reservations WHERE name_hash = ANY($1)",
        [[next, ...raced].map((name) => Buffer.from(name.slice(2), "hex"))],
      )
      expect(rows[0].n).toBe(0)

      const { name, who } = paid[0]!
      expect((await sign(base, own, name, who)).status).toBe(200)
    })
  })

  it("refuses its request past the ceiling", async () => {
    await withApp(async (base) => {
      for (let i = 0; i < ONBOARDING_REQUEST_MAX; i++) {
        expect((await lookup(base, own)).status).toBe(200)
      }
      const refused = await sign(base, own)
      expect(refused.status).toBe(429)
      expect(await refused.json()).toEqual({ error: "Too many onboarding requests" })
    })
  })

  it("spends no name on a body /domain/sign refuses as invalid", async () => {
    await withApp(async (base) => {
      for (let i = 0; i < ONBOARDING_GATED_MAX; i++) {
        const refused = await fetch(`${base}/domain/sign`, {
          method: "POST",
          headers: { ...headersFrom(own), "content-type": "application/json" },
          body: JSON.stringify({ keyId: "k", userAddress: USER }),
        })
        expect(refused.status).toBe(400)
      }
      expect((await sign(base, own)).status).toBe(200)
      expect(await counters()).toEqual(
        expect.arrayContaining([
          { namespace: "onboarding-gated", hits: 1 },
          { namespace: "onboarding-requests", hits: ONBOARDING_GATED_MAX + 1 },
        ]),
      )
    })
  })
})
