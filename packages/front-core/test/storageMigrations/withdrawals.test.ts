// @vitest-environment node
/**
 * Withdrawals as a version 1 store saved them, some paid to an L1 escrow, read by this build at
 * open: an escrow has run by now, so its burn reads as what the escrow did.
 */
import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "../../src/core/services/bridge/types"
import { swapWithdrawalAmounts } from "../../src/core/services/bridge/withdrawalAmounts"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { encodeRecord } from "../../src/engine/store/persistentStore"
import { createWithdrawals } from "../../src/engine/withdrawals/withdrawals"
import { KEY_WITHDRAWALS } from "../../src/storageMigrations/withdrawals"
import base from "../fixtures/savingsStore.base.json"

const VERSION_KEY = "acct/meta/withdrawals"
const hash = (byte: string) => `0x${byte.repeat(32)}` as const
const address = (byte: string) => `0x${byte.repeat(20)}` as const
const ESCROW = address("e5")
const EXECUTOR = address("e0")
const RECIPIENT = address("b0")
const E18 = 10n ** 18n

/** A mined 100.25 DAI burn, with the fields every build writes. */
const burn = (over: object) => ({
  localId: "wdraw_a",
  networkId: "0xnet",
  version: 2,
  recipient: RECIPIENT,
  recipientProvenance: "saved-recipient",
  amount: "100.25",
  rawAmount: ((10_025n * E18) / 100n).toString(),
  relayerTip: (E18 / 10n).toString(),
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  startTime: 1_000,
  l2TxHash: hash("2a"),
  blockNumber: 7,
  withdrawalId: hash("1d"),
  deployment: { portal: address("70"), l2Token: hash("0b"), executor: address("ec") },
  ...over,
})

/** The burn of a swap to 94 USDC and 0.0016 ETH, released to its escrow. */
const swap = (over: object = {}) =>
  burn({
    phase: "swapping",
    phaseEnteredAt: 5_000,
    l1TxHash: hash("a1"),
    receivedAmount: ((10_015n * E18) / 100n).toString(),
    swapOutput: "USDC",
    swapEscrow: ESCROW,
    swapEscrowFactory: address("fa"),
    swapEscrowLayout: "v2",
    swapNonce: hash("77"),
    swapRecoveryCommitment: hash("5c"),
    swapRelayerTip: ((15n * E18) / 100n).toString(),
    swapDaiForGas: (5n * E18).toString(),
    swapMinEthForGas: "1",
    swapEstimatedOut: "94000000",
    swapEstimatedGasOut: ((16n * E18) / 10_000n).toString(),
    swapOutputDecimals: 6,
    ...over,
  })

/** What every build saves of a bridge-out to Base. */
const BRIDGE_OUT = {
  provider: "across",
  chainId: 8453,
  chainName: "Base",
  minReceived: "99000000",
  acrossFee: "50000",
  nonce: hash("77"),
  relayerTip: (E18 / 10n).toString(),
}

/** A bridge-out of USDC, whose escrow deposits it. */
const bridge = (over: object = {}) =>
  burn({
    phase: "bridging",
    phaseEnteredAt: 5_000,
    swapOutput: "USDC",
    swapOutputDecimals: 6,
    swapEscrow: ESCROW,
    swapEscrowFactory: address("fa"),
    swapExecuteTxHash: hash("e1"),
    bridgeOut: { ...BRIDGE_OUT, recoveryCommitment: hash("5c") },
    ...over,
  })

const open = (entries: Record<string, string>) => {
  const backend = memoryBackend(new Map(Object.entries(entries)))
  return {
    backend,
    store: createWithdrawals({ db: openDatabase(backend), now: () => 9_000 }),
  }
}

/** `record` as this build reads it from a version 1 store. */
async function upgraded(record: object): Promise<WithdrawalRecord> {
  const { store } = open({
    [VERSION_KEY]: "1",
    "acct/withdrawals/wdraw_a": encodeRecord(record),
  })
  return (await store.get("wdraw_a"))!
}

