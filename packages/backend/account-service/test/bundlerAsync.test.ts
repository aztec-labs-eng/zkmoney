import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import express from "express"
import type { AddressInfo } from "node:net"
import { type Address, type Hex, TransactionNotFoundError, WaitForTransactionReceiptTimeoutError } from "viem"
import {
  buildUserOp,
  encodeExecuteBatch,
  encodeOxidePaymasterData,
  encodeUserSignup,
  packPaymasterAndData,
} from "@oxide/l1-contracts"

import { createPool } from "../src/db/pool.js"
import { PgInflightStore } from "../src/stores/PgInflightStore.js"
import { HttpError } from "../src/httpError.js"
import { BundlerService } from "../src/services/bundler/bundler_service.js"
import { createBundlerRouter } from "../src/services/bundler/router.js"
import type { BundlerConfig } from "../src/services/bundler/config.js"

const REGISTRY = `0x${"12".repeat(20)}` as Address
const FACTORY = `0x${"21".repeat(20)}` as Address
const SENDER = `0x${"33".repeat(20)}` as Address
const PAYMASTER = `0x${"44".repeat(20)}` as Address
const BUNDLER_EOA = `0x${"66".repeat(20)}` as Address
const NAME_HASH = `0x${"ab".repeat(32)}` as Hex
const TX_HASH = `0x${"77".repeat(32)}` as Hex
const OP_HASH = `0x${"88".repeat(32)}` as Hex
const OTHER_OP_HASH = `0x${"99".repeat(32)}` as Hex
const NOW = 1_000_000_000

const pool = createPool()

const CONFIG: BundlerConfig = {
  chainId: 31337n,
  registry: REGISTRY,
  factory: FACTORY,
  paymaster: PAYMASTER,
  l1RpcUrl: "http://localhost:0",
  gasCaps: {
    maxVerificationGasLimit: 500_000n,
    maxCallGasLimit: 1_000_000n,
    maxPreVerificationGas: 500_000n,
    maxFeePerGas: 200_000_000_000n,
    maxPriorityFeePerGas: 20_000_000_000n,
  },
  feeFloors: {
    tipFloorWei: 2_000_000_000n,
    baseFeeMultiplierPct: 300n,
    userOpTipFloorWei: 1_000_000_000n,
    userOpMaxFeeFloorWei: 2_000_000_000n,
  },
  paymasterVerificationGasLimit: 100_000n,
  paymasterPostOpGasLimit: 50_000n,
}

// A minimal allowlisted userSignup op (mirrors the opAllowlist test builders).
const VALID_PM = packPaymasterAndData(PAYMASTER, 100_000n, 50_000n, encodeOxidePaymasterData(0n, 0n))
function signupOp() {
  const data = encodeUserSignup(
    {
      nameHash: NAME_HASH,
      l2Address: `0x${"00".repeat(32)}` as Hex,
      rollupVersion: 1n,
      stealthPublicKey: { x: 0n, y: 0n },
      resolver: `0x${"00".repeat(20)}` as Address,
    },
    { nonce: 1n, deadline: 9_999_999_999n, signature: `0x${"cc".repeat(65)}` as Hex },
  )
  const op = buildUserOp({
    sender: SENDER,
    nonce: 0n,
    callData: encodeExecuteBatch([{ target: REGISTRY, value: 0n, data }]),
  })
  return { ...op, paymasterAndData: VALID_PM }
}

// The CREATE2 predict is a factory read; the registry status read returns the claimant. Both go
// through publicClient.readContract in the vendored helpers.
function fakeClients(over: {
  getCode?: ReturnType<typeof vi.fn>
  writeContract?: ReturnType<typeof vi.fn>
  waitForTransactionReceipt?: ReturnType<typeof vi.fn>
  readContract?: ReturnType<typeof vi.fn>
  getTransaction?: ReturnType<typeof vi.fn>
} = {}) {
  const publicClient = {
    getCode: over.getCode ?? vi.fn().mockResolvedValue("0x"),
    waitForTransactionReceipt: over.waitForTransactionReceipt ?? vi.fn().mockResolvedValue({ status: "success", logs: [] }),
    readContract: over.readContract ?? vi.fn().mockResolvedValue(SENDER),
    getTransaction: over.getTransaction ?? vi.fn().mockResolvedValue({ hash: TX_HASH }),
  }
  const walletClient = { writeContract: over.writeContract ?? vi.fn().mockResolvedValue(TX_HASH) }
  return { publicClient, walletClient }
}

function serviceWith(clients: ReturnType<typeof fakeClients>): BundlerService {
  return new BundlerService(
    CONFIG,
    clients.walletClient as never,
    clients.publicClient as never,
    BUNDLER_EOA,
    (_account, fn) => fn(),
    new PgInflightStore(pool),
  )
}

