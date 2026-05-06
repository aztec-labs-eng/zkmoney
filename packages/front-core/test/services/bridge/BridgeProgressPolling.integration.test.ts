// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { Address, Hash, Hex } from "viem"

import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"
import { DepositStorage } from "../../../src/core/services/deposits/DepositStorage"
import { DepositTrackingService } from "../../../src/core/services/deposits/DepositTrackingService"
import { WithdrawalStorage } from "../../../src/core/services/bridge/WithdrawalStorage"
import { WithdrawalTrackingService } from "../../../src/core/services/bridge/WithdrawalTrackingService"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"

const DEPOSIT_ADDRESS = "0xDe00000000000000000000000000000000000001" as Address
const FUNDER_ADDRESS = "0xF000000000000000000000000000000000000001" as Address
const RECIPIENT_ADDRESS = "0xAbCdEf1234567890AbCdEf1234567890AbCdEf12" as Address

const ZERO_TX_HASH = ("0x" + "00".repeat(32)) as Hash
const FUNDING_TX_HASH = ("0x" + "11".repeat(32)) as Hash
const SWEEP_TX_HASH = ("0x" + "22".repeat(32)) as Hash
const CLAIM_TX_HASH = "0x" + "33".repeat(32)
const L2_TX_HASH = ("0x" + "44".repeat(32)) as Hash
const L1_WITHDRAW_TX_HASH = ("0x" + "55".repeat(32)) as Hex

type DepositStatusResponse = Record<string, unknown>
type WithdrawStatusResponse = Record<string, unknown>

interface BridgeProgressServerOptions {
  depositStatuses?: DepositStatusResponse[]
  withdrawStatuses?: WithdrawStatusResponse[]
}

interface BridgeProgressServer {
  baseUrl: string
  server: Server
  postedWithdrawBodies: unknown[]
  getWithdrawPollCount(): number
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" })
  res.end(JSON.stringify(body))
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let raw = ""
    req.setEncoding("utf8")
    req.on("data", (chunk) => {
      raw += chunk
    })
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : undefined)
      } catch (err) {
        reject(err)
      }
    })
    req.on("error", reject)
  })
}

async function startBridgeProgressServer(
  options: BridgeProgressServerOptions,
): Promise<BridgeProgressServer> {
  const depositStatuses = [...(options.depositStatuses ?? [])]
  const withdrawStatuses = [...(options.withdrawStatuses ?? [])]
  const postedWithdrawBodies: unknown[] = []
  let withdrawPollCount = 0

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost")

      if (req.method === "GET" && url.pathname.startsWith("/deposit-status/")) {
        const next = depositStatuses.shift()
        if (!next) {
          json(res, 500, { error: "No queued deposit status" })
          return
        }
        json(res, 200, { depositAddress: DEPOSIT_ADDRESS, ...next })
        return
      }

      if (req.method === "POST" && url.pathname === "/withdraw") {
        postedWithdrawBodies.push(await readBody(req))
        json(res, 200, { jobId: "withdraw-job-1", status: "pending" })
        return
      }

      if (req.method === "GET" && url.pathname === "/withdraw/withdraw-job-1") {
        withdrawPollCount++
        const next = withdrawStatuses.shift()
        if (!next) {
          json(res, 500, { error: "No queued withdraw status" })
          return
        }
        json(res, 200, { jobId: "withdraw-job-1", ...next })
        return
      }

      json(res, 404, { error: "not found" })
    } catch (err) {
      json(res, 500, { error: err instanceof Error ? err.message : String(err) })
    }
  })

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve)
  })

  const address = server.address()
  if (!address || typeof address === "string") {
    throw new Error("Expected HTTP server to listen on a TCP port")
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    server,
    postedWithdrawBodies,
    getWithdrawPollCount: () => withdrawPollCount,
  }
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()))
  })
}

