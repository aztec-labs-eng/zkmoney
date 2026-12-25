/**
 * An L1 that holds release txs, read by the sdk's own reader, so a test's releases are found by
 * their logs and priced by their receipts as on L1.
 */
import { L1WithdrawalFinalizationReader } from "@obsidion/sdk"
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  multicall3Abi,
  numberToHex,
  parseEventLogs,
  TransactionReceiptNotFoundError,
  type Address,
  type Hex,
} from "viem"
import { getLogs, type HeldLog, type LogFilter } from "../../../../sdk/test/utils/memoryLogs.js"
import { DAI, PORTAL, type Logged } from "../../../../sdk/test/utils/releaseReceipts.js"

export interface ReleaseTx {
  txHash: Hex
  block: bigint
  logs: Logged[]
}

/** The time (s) of a block, so a later one is later. */
export const blockSeconds = (block: bigint) => 1_700_000_000 + Number(block) * 12

/** `txs` on an L1 whose portal holds `asset`. */
export function l1Releases(txs: ReleaseTx[], asset: Address = DAI) {
  const l1 = {
    /** The txs it holds, in order. */
    txs,
    /** RPC methods that fail. */
    down: new Set<string>(),
    /** The RPC calls it answered, by method. */
    calls: [] as string[],
  }
  const held = () =>
    l1.txs.flatMap(({ txHash, block, logs }) =>
      logs.map((log) => ({ ...log, blockNumber: block, transactionHash: txHash } as HeldLog)),
    )
  const placed = () =>
    held().map((log, i, all) => ({
      ...log,
      blockNumber: numberToHex(log.blockNumber),
      logIndex: numberToHex(
        all.slice(0, i).filter((l) => l.blockNumber === log.blockNumber).length,
      ),
    }))
  const spent = (id: Hex) =>
    parseEventLogs({
      abi: OxidePortalAbi,
      eventName: "WithdrawalOrRefund",
      logs: held() as never,
    }).some(({ args }) => args.nullifier === id)

  const portalRead = (data: Hex): Hex => {
    const { functionName, args } = decodeFunctionData({ abi: OxidePortalAbi, data })
    return functionName === "UNDERLYING"
      ? encodeFunctionResult({ abi: OxidePortalAbi, functionName, result: asset as never })
      : encodeFunctionResult({
          abi: OxidePortalAbi,
          functionName: "$isWithdrawalSpent",
          result: spent((args as [Hex])[0]),
        })
  }
  const answer = (method: string, params: unknown): unknown => {
    const [first] = (params ?? []) as [never]
    switch (method) {
      case "eth_blockNumber":
        return numberToHex(l1.txs.reduce((head, { block }) => (block > head ? block : head), 0n))
      case "eth_getBlockByNumber": {
        const timestamp = numberToHex(blockSeconds(BigInt(first as Hex)))
        return { number: first, timestamp, transactions: [] }
      }
      case "eth_getTransactionReceipt": {
        const logs = placed().filter((log) => log.transactionHash === first)
        if (!logs.length) throw new TransactionReceiptNotFoundError({ hash: first })
        return { transactionHash: first, blockNumber: logs[0].blockNumber, logs }
      }
      case "eth_call": {
        const { to, data } = first as { to: Hex; data: Hex }
        if (to.toLowerCase() === PORTAL.toLowerCase()) return portalRead(data)
        const [calls] = decodeFunctionData({ abi: multicall3Abi, data }).args as unknown as [
          { callData: Hex }[],
        ]
        const result = calls.map(({ callData }) => ({
          success: true,
          returnData: portalRead(callData),
        }))
        return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result })
      }
      default:
        throw new Error(`unexpected ${method}`)
    }
  }
  const request = async ({ method, params }: { method: string; params?: unknown }) => {
    l1.calls.push(method)
    if (l1.down.has(method)) throw new Error("rpc down")
    if (method === "eth_getLogs") return getLogs(held(), (params as [LogFilter])[0])
    return answer(method, params)
  }
  const client = createPublicClient({ transport: custom({ request }, { retryCount: 0 }) })
  return Object.assign(l1, {
    reader: new L1WithdrawalFinalizationReader(client, { portal: PORTAL }),
  })
}