afterEach(() => vi.restoreAllMocks())
afterAll(async () => {
  await pool.end()
})

describe("BundlerService journals work for the driver", () => {
  const inflight = new PgInflightStore(pool)

  beforeEach(async () => {
    await pool.query("TRUNCATE inflight_ops RESTART IDENTITY")
  })

  const svc = (clients: ReturnType<typeof fakeClients>, legacyWaitMs = 300): BundlerService =>
    new BundlerService(
      CONFIG,
      clients.walletClient as never,
      clients.publicClient as never,
      BUNDLER_EOA,
      (_account, fn) => fn(),
      inflight,
      () => NOW,
      legacyWaitMs,
    )

  it("wait:false deploy journals a row and submits nothing itself", async () => {
    const clients = fakeClients()
    const out = await svc(clients).deploy(SENDER, { wait: false })

    expect(out).toMatchObject({ deployed: false, pending: true })
    // The driver is the only submitter — accepting work must not touch the wallet.
    expect(clients.walletClient.writeContract).not.toHaveBeenCalled()
    const open = await inflight.loadOpen()
    expect(open).toHaveLength(1)
    expect(open[0]).toMatchObject({ kind: "deploy", status: "accepted" })
  })

  it("a repeated deploy dedupes onto the open row instead of opening a second chain", async () => {
    const clients = fakeClients()
    await svc(clients).deploy(SENDER, { wait: false })
    await svc(clients).deploy(SENDER, { wait: false })
    expect(await inflight.loadOpen()).toHaveLength(1)
  })

  it("wait:false bundle journals a row and returns a 202-shaped acceptance", async () => {
    const clients = fakeClients()
    const out = await svc(clients).bundle(signupOp(), OP_HASH, { wait: false })

    expect(out).toMatchObject({ userOpHash: OP_HASH, pending: true })
    expect(clients.walletClient.writeContract).not.toHaveBeenCalled()
    const open = await inflight.loadOpen()
    expect(open).toHaveLength(1)
    expect(open[0]).toMatchObject({ kind: "bundle", status: "accepted", userOpHash: OP_HASH })
  })

  it("a re-POST of the same signed op maps to its existing row, never a second submission chain", async () => {
    const clients = fakeClients()
    await svc(clients).bundle(signupOp(), OP_HASH, { wait: false })
    const again = await svc(clients).bundle(signupOp(), OP_HASH, { wait: false })

    expect(again).toMatchObject({ userOpHash: OP_HASH, pending: true })
    expect(await inflight.loadOpen()).toHaveLength(1)
  })

  it("a different op on the same account nonce is refused, not answered with the other op's row", async () => {
    const clients = fakeClients()
    await svc(clients).bundle(signupOp(), OP_HASH, { wait: false })
    // Same sender + same EntryPoint nonce, different hash: only one may ever drive that nonce.
    // Reporting the incumbent's progress under this hash would tell the caller their own op was
    // accepted when it was never submitted, so the fanout guard refuses instead.
    await expect(svc(clients).bundle(signupOp(), OTHER_OP_HASH, { wait: false })).rejects.toMatchObject({
      status: 409,
    })
    expect(await inflight.loadOpen()).toHaveLength(1)
  })

  it("a legacy bundle whose row mines returns the legacy success shape", async () => {
    const clients = fakeClients()
    const row = await inflight.insertSignupBundle({
      account: SENDER,
      userOpHash: OP_HASH,
      opNonce: 0n,
      packedOp: {},
      nameHash: NAME_HASH,
      driveUntil: NOW + 600,
    })
    const id = (row as { id: number }).id
    await inflight.appendSend(id, {
      expectedStatus: "accepted",
      send: {
        txHash: TX_HASH,
        rawTx: "0xraw",
        maxFeePerGas: "1",
        maxPriorityFeePerGas: "1",
        reason: "original",
        sentAt: NOW,
      },
      newStatus: "submitted",
    })
    await inflight.close(id, "mined")

    const out = await svc(clients).bundle(signupOp(), OP_HASH, { wait: true })
    expect(out).toEqual({ userOpHash: OP_HASH, success: true, txHash: TX_HASH })
  })

  it("a legacy bundle whose row failed returns success:false (the router renders the 502)", async () => {
    const clients = fakeClients()
    const row = await inflight.insertSignupBundle({
      account: SENDER,
      userOpHash: OP_HASH,
      opNonce: 0n,
      packedOp: {},
      nameHash: NAME_HASH,
      driveUntil: NOW + 600,
    })
    await inflight.close((row as { id: number }).id, "failed")

    const out = (await svc(clients).bundle(signupOp(), OP_HASH, { wait: true })) as {
      success: boolean
    }
    expect(out.success).toBe(false)
  })

  it("an expired row tells the client to re-sign rather than reporting a failure", async () => {
    const clients = fakeClients()
    const row = await inflight.insertSignupBundle({
      account: SENDER,
      userOpHash: OP_HASH,
      opNonce: 0n,
      packedOp: {},
      nameHash: NAME_HASH,
      driveUntil: NOW + 600,
    })
    await inflight.close((row as { id: number }).id, "expired")

    const err = await svc(clients).bundle(signupOp(), OP_HASH, { wait: true }).catch((e) => e)
    expect(err).toBeInstanceOf(HttpError)
    expect(err.status).toBe(409)
  })

  it("a legacy caller whose row is still driving gets a retryable 503, and the row keeps driving", async () => {
    const clients = fakeClients()
    const err = await svc(clients, 150).bundle(signupOp(), OP_HASH, { wait: true }).catch((e) => e)

    expect(err).toBeInstanceOf(HttpError)
    expect(err.status).toBe(503)
    expect(err.options.retryAfterSec).toBeGreaterThan(0)
    // The timeout is the caller's, not the work's — the row is still open for the driver.
    expect(await inflight.loadOpen()).toHaveLength(1)
  })

  it("rejects a non-allowlisted op before journaling anything", async () => {
    const clients = fakeClients()
    const bad = { ...signupOp(), callData: "0xdeadbeef" as Hex }
    await expect(svc(clients).bundle(bad, OP_HASH, { wait: false })).rejects.toBeInstanceOf(HttpError)
    expect(await inflight.loadOpen()).toHaveLength(0)
  })
})

