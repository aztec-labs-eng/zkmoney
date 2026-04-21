/**
 * Unit tests for createWithdrawWorker (src/jobWorkers.ts).
 *
 * Happy path is already exercised indirectly by recoverIncompleteJobs.test.ts.
 * This file isolates the error-translation contract that a prior
 * `AlreadyConsumedError` from L1Withdrawer becomes a soft success (no txHash),
 * while every other error must rethrow.
 */

import { describe, it, expect, vi } from "vitest"
import type { Address, Hex } from "viem"

import { createWithdrawWorker } from "../src/jobWorkers.js"
import { AlreadyConsumedError } from "../src/L1Withdrawer.js"
import type { WithdrawJobParams } from "../src/JobQueue.js"
import type { BridgeService } from "../src/BridgeService.js"

const VALID_RECIPIENT = ("0x" + "ab".repeat(20)) as Address
const VALID_L2_TX_HASH = ("0x" + "cd".repeat(32)) as Hex

function makeParams(overrides: Partial<WithdrawJobParams> = {}): WithdrawJobParams {
  return {
    blockNumber: 100,
    amount: "1000000000000000000",
    recipient: VALID_RECIPIENT,
    l2TxHash: VALID_L2_TX_HASH,
    ...overrides,
  }
}

describe("createWithdrawWorker", () => {
  it("returns recipient, amount and txHash on success, converting amount to bigint", async () => {
    const withdrawFromL1 = vi.fn().mockResolvedValue("0xl1hash")
    const bridgeService = { withdrawFromL1 } as unknown as BridgeService
    const params = makeParams()

    const worker = createWithdrawWorker(params, bridgeService)
    const result = await worker()

    expect(result).toEqual({
      recipient: VALID_RECIPIENT,
      amount: "1000000000000000000",
      txHash: "0xl1hash",
    })
    expect(withdrawFromL1).toHaveBeenCalledTimes(1)
    expect(withdrawFromL1).toHaveBeenCalledWith({
      blockNumber: 100,
      amount: 1000000000000000000n, // string → bigint
      recipient: VALID_RECIPIENT,
      l2TxHash: VALID_L2_TX_HASH,
    })
  })

  it("treats AlreadyConsumedError as soft success with undefined txHash", async () => {
    // Prior attempt already consumed the message — user's funds arrived on L1
    // but the tx hash couldn't be recovered from logs. Worker must mark the
    // job done without surfacing failure to the mobile client.
    const withdrawFromL1 = vi
      .fn()
      .mockRejectedValue(new AlreadyConsumedError("already consumed"))
    const bridgeService = { withdrawFromL1 } as unknown as BridgeService
    const params = makeParams()

    const worker = createWithdrawWorker(params, bridgeService)
    const result = await worker()

    expect(result).toEqual({
      recipient: VALID_RECIPIENT,
      amount: "1000000000000000000",
      txHash: undefined,
    })
  })

  it("rethrows any non-AlreadyConsumedError unchanged", async () => {
    const underlying = new Error("RPC connection refused")
    const withdrawFromL1 = vi.fn().mockRejectedValue(underlying)
    const bridgeService = { withdrawFromL1 } as unknown as BridgeService

    const worker = createWithdrawWorker(makeParams(), bridgeService)

    await expect(worker()).rejects.toBe(underlying)
  })

  it("rethrows non-Error rejections unchanged", async () => {
    const withdrawFromL1 = vi.fn().mockRejectedValue("string-reject")
    const bridgeService = { withdrawFromL1 } as unknown as BridgeService

    const worker = createWithdrawWorker(makeParams(), bridgeService)

    await expect(worker()).rejects.toBe("string-reject")
  })
})
