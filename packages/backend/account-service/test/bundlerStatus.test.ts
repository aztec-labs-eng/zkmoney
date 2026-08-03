import express from "express"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Address, Hex, PublicClient } from "viem"

import { createApp } from "../app.js"
import type { AccountServiceConfig } from "../src/config.js"
import { createBundlerStatusHandler } from "../src/services/bundler/status.js"
import { createPool } from "../src/db/pool.js"
import { disabledLimiters, liveLimiters, resetLimiterCounters } from "./harness/limiters.js"
import { createBundlerRouter } from "../src/services/bundler/router.js"
import { PimlicoBundlerService } from "../src/services/bundler/pimlico_bundler_service.js"
import { SelfBundlerService } from "../src/services/bundler/self_bundler_service.js"
import type { BundlerService } from "../src/services/bundler/bundler_service.js"
import type { PimlicoClient } from "../src/pimlico_client.js"
import { HttpError } from "../src/httpError.js"

const REGISTRY = `0x${"11".repeat(20)}` as Address
const ACCOUNT = `0x${"aa".repeat(20)}` as Address
const OTHER = `0x${"bb".repeat(20)}` as Address
const ZERO = `0x${"00".repeat(20)}` as Address
const NAME_HASH = `0x${"ab".repeat(32)}` as Hex
const HASH = `0x${"cd".repeat(32)}` as Hex

// The sync client's poll pattern: RECEIPT_TIMEOUT_MS (180s) / RECEIPT_POLL_MS (2s).
const SYNC_POLL_COUNT = 90

function fakePublicClient(over: { code?: Hex | undefined; claimant?: Address; fail?: boolean }) {
  const getCode = vi.fn(async () => {
    if (over.fail) throw new Error("rpc down")
    return over.code
  })
  const readContract = vi.fn(async () => {
    if (over.fail) throw new Error("rpc down")
    return over.claimant ?? ZERO
  })
  return { client: { getCode, readContract } as unknown as PublicClient, getCode, readContract }
}