async function waitFor(assertion: () => void, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown

  while (Date.now() < deadline) {
    try {
      assertion()
      return
    } catch (err) {
      lastError = err
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }

  if (lastError) throw lastError
  assertion()
}

describe("bridge progress polling integration", () => {
  beforeEach(() => {
    resetSingleton(DepositStorage as unknown as { instance: DepositStorage | null })
    resetSingleton(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null })
    DepositTrackingService.reset()
    WithdrawalTrackingService.reset()
  })

  afterEach(() => {
    DepositTrackingService.reset()
    WithdrawalTrackingService.reset()
    resetSingleton(DepositStorage as unknown as { instance: DepositStorage | null })
    resetSingleton(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null })
  })

  it("tracks stealth deposit progress through the mobile deposit-status API shape", async () => {
    const bridgeServer = await startBridgeProgressServer({
      depositStatuses: [
        { phase: "detecting" },
        {
          phase: "detecting",
          fundingTxHash: FUNDING_TX_HASH,
          fundingFromAddress: FUNDER_ADDRESS,
          fundingAmount: "25000000",
        },
        {
          phase: "sweeping",
          jobId: "sweep-job-1",
          fundingTxHash: FUNDING_TX_HASH,
          fundingFromAddress: FUNDER_ADDRESS,
          fundingAmount: "25000000",
        },
        {
          phase: "claiming",
          jobId: "sweep-job-1",
          sweepTxHash: SWEEP_TX_HASH,
          fundingTxHash: FUNDING_TX_HASH,
          fundingFromAddress: FUNDER_ADDRESS,
          fundingAmount: "25000000",
        },
        {
          phase: "done",
          jobId: "sweep-job-1",
          sweepTxHash: SWEEP_TX_HASH,
          claimTxHash: CLAIM_TX_HASH,
          fundingTxHash: FUNDING_TX_HASH,
          fundingFromAddress: FUNDER_ADDRESS,
          fundingAmount: "25000000",
        },
      ],
    })

    try {
      const storage = DepositStorage.get(new InMemoryStorageAdapter())
      await storage.upsert(
        DEPOSIT_ADDRESS,
        { phase: "awaiting_funds" },
        {
          l1TxHash: ZERO_TX_HASH,
          l1ChainId: 11155111,
          amount: "",
          tokenSymbol: "USDC",
          walletAddress: "unknown",
          startTime: Date.now(),
          walletName: "External Wallet",
        },
      )

      const tracker = DepositTrackingService.get({
        store: storage,
        gatewayUrl: bridgeServer.baseUrl,
        tokenDecimals: 6,
      }) as unknown as { tick(depositAddress: Address): Promise<void> }

      await tracker.tick(DEPOSIT_ADDRESS)
      expect(storage.get(DEPOSIT_ADDRESS)).toEqual(expect.objectContaining({ phase: "awaiting_funds" }))
      expect(storage.get(DEPOSIT_ADDRESS)).not.toHaveProperty("fundingTxHash")

      await tracker.tick(DEPOSIT_ADDRESS)
      expect(storage.get(DEPOSIT_ADDRESS)).toEqual(
        expect.objectContaining({
          phase: "detecting",
          fundingTxHash: FUNDING_TX_HASH,
          l1TxHash: FUNDING_TX_HASH,
          fundingFromAddress: FUNDER_ADDRESS,
          walletAddress: FUNDER_ADDRESS,
          fundingAmount: "25000000",
          amount: "25",
        }),
      )

      await tracker.tick(DEPOSIT_ADDRESS)
      expect(storage.get(DEPOSIT_ADDRESS)).toEqual(
        expect.objectContaining({ phase: "sweeping", jobId: "sweep-job-1" }),
      )

      await tracker.tick(DEPOSIT_ADDRESS)
      expect(storage.get(DEPOSIT_ADDRESS)).toEqual(
        expect.objectContaining({ phase: "claiming", sweepTxHash: SWEEP_TX_HASH }),
      )

      await tracker.tick(DEPOSIT_ADDRESS)
      expect(storage.get(DEPOSIT_ADDRESS)).toEqual(
        expect.objectContaining({
          phase: "done",
          sweepTxHash: SWEEP_TX_HASH,
          claimTxHash: CLAIM_TX_HASH,
          endTime: expect.any(Number),
        }),
      )
    } finally {
      await closeServer(bridgeServer.server)
    }
  })

  it("submits and polls withdrawal progress through the mobile withdraw API shape", async () => {
    const bridgeServer = await startBridgeProgressServer({
      withdrawStatuses: [
        { status: "pending" },
        { status: "running" },
        {
          status: "done",
          result: {
            recipient: RECIPIENT_ADDRESS,
            amount: "125000000",
            txHash: L1_WITHDRAW_TX_HASH,
          },
        },
      ],
    })

    try {
      const storage = WithdrawalStorage.get(new InMemoryStorageAdapter())
      await storage.create({
        localId: "withdrawal-1",
        recipient: RECIPIENT_ADDRESS,
        recipientProvenance: "saved-recipient",
        amount: "125",
        tokenSymbol: "USDC",
        phase: "submitting",
        startTime: Date.now(),
        walletProvider: "unknown",
      })
      const mined = await storage.markMined("withdrawal-1", L2_TX_HASH, 123, "125000000")

      const tracker = WithdrawalTrackingService.get({
        store: storage,
        relayerUrl: bridgeServer.baseUrl,
      }) as unknown as {
        submit(record: WithdrawalRecord): Promise<void>
        tick(l2TxHash: string): Promise<void>
      }

      await tracker.submit(mined)
      await waitFor(() => expect(bridgeServer.getWithdrawPollCount()).toBe(1))

      expect(bridgeServer.postedWithdrawBodies).toEqual([
        {
          blockNumber: 123,
          amount: "125000000",
          recipient: RECIPIENT_ADDRESS,
          l2TxHash: L2_TX_HASH,
        },
      ])
      expect(storage.getByL2TxHash(L2_TX_HASH)).toEqual(
        expect.objectContaining({
          phase: "awaiting_proven",
          jobId: "withdraw-job-1",
        }),
      )

      await tracker.tick(L2_TX_HASH)
      expect(storage.getByL2TxHash(L2_TX_HASH)).toEqual(
        expect.objectContaining({ phase: "finalizing_l1" }),
      )

      await tracker.tick(L2_TX_HASH)
      expect(storage.getByL2TxHash(L2_TX_HASH)).toEqual(
        expect.objectContaining({
          phase: "done",
          l1TxHash: L1_WITHDRAW_TX_HASH,
          endTime: expect.any(Number),
        }),
      )
    } finally {
      await closeServer(bridgeServer.server)
    }
  })
})
