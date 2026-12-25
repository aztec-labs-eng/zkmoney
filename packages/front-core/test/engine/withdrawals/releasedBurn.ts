/**
 * A burn's withdrawal and the L1 that releases it, for the tests of what the tracker makes of its
 * releases and, in wallet-features through a relative import, of what is read of them later.
 */
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { MAINNET_WETH } from "@obsidion/app-client/executors/stablecoin_withdrawal_quote.js"
import { StablecoinWithdrawalRoute } from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import { encodeEventTopics, getAddress, numberToHex, parseAbi, type Address, type Hex } from "viem"
import { expect } from "vitest"
import {
  blockAt,
  blockSeconds,
  l1Releases,
  type ReleaseTx,
} from "../../../../sdk/test/utils/l1Releases.js"
import {
  addressOf,
  DAI,
  EXECUTED,
  EXECUTOR,
  FEE,
  paid,
  PAYOUT,
  PORTAL,
  RECIPIENT,
  recovered,
  RELAYER,
  releaseOf,
  requestFor,
  TIP,
  tipTo,
  transfer,
} from "../../../../sdk/test/utils/releaseReceipts.js"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import {
  withdrawalRecord,
  type WithdrawalBurnFields,
} from "../../../src/engine/withdrawals/withdrawalRecord"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  withdrawalStepper,
  type TrackerRails,
  type WithdrawalTrackerNode,
} from "../../../src/engine/withdrawals/withdrawalTracker"

export const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
export const [BURN, ID_1, ID_2] = ["11", "1d", "2d"].map(hash)
export const [TX_1, TX_2] = ["4e", "5e"].map(hash)
export const BLOCK = 100n
export const LATER = BLOCK + 7n
/** A look-back that reaches a burn's releases while no later block is far past them. */
export const LOOKBACK = 20n
export const SENT_AT = blockSeconds(BLOCK - 10n) * 1_000
export const DAY_MS = 24 * 60 * 60 * 1_000
export const SUBSIDY = addressOf("5b")
export const TARGET = addressOf("c3")
const WETH = parseAbi(["event Withdrawal(address indexed src, uint256 wad)"])

/** What a recovery gets: it pays no tip. */
const RECOVERED = EXECUTED - FEE

export const usual = [paid, tipTo(RELAYER)]
export const release = (txHash: Hex, block: bigint, ...logs: ReleaseTx["logs"][]): ReleaseTx => ({
  txHash,
  block,
  logs: logs.flat(),
})
/** WETH the executor turned into ETH. */
export const unwrapped = (wei: bigint) => ({
  address: getAddress(MAINNET_WETH.toString()),
  topics: encodeEventTopics({
    abi: WETH,
    eventName: "Withdrawal",
    args: { src: EXECUTOR },
  }) as ReleaseTx["logs"][number]["topics"],
  data: numberToHex(wei, { size: 32 }),
})
/** A DAI payout that asks for gas too, as its record holds it and as its burn signed it. */
export const gasShare = {
  payout: { output: "DAI", minOut: "0", daiForGas: "5", nonce: hash("0c") },
  request: requestFor(StablecoinWithdrawalRoute.DAI),
} as const
export const recovery = (id: Hex, amount = RECOVERED, fee?: ReleaseTx["logs"]) => [
  ...releaseOf(id, [transfer(EXECUTOR, TARGET, amount)], { fee }),
  recovered(id, TARGET, amount),
]
export const placedIn = (txHash: Hex) => ({ l1TxHash: txHash, releasedIn: expect.anything() })
export const paidIn = (txHash: Hex) => ({
  kind: "paid",
  beneficiary: RECIPIENT,
  payout: PAYOUT.toString(),
  ...placedIn(txHash),
})
export const recoveredIn = (txHash: Hex, amount = RECOVERED) => ({
  kind: "recovered",
  beneficiary: TARGET,
  payout: amount.toString(),
  ...placedIn(txHash),
})

export const outcomes = (record: WithdrawalRecord) => record.messages.map((m) => m.outcome)

/** A burn of `ids` that L1 released in `txs`, waiting for the wallet to see it. */
export async function burnOf(
  ids: readonly Hex[],
  txs: ReleaseTx[],
  {
    asset,
    maxLookbackBlocks,
    ...fields
  }: Partial<WithdrawalBurnFields> & { asset?: Address; maxLookbackBlocks?: bigint } = {},
  request: Hex | null = requestFor(),
) {
  const backend = memoryBackend()
  const l1 = l1Releases(txs, { asset, maxLookbackBlocks })
  const clock = { now: SENT_AT + DAY_MS }
  const now = () => clock.now
  const rails: TrackerRails = {
    deployment: { portal: PORTAL, l2Token: hash("0b") },
    finalizationReader: l1.reader,
    dai: DAI,
    executorSubsidy: async () => {
      if (l1.down.has("subsidy")) throw new Error("rpc down")
      return SUBSIDY
    },
    l1BlockAt: async (ms) => blockAt(ms),
  }
  /** The wallet as it opens on what the backend holds. */
  const open = async () => {
    const db = openDatabase(backend)
    const store = createWithdrawals({ db, now })
    await store.all()
    const node = {
      getTxReceipt: async () => ({ status: TxStatus.PROVEN }),
    } as unknown as WithdrawalTrackerNode
    const live = memoryStore<ReadonlySet<string>>(new Set()).readonly
    return {
      db,
      store,
      pass: withdrawalStepper(store, { ...rails, db, node, live }, now),
      record: async () => (await store.get("w1"))!,
    }
  }
  const wallet = await open()
  const record = withdrawalRecord({
    localId: "w1",
    networkId: "0xnet",
    phase: "finalizing_l1",
    l2TxHash: BURN,
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "1",
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    relayerTip: TIP.toString(),
    startTime: SENT_AT,
    deployment: { portal: PORTAL, l2Token: hash("0b"), executor: EXECUTOR },
    ...fields,
  })
  await wallet.store.create({
    ...record,
    messages: ids.map((withdrawalId) => ({
      amount: "1",
      withdrawalId,
      ...(request ? { finalizationRequest: request } : {}),
      released: false,
    })),
  })
  return { ...wallet, rails, l1, clock, backend, open }
}