describe("a version 1 store's withdrawals", () => {
  it("reads a swap in flight at its escrow as done, with the payout its escrow made", async () => {
    const record = await upgraded(swap())
    expect(record).toMatchObject({
      phase: "done",
      endTime: 5_000,
      l1TxHash: hash("a1"),
      swapOutput: "USDC",
      stablecoinPayout: { output: "USDC", minOut: "0", estimatedOut: "94000000" },
    })
    expect(record).not.toHaveProperty("swapEscrow")
    // The DAI the escrow was released is no amount of the payout's USDC.
    const amounts = swapWithdrawalAmounts(record)
    expect(amounts?.estimate?.outDisplay).toBe("94")
    expect(amounts?.gas).toMatchObject({ daiDisplay: "5", ethOutDisplay: "0.0016" })
  })

  it.each([
    {
      name: "waiting for its proof",
      over: { phase: "awaiting_proven", phaseEnteredAt: undefined },
    },
    { name: "waiting for its recovery", over: { phase: "recoverable", phaseEnteredAt: 1_000 } },
  ])("reads a swap $name as done, dated at its last known time", async ({ over }) => {
    expect(await upgraded(swap(over))).toMatchObject({ phase: "done", endTime: 1_000 })
  })

  it("names the transaction that ran the escrow of a settled swap, not its release", async () => {
    const settled = { phase: "done", endTime: 6_000, swapExecuteTxHash: hash("e1") }
    const ether = { swapOutput: "ETH", swapDaiForGas: undefined, swapEstimatedGasOut: undefined }
    const record = await upgraded(swap({ ...settled, ...ether }))
    expect(record).toMatchObject({ phase: "done", endTime: 6_000, l1TxHash: hash("e1") })
    expect(record.stablecoinPayout).toBeUndefined()
  })

  it.each([
    { phase: "failed", endTime: 6_000 },
    { phase: "recovered", endTime: 6_000 },
    { phase: "submitting", l2TxHash: undefined },
    { phase: "submitting" },
  ])("keeps a swap that is $phase in its phase", async (over) => {
    const record = await upgraded(swap(over))
    expect([record.phase, record.endTime]).toEqual([over.phase, over.endTime])
  })

  it("reads a bridge-out in flight as done, paid and refunded through its escrow", async () => {
    expect(await upgraded(bridge())).toMatchObject({
      phase: "done",
      endTime: 5_000,
      l1TxHash: hash("e1"),
      bridgeOut: { chainId: 8453, minReceived: "99000000", executor: ESCROW, refundTo: ESCROW },
    })
  })

  it("leaves the tracker a bridge-out that may never have landed, as a plain withdrawal", async () => {
    const record = await upgraded(bridge({ phase: "submitting", swapExecuteTxHash: undefined }))
    expect(record).toMatchObject({ phase: "submitting", recipient: RECIPIENT })
    // No Across deposit is read off the release that paid its escrow.
    expect(record).not.toHaveProperty("bridgeOut")
  })

  it("reads a Savings move's burn to its Sky escrow as a move's, still in its phase", async () => {
    const entries: Record<string, string> = base.databases.current
    expect(entries[VERSION_KEY]).toBe("1")
    const { store } = open(entries)
    expect(await store.get(base.cases.burned.withdrawalLocalId)).toMatchObject({
      phase: "finalizing_l1",
      toEscrow: true,
      vaultMove: { nonce: base.cases.burned.nonce },
    })
  })

  it("leaves every record that paid no escrow byte for byte", async () => {
    const records = {
      plain: burn({ phase: "finalizing_l1", phaseEnteredAt: 5_000 }),
      move: burn({ phase: "l2_mined", vaultMove: { holdingId: "fea-vault", nonce: hash("77") } }),
      bridge: burn({
        phase: "bridging",
        phaseEnteredAt: 5_000,
        swapOutput: "USDC",
        swapOutputDecimals: 6,
        bridgeOut: { ...BRIDGE_OUT, executor: EXECUTOR, refundTo: RECIPIENT },
      }),
      swap: burn({
        phase: "finalizing_l1",
        swapOutput: "ETH",
        swapRelayerTip: "5",
        executorSwap: { executor: EXECUTOR, nonce: hash("77"), minOut: "1", wethAdapter: EXECUTOR },
      }),
      payout: burn({
        phase: "done",
        endTime: 6_000,
        receivedAmount: "94000000",
        stablecoinPayout: { executor: EXECUTOR, output: "USDC", minOut: "1", nonce: hash("77") },
      }),
    }
    const saved = Object.fromEntries(
      Object.entries(records).map(([localId, record]) => [
        `acct/withdrawals/${localId}`,
        encodeRecord({ ...record, localId }),
      ]),
    )
    const { backend, store } = open({ ...saved, [VERSION_KEY]: "1" })
    await store.ready
    const kept = Object.fromEntries(Object.keys(saved).map((k) => [k, backend.entries.get(k)]))
    expect(kept).toEqual(saved)
    expect(backend.entries.get(VERSION_KEY)).toBe("2")
  })

  it("reads an escrow's burn from the legacy blob the same way", async () => {
    const { store } = open({ [KEY_WITHDRAWALS]: JSON.stringify({ wdraw_a: swap() }) })
    expect(await store.get("wdraw_a")).toEqual(await upgraded(swap()))
  })

  it("refuses a version it does not know, leaving its records as they are", async () => {
    const saved = { [VERSION_KEY]: "3", "acct/withdrawals/wdraw_a": encodeRecord(swap()) }
    const { backend, store } = open(saved)
    await expect(store.ready).rejects.toMatchObject({ code: "invariant" })
    expect(Object.fromEntries(backend.entries)).toEqual(saved)
  })
})