describe("bundler router status route", () => {
  function listen(router: express.Router) {
    const app = express()
    app.use(express.json())
    app.use("/bundler", router)
    const server = app.listen(0)
    const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    return { server, base }
  }

  const gateDeps = { testMode: true, verifier: null, counterStore: { advanceCounter: async () => true } }

  it("rejects malformed query params before any RPC and caches within the TTL", async () => {
    const status = vi.fn().mockResolvedValue({ deployed: true, registered: false })
    const service = {
      bundlerEOA: BUNDLER_EOA,
      userOpFeeFloor: { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n },
      status,
    } as unknown as BundlerService
    const { server, base } = listen(createBundlerRouter(service, gateDeps, { asyncEnabled: true }))
    try {
      const bad = await fetch(`${base()}/bundler/status?account=nope&nameHash=0x1`)
      expect(bad.status).toBe(400)
      expect(status).not.toHaveBeenCalled()

      const url = `${base()}/bundler/status?account=${SENDER}&nameHash=${NAME_HASH}`
      const first = await fetch(url)
      expect(await first.json()).toEqual({ deployed: true, registered: false })
      const second = await fetch(url)
      expect(await second.json()).toEqual({ deployed: true, registered: false })
      expect(status).toHaveBeenCalledTimes(1)
    } finally {
      server.close()
    }
  })

  it("threads deployTx to the service and keys the cache by it", async () => {
    const status = vi
      .fn()
      .mockResolvedValueOnce({ deployed: false, registered: false, deployTxKnown: true })
      .mockResolvedValueOnce({ deployed: false, registered: false, deployTxKnown: false })
    const service = {
      bundlerEOA: BUNDLER_EOA,
      userOpFeeFloor: { maxFeePerGas: 1n, maxPriorityFeePerGas: 1n },
      status,
    } as unknown as BundlerService
    const { server, base } = listen(createBundlerRouter(service, gateDeps, { asyncEnabled: true }))
    try {
      const withTx = `${base()}/bundler/status?account=${SENDER}&nameHash=${NAME_HASH}&deployTx=${TX_HASH}`
      expect(await (await fetch(withTx)).json()).toMatchObject({ deployTxKnown: true })
      expect(status).toHaveBeenLastCalledWith(SENDER, NAME_HASH, TX_HASH)

      // A different deployTx is a distinct cache key → a fresh service read, not the cached value.
      const otherTx = `${base()}/bundler/status?account=${SENDER}&nameHash=${NAME_HASH}&deployTx=0x${"99".repeat(32)}`
      expect(await (await fetch(otherTx)).json()).toMatchObject({ deployTxKnown: false })
      expect(status).toHaveBeenCalledTimes(2)
    } finally {
      server.close()
    }
  })

  it("advertises the userOp gasFees floor on /info", async () => {
    const service = {
      bundlerEOA: BUNDLER_EOA,
      userOpFeeFloor: { maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n },
    } as unknown as BundlerService
    const { server, base } = listen(createBundlerRouter(service, gateDeps, { asyncEnabled: false }))
    try {
      const info = await (await fetch(`${base()}/bundler/info`)).json()
      expect(info.userOpGasFeesFloor).toEqual({
        maxFeePerGas: "2000000000",
        maxPriorityFeePerGas: "1000000000",
      })
    } finally {
      server.close()
    }
  })
})
