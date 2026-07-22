import { afterEach, describe, expect, it, vi } from "vitest"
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
  )
}

afterEach(() => vi.restoreAllMocks())

describe("BundlerService async mode", () => {
  it("wait:false deploy returns pending + txHash without a receipt wait", async () => {
    const clients = fakeClients()
    const service = serviceWith(clients)
    const out = await service.deploy(SENDER, { wait: false })
    expect(out).toMatchObject({ deployed: false, pending: true, txHash: TX_HASH })
    expect(clients.publicClient.waitForTransactionReceipt).not.toHaveBeenCalled()
  })

  it("legacy deploy bounds the receipt wait and maps a timeout to a retryable 503", async () => {
    const clients = fakeClients({
      waitForTransactionReceipt: vi
        .fn()
        .mockRejectedValue(new WaitForTransactionReceiptTimeoutError({ hash: TX_HASH })),
    })
    const service = serviceWith(clients)
    const err = await service.deploy(SENDER).catch((e) => e)
    expect(err).toBeInstanceOf(HttpError)
    expect(err.status).toBe(503)
    expect(err.options.retryAfterSec).toBeGreaterThan(0)
    const waitArgs = clients.publicClient.waitForTransactionReceipt.mock.calls[0][0]
    expect(waitArgs.timeout).toBeLessThan(30_000)
  })

  it("legacy deploy still reports deployed:true on a mined receipt", async () => {
    const clients = fakeClients()
    const service = serviceWith(clients)
    const out = await service.deploy(SENDER)
    expect(out).toMatchObject({ deployed: true })
  })

  it("legacy deploy maps a mined-but-reverted receipt to a 502", async () => {
    const clients = fakeClients({
      waitForTransactionReceipt: vi.fn().mockResolvedValue({ status: "reverted", logs: [] }),
    })
    const service = serviceWith(clients)
    const err = await service.deploy(SENDER).catch((e) => e)
    expect(err).toBeInstanceOf(HttpError)
    expect(err.status).toBe(502)
  })

  it("wait:false bundle returns a 202-shaped acceptance at submission", async () => {
    const clients = fakeClients()
    const service = serviceWith(clients)
    const out = await service.bundle(signupOp(), OP_HASH, { wait: false })
    expect(out).toEqual({ userOpHash: OP_HASH, txHash: TX_HASH, pending: true })
    expect(clients.publicClient.waitForTransactionReceipt).not.toHaveBeenCalled()
  })

  it("a validation throw with an undeployed sender is a retryable not_deployed 503", async () => {
    const clients = fakeClients({
      writeContract: vi.fn().mockRejectedValue(new Error("AA20 account not deployed")),
      getCode: vi.fn().mockResolvedValue("0x"),
    })
    const service = serviceWith(clients)
    const err = await service.bundle(signupOp(), OP_HASH, { wait: false }).catch((e) => e)
    expect(err).toBeInstanceOf(HttpError)
    expect(err.status).toBe(503)
    expect(err.options.details?.reason).toBe("not_deployed")
  })

  it("a validation throw with a deployed sender keeps the terminal 502 contract", async () => {
    const clients = fakeClients({
      writeContract: vi.fn().mockRejectedValue(new Error("bad signature")),
      getCode: vi.fn().mockResolvedValue("0x6001"),
    })
    const service = serviceWith(clients)
    const err = await service.bundle(signupOp(), OP_HASH, { wait: false }).catch((e) => e)
    expect(err).toBeInstanceOf(HttpError)
    expect(err.status).toBe(502)
  })

  it("status derives {deployed, registered} from chain reads only", async () => {
    const clients = fakeClients({
      getCode: vi.fn().mockResolvedValue("0x6001"),
      readContract: vi.fn().mockResolvedValue(SENDER),
    })
    const service = serviceWith(clients)
    expect(await service.status(SENDER, NAME_HASH)).toEqual({ deployed: true, registered: true })

    const other = fakeClients({
      getCode: vi.fn().mockResolvedValue("0x"),
      readContract: vi.fn().mockResolvedValue(`0x${"00".repeat(20)}`),
    })
    expect(await serviceWith(other).status(SENDER, NAME_HASH)).toEqual({
      deployed: false,
      registered: false,
    })
  })

  it("reports deployTxKnown from the submitter's RPC when a deployTx is queried", async () => {
    const known = fakeClients({ getTransaction: vi.fn().mockResolvedValue({ hash: TX_HASH }) })
    expect(await serviceWith(known).status(SENDER, NAME_HASH, TX_HASH)).toMatchObject({ deployTxKnown: true })

    const dropped = fakeClients({
      getTransaction: vi.fn().mockRejectedValue(new TransactionNotFoundError({ hash: TX_HASH })),
    })
    expect(await serviceWith(dropped).status(SENDER, NAME_HASH, TX_HASH)).toMatchObject({ deployTxKnown: false })

    // An ambiguous RPC error stays "known" so the client never re-POSTs over a possibly-live tx.
    const blip = fakeClients({ getTransaction: vi.fn().mockRejectedValue(new Error("429 rate limited")) })
    expect(await serviceWith(blip).status(SENDER, NAME_HASH, TX_HASH)).toMatchObject({ deployTxKnown: true })
  })

  it("omits deployTxKnown (and skips the tx probe) when no deployTx is queried", async () => {
    const clients = fakeClients()
    const out = await serviceWith(clients).status(SENDER, NAME_HASH)
    expect(out).not.toHaveProperty("deployTxKnown")
    expect(clients.publicClient.getTransaction).not.toHaveBeenCalled()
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
