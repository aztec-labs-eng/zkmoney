import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { BaseAccount } from "@aztec-labs/aztec.js/account"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash } from "@aztec-labs/stdlib/tx"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"

import { TIMEOUT } from "../../../sdk/test/utils/index.js"
import { setupOxideTokenSandbox } from "../../../sdk/test/utils/oxideTokenSandbox.js"
import type { DepositSpendMetadataResolver } from "../../../sdk/src/oxide/index.js"
import type { TokenService } from "../../../sdk/src/index.js"

import { materializeDuePeriods } from "../../src/core/paymentRequest/recurringPeriods"
import {
  RecurringRequestStorage,
  type RecurringRequest,
} from "../../src/core/storages/RecurringRequestStorage"
import { RequestStorage } from "../../src/core/storages/RequestStorage"
import { TransactionStorage } from "../../src/core/storages/TransactionStorage"
import { setActiveNetworkId } from "../../src/core/activeNetworkId"
import { startRequestFulfillmentReconciler } from "../../src/xmtp/requestFulfillmentReconciler"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

/**
 * Sandbox e2e for recurring requests: B (payee) and A (payer) store the same monthly series on
 * their own devices, each derives the due periods' request ids, and A pays one period with an
 * ordinary send carrying that period's id. B's row for that period alone turns paid. No XMTP: the
 * series reaches A's store directly, as the receiver would write it.
 *
 * Needs `aztec start --local-network`; run via `pnpm test:e2e:recurring`.
 */

const AMOUNT_HUMAN = "25"
const DAY = 24 * 60 * 60 * 1000

const waitUntil = async (pred: () => Promise<boolean> | boolean, timeoutMs = 15_000) => {
  const start = Date.now()
  while (!(await pred())) {
    if (Date.now() - start > timeoutMs) return false
    await new Promise((r) => setTimeout(r, 200))
  }
  return true
}

describe("recurring request periods join on Transfer.meta (real sandbox, no XMTP)", () => {
  let alice: BaseAccount
  let bob: BaseAccount
  let tokenService: TokenService
  let resolveSpendMetadata: SpendMetadataResolver
  let resolveDepositSpendMetadata: DepositSpendMetadataResolver
  let tokenDecimals: number

  const payee = {
    series: new RecurringRequestStorage(new InMemoryStorageAdapter()),
    requests: new RequestStorage(new InMemoryStorageAdapter()),
  }
  const payer = {
    series: new RecurringRequestStorage(new InMemoryStorageAdapter()),
    requests: new RequestStorage(new InMemoryStorageAdapter()),
  }
  let transactions: TransactionStorage
  let stopReconciler: () => void

  beforeAll(async () => {
    const sandbox = await setupOxideTokenSandbox({ initialFundHuman: "100" })
    tokenService = sandbox.tokenService
    resolveSpendMetadata = sandbox.resolveSpendMetadata
    resolveDepositSpendMetadata = sandbox.resolveDepositSpendMetadata
    alice = sandbox.accounts[0]!
    bob = sandbox.accounts[1]!
    tokenDecimals = (await tokenService.fetchTokenInformation()).decimals

    setActiveNetworkId("aztec-sandbox-e2e")
    transactions = TransactionStorage.get(new InMemoryStorageAdapter())
    stopReconciler = startRequestFulfillmentReconciler(payee.requests, transactions)
  }, TIMEOUT)

  afterAll(() => {
    stopReconciler?.()
    setActiveNetworkId(undefined)
  })

  async function pay(requestId: string) {
    const transfer = await tokenService.sendToken(bob.getAddress(), AMOUNT_HUMAN, {
      userAccount: alice,
      resolveSpendMetadata,
      resolveDepositSpendMetadata,
      requestId,
    })
    const result = await transfer.txPromise
    if (result.receipt.blockNumber === undefined) throw new Error("transfer not mined")
    return {
      txHash: TxHash.fromString(result.txHash),
      blockNumber: Number(result.receipt.blockNumber),
    }
  }

  /** B's receive pipeline: verify the transfer on chain, then ingest it as the scanner would. */
  async function verifyAndIngest(sent: { txHash: TxHash; blockNumber: number }) {
    const verified = await tokenService.verifyTransferClaims({
      sender: alice.getAddress(),
      recipient: bob.getAddress(),
      amount: AMOUNT_HUMAN,
      blockNumber: sent.blockNumber,
      txHash: sent.txHash,
      recipientAccount: bob,
    })
    if (!verified.ok) throw new Error("transfer did not verify")
    await transactions.addIncomingTokenTransaction({
      txHash: sent.txHash.toString(),
      from: "alice",
      senderL2Address: verified.event.from.toString(),
      to: "bob",
      token: {
        address: tokenService.tokenAddress.toString(),
        name: "DAI",
        symbol: "DAI",
        decimals: tokenDecimals,
        logo: "",
        amount: Number(AMOUNT_HUMAN),
        price: 0,
      },
      timestamp: Date.now(),
      blockNumber: sent.blockNumber,
      requestId: verified.event.requestId,
      amountAtomic: verified.event.amount.toString(),
    })
    return verified.event.requestId
  }

  it(
    "pays one period by its derived id and leaves the other period unpaid",
    async () => {
      const now = Date.now()
      const series: RecurringRequest = {
        id: Fr.random().toString(),
        direction: "outgoing",
        contactTag: "alice",
        amount: Number(AMOUNT_HUMAN),
        asset: "DAI",
        amountAtomic: (await tokenService.parseAmount(AMOUNT_HUMAN)).toString(),
        tokenDecimals,
        tokenAddress: tokenService.tokenAddress.toString(),
        networkId: "aztec-sandbox-e2e",
        interval: { unit: "week", every: 1 },
        startAt: now - 8 * DAY,
        status: "pending",
        createdAt: now - 8 * DAY,
      }
      await payee.series.addIfAbsent(series)
      await payer.series.addIfAbsent({ ...series, direction: "incoming", contactTag: "bob" })
      await payer.series.applyStatus(series.id, "active")
      await materializeDuePeriods(payee.series, payee.requests, now)
      const owed = await materializeDuePeriods(payer.series, payer.requests, now)
      expect(owed.map((r) => r.periodIndex)).toEqual([0, 1])
      const requested = (await payee.requests.list()).map((r) => r.id)
      expect(owed.map((r) => r.id)).toEqual(requested)

      const second = owed[1]!
      const decodedId = await verifyAndIngest(await pay(second.id))
      expect(decodedId).toBe(second.id.toLowerCase())

      expect(
        await waitUntil(
          async () => (await payee.requests.findById(second.id))?.status === "fulfilled",
        ),
      ).toBe(true)
      expect((await payee.requests.findById(owed[0]!.id))?.status).toBe("pending")
    },
    TIMEOUT,
  )
})
