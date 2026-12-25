/**
 * An L1 that holds release txs, under the sdk's own reader: a test's releases are found by their logs
 * and priced by their receipts as on L1. What the portal and a block's header say is answered beside
 * it. `stablecoinWithdrawalRecovery.sandbox.test.ts` holds its answers to a node's over a real release.
 */
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import {
  createPublicClient,
  custom,
  numberToHex,
  parseEventLogs,
  type Address,
  type Hex,
} from "viem"
import { L1WithdrawalFinalizationReader } from "../../src/oxide/withdrawal/withdrawalFinalization.js"
import { getLogs, getReceipt, type HeldLog, type LogFilter } from "./memoryLogs.js"
import { DAI, PORTAL, type Logged } from "./releaseReceipts.js"

export interface ReleaseTx {
  txHash: Hex
  block: bigint
  logs: Logged[]
}

/** The time (s) of a block, so a later one is later. */
export const blockSeconds = (block: bigint) => 1_700_000_000 + Number(block) * 12

/** The first block at or after a time (ms). */
export const blockAt = (ms: number) => BigInt(Math.ceil((ms / 1_000 - blockSeconds(0n)) / 12))

/** `txs`, in chain order, on an L1 whose portal holds `asset`. */
export function l1Releases(
  txs: ReleaseTx[],
  config: { portal?: Hex; asset?: Address; maxLookbackBlocks?: bigint } = {},
) {
  const { portal = PORTAL, asset = DAI, maxLookbackBlocks } = config
  const l1 = {
    txs,
    /** The reads that fail, and the txs whose receipt does. */
    down: new Set<string>(),
    /** The reads it was asked, in order. */
    calls: [] as string[],
  }
  const held = () =>
    l1.txs.flatMap(({ txHash, block, logs }) =>
      logs.map((log) => ({ ...log, blockNumber: block, transactionHash: txHash } as HeldLog)),
    )
  const head = () => l1.txs.reduce((last, { block }) => (block > last ? block : last), 0n)
  const asked = (read: string) => {
    l1.calls.push(read)
    if (l1.down.has(read)) throw new Error("rpc down")
  }
  const request = async ({ method, params }: { method: string; params?: unknown }) => {
    asked(method)
    const [first] = (params ?? []) as [never]
    if (l1.down.has(first)) throw new Error("rpc down")
    if (method === "eth_blockNumber") return numberToHex(head())
    if (method === "eth_getLogs") return getLogs(held(), first as LogFilter)
    if (method === "eth_getTransactionReceipt") return getReceipt(held(), first)
    throw new Error(`unexpected ${method}`)
  }
  // Its head is never cached: a test moves it between two reads.
  const transport = custom({ request }, { retryCount: 0 })
  const client = createPublicClient({ transport, cacheTime: 0 })

  const isSpent = async (id: Hex) => {
    asked("isSpent")
    const logs = held() as never
    return parseEventLogs({ abi: OxidePortalAbi, eventName: "WithdrawalOrRefund", logs }).some(
      ({ args }) => args.nullifier === id,
    )
  }
  const reader = new L1WithdrawalFinalizationReader(client, { portal, maxLookbackBlocks })
  return Object.assign(l1, {
    reader: Object.assign(reader, {
      isSpent,
      spentMany: (ids: readonly Hex[]) =>
        Promise.all(
          ids.map(async (id) => ({ status: "success", result: await isSpent(id) } as const)),
        ),
      asset: async () => {
        asked("asset")
        return asset
      },
      blockTimeMs: async (block: bigint) =>
        l1.down.has("blockTimeMs") || block > head() ? undefined : blockSeconds(block) * 1_000,
    }),
  })
}
