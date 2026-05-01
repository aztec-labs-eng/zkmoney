import { describe, expect, it, vi } from "vitest"
import type { Address, Hash } from "viem"

import type { DepositRecord } from "../../../src/backend/deposits/DepositStore"

const { TEST_TX_CONFIRMATIONS, TEST_TX_POLL_INTERVAL_MS, TEST_TX_RECEIPT_TIMEOUT_MS } =
  vi.hoisted(() => ({
    TEST_TX_CONFIRMATIONS: 1,
    TEST_TX_POLL_INTERVAL_MS: 4000,
    TEST_TX_RECEIPT_TIMEOUT_MS: 180_000,
  }))

vi.mock("../../../src/wallet/config", () => ({
  TX_CONFIRMATIONS: TEST_TX_CONFIRMATIONS,
  TX_POLL_INTERVAL_MS: TEST_TX_POLL_INTERVAL_MS,
  TX_RECEIPT_TIMEOUT_MS: TEST_TX_RECEIPT_TIMEOUT_MS,
}))

import {
  stallL1PendingDepositAfterReceiptFailure,
  waitForDepositL1Receipt,
} from "../../../src/backend/deposits/l1ReceiptWatcher"

const DEPOSIT_ADDRESS = "0xDe00000000000000000000000000000000000001" as Address
const FUNDER_ADDRESS = "0xF000000000000000000000000000000000000001" as Address
const L1_TX_HASH =
  "0x0000000000000000000000000000000000000000000000000000000000000001" as Hash

function deposit(overrides: Partial<DepositRecord> = {}): DepositRecord {
  return {
    depositAddress: DEPOSIT_ADDRESS,
    l1TxHash: L1_TX_HASH,
    l1ChainId: 11155111,
    amount: "25",
    tokenSymbol: "USDC",
    walletAddress: FUNDER_ADDRESS,
    phase: "l1_pending",
    startTime: 1_700_000_000_000,
    ...overrides,
  }
}

describe("l1ReceiptWatcher", () => {
  it("waits for L1 receipts with an explicit timeout", async () => {
    const receipt = { status: "success" }
    const publicClient = {
      waitForTransactionReceipt: vi.fn(async () => receipt),
    }

    await expect(waitForDepositL1Receipt(publicClient, L1_TX_HASH)).resolves.toBe(receipt)

    expect(publicClient.waitForTransactionReceipt).toHaveBeenCalledWith({
      hash: L1_TX_HASH,
      confirmations: TEST_TX_CONFIRMATIONS,
      pollingInterval: TEST_TX_POLL_INTERVAL_MS,
      timeout: TEST_TX_RECEIPT_TIMEOUT_MS,
    })
  })

  it("marks a matching l1_pending deposit stalled and starts gateway tracking", async () => {
    let current = deposit()
    const timeoutError = new Error("Timed out while waiting for transaction receipt")
    const depositStore = {
      load: vi.fn(async () => {}),
      list: vi.fn(() => [current]),
      upsert: vi.fn(async (depositAddress: Address, patch: Partial<DepositRecord>) => {
        current = { ...current, ...patch, depositAddress }
        return current
      }),
    }
    const depositTracker = {
      track: vi.fn(async () => {}),
    }

    const stalled = await stallL1PendingDepositAfterReceiptFailure({
      hash: L1_TX_HASH,
      error: timeoutError,
      depositStore,
      depositTracker,
    })

    expect(stalled).toMatchObject({
      depositAddress: DEPOSIT_ADDRESS,
      phase: "stalled",
      error: timeoutError.message,
    })
    expect(depositStore.upsert).toHaveBeenCalledWith(DEPOSIT_ADDRESS, {
      phase: "stalled",
      error: timeoutError.message,
    })
    expect(depositTracker.track).toHaveBeenCalledWith(DEPOSIT_ADDRESS, {
      l1TxHash: L1_TX_HASH,
      l1ChainId: 11155111,
      amount: "25",
      tokenSymbol: "USDC",
    })
  })
})