async function withServer(
  app: express.Express,
  fn: (base: string) => Promise<void>,
): Promise<void> {
  const server = app.listen(0)
  await new Promise((r) => server.once("listening", r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    await fn(base)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

// Counters are shared storage now, so a suite that deliberately exhausts a budget must start
// from zero or it inherits the previous test's count.
const limiterPool = createPool()

beforeEach(async () => {
  await resetLimiterCounters(limiterPool)
})

afterAll(async () => {
  await limiterPool.end()
})

function statusApp(client: PublicClient, limited = false) {
  const app = express()
  const limiters = limited ? liveLimiters(limiterPool) : disabledLimiters()
  app.get("/bundler/status", limiters.status, createBundlerStatusHandler(client, REGISTRY))
  return app
}

describe("GET /bundler/status", () => {
  it("reports {deployed:false, registered:false} for a fresh account", async () => {
    const { client } = fakePublicClient({ code: undefined, claimant: ZERO })
    await withServer(statusApp(client), async (base) => {
      const res = await fetch(`${base}/bundler/status?account=${ACCOUNT}&nameHash=${NAME_HASH}`)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ deployed: false, registered: false })
    })
  })

  it("reports {deployed:true, registered:true} once the account holds the name", async () => {
    const { client } = fakePublicClient({ code: "0x6001", claimant: ACCOUNT })
    await withServer(statusApp(client), async (base) => {
      const res = await fetch(`${base}/bundler/status?account=${ACCOUNT}&nameHash=${NAME_HASH}`)
      expect(await res.json()).toEqual({ deployed: true, registered: true })
    })
  })

  it("reports registered:false when the name belongs to another claimant", async () => {
    const { client } = fakePublicClient({ code: undefined, claimant: OTHER })
    await withServer(statusApp(client), async (base) => {
      const res = await fetch(`${base}/bundler/status?account=${ACCOUNT}&nameHash=${NAME_HASH}`)
      expect(await res.json()).toEqual({ deployed: false, registered: false })
    })
  })

  it("rejects a malformed query with 400 before any RPC", async () => {
    const { client, getCode, readContract } = fakePublicClient({})
    await withServer(statusApp(client), async (base) => {
      const res = await fetch(`${base}/bundler/status?account=nope&nameHash=${NAME_HASH}`)
      expect(res.status).toBe(400)
      expect(getCode).not.toHaveBeenCalled()
      expect(readContract).not.toHaveBeenCalled()
    })
  })

  it("serves repeat reads from the short-TTL cache — including a stale negative", async () => {
    const fake = fakePublicClient({ code: undefined, claimant: ZERO })
    await withServer(statusApp(fake.client), async (base) => {
      const url = `${base}/bundler/status?account=${ACCOUNT}&nameHash=${NAME_HASH}`
      await fetch(url)
      // The chain state flips, but within the TTL the cached negative is what clients see —
      // the documented advisory contract: terminal decisions use direct registry reads.
      fake.readContract.mockResolvedValue(ACCOUNT)
      const res = await fetch(url)
      expect(await res.json()).toEqual({ deployed: false, registered: false })
      expect(fake.getCode).toHaveBeenCalledTimes(1)
      expect(fake.readContract).toHaveBeenCalledTimes(1)
    })
  })

  it("re-reads once the TTL lapses — the cache invalidates, it does not pin", async () => {
    vi.useFakeTimers()
    const fake = fakePublicClient({ code: undefined, claimant: ZERO })
    try {
      await withServer(statusApp(fake.client), async (base) => {
        const url = `${base}/bundler/status?account=${ACCOUNT}&nameHash=${NAME_HASH}`
        await fetch(url)
        vi.advanceTimersByTime(5_000)
        await fetch(url)
        expect(fake.getCode).toHaveBeenCalledTimes(2)
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it("maps an RPC failure to a 5xx", async () => {
    const { client } = fakePublicClient({ fail: true })
    await withServer(statusApp(client), async (base) => {
      const res = await fetch(`${base}/bundler/status?account=${ACCOUNT}&nameHash=${NAME_HASH}`)
      expect(res.status).toBe(500)
    })
  })

  it("rate-limits an abusive burst", async () => {
    const { client } = fakePublicClient({ code: undefined, claimant: ZERO })
    const app = statusApp(client, true)
    app.set("trust proxy", 2)
    await withServer(app, async (base) => {
      const url = `${base}/bundler/status?account=${ACCOUNT}&nameHash=${NAME_HASH}`
      let limited = 0
      for (let i = 0; i < 61; i++) {
        const res = await fetch(url)
        if (res.status === 429) limited++
      }
      expect(limited).toBeGreaterThan(0)
    })
  })
})

describe("POST /bundler/receipt — limiter budget", () => {
  function receiptApp(limited: boolean) {
    const service: BundlerService = {
      getInfo: () => ({}),
      userOpHash: async () => HASH,
      bundle: async () => ({ userOpHash: HASH }),
      getReceipt: async () => null,
    }
    const app = express()
    app.use(express.json())
    app.use(
      "/bundler",
      createBundlerRouter(
        service,
        { registry: REGISTRY, factory: OTHER },
        { testMode: !limited, verifiers: [] },
        limited ? liveLimiters(limiterPool) : disabledLimiters(),
      ),
    )
    return app
  }

  async function poll(base: string, userOpHash: Hex): Promise<number> {
    const res = await fetch(`${base}/bundler/receipt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userOpHash }),
    })
    return res.status
  }

  it("a full sync-cadence sequence from one IP never 429s", async () => {
    await withServer(receiptApp(true), async (base) => {
      for (let i = 0; i < SYNC_POLL_COUNT; i++) {
        expect(await poll(base, HASH)).toBe(200)
      }
    })
  })

  it("interleaved concurrent registrations from one IP stay under the budget", async () => {
    const hashes: Hex[] = [`0x${"01".repeat(32)}`, `0x${"02".repeat(32)}`, `0x${"03".repeat(32)}`]
    await withServer(receiptApp(true), async (base) => {
      for (let i = 0; i < SYNC_POLL_COUNT; i++) {
        for (const h of hashes) {
          expect(await poll(base, h)).toBe(200)
        }
      }
    })
  })

  it("an abusive burst above the budget does 429", async () => {
    await withServer(receiptApp(true), async (base) => {
      let limited = 0
      for (let i = 0; i < 320; i++) {
        if ((await poll(base, HASH)) === 429) limited++
      }
      expect(limited).toBeGreaterThan(0)
    })
  })

  it("under test mode the receipt route is unthrottled", async () => {
    await withServer(receiptApp(false), async (base) => {
      for (let i = 0; i < 320; i++) {
        expect(await poll(base, HASH)).toBe(200)
      }
    })
  })
})

describe("CORS", () => {
  it("exposes Retry-After to browsers on actual responses", async () => {
    // Node-side fetches don't enforce browser CORS, so assert the header itself.
    const { app, shutdown } = await createApp({
      port: 0,
      enabledServices: ["domain"],
      IS_TEST_MODE: true,
      freeze: false,
      chainId: 31337n,
      registry: REGISTRY,
      domainOwnerPrivateKey: `0x${"77".repeat(32)}`,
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
    } as AccountServiceConfig)
    try {
      await withServer(app, async (base) => {
        const res = await fetch(`${base}/health`, {
          headers: { Origin: "https://wallet.example" },
        })
        expect(res.headers.get("access-control-expose-headers")).toContain("Retry-After")
      })
    } finally {
      await shutdown()
    }
  })
})

describe("typed duplicate classification", () => {
  const op = {} as Parameters<PimlicoBundlerService["bundle"]>[0]

  function pimlicoService(sendError?: string) {
    const pimlico = {
      sendUserOperation: vi.fn(async () => {
        if (sendError) throw new Error(sendError)
        return HASH
      }),
    } as unknown as PimlicoClient
    return new PimlicoBundlerService(pimlico, {} as PublicClient)
  }

  it("pimlico mode: an already-known refusal becomes a typed 409 duplicate", async () => {
    const svc = pimlicoService("pimlico eth_sendUserOperation → -32600: User operation already known")
    await expect(svc.bundle(op)).rejects.toMatchObject({
      status: 409,
      options: { details: { reason: "duplicate" } },
    })
  })

  it.each([
    "AA25 invalid account nonce",
    "replacement transaction underpriced",
    "userOp already present but replacement underpriced",
    "sponsorship policy refused this operation",
  ])("pimlico mode: %s is NOT a duplicate", async (message) => {
    const svc = pimlicoService(message)
    const err = await svc.bundle(op).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(HttpError)
  })

  it("self mode: a re-POST of a carried op is a typed 409 duplicate before any resubmit", async () => {
    const publicClient = {
      readContract: vi.fn(async () => HASH),
    } as unknown as PublicClient
    const svc = new SelfBundlerService(
      { l1RpcUrl: "http://127.0.0.1:1", chainId: 31337n, privateKey: `0x${"77".repeat(32)}` },
      publicClient,
    )
    ;(svc as unknown as { submitted: Map<Hex, Hex> }).submitted.set(HASH, `0x${"ee".repeat(32)}`)
    await expect(svc.bundle(op)).rejects.toMatchObject({
      status: 409,
      options: { details: { reason: "duplicate" } },
    })
  })

  it("respondHttpError serializes the duplicate details into the response body", async () => {
    const { respondHttpError } = await import("../src/httpError.js")
    const statusFn = vi.fn().mockReturnThis()
    const json = vi.fn()
    const res = { status: statusFn, json, setHeader: vi.fn() }
    respondHttpError(
      res as never,
      new HttpError(409, "op already submitted", { details: { reason: "duplicate" } }),
      "bundler/bundle",
    )
    expect(statusFn).toHaveBeenCalledWith(409)
    expect(json).toHaveBeenCalledWith({ error: "op already submitted", reason: "duplicate" })
  })
})
