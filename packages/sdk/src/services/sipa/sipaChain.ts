import type { Address, Hex, PublicClient } from "viem"
import { erc20Abi, parseEventLogs } from "viem"
import { OxidePortalEventsAbi } from "@oxide/l1-contracts/events.js"
import { SIPAAbi } from "@obsidion/l1-contracts/artifacts.js"
import { chunkedContractEvents } from "../helpers/l1Logs.js"

export const SIPA_TOPICS_PER_FILTER = 500

export interface PortalDeposit {
  portal: Address
  recipientCommitment: Hex
  amount: bigint
  key: Hex
  index: bigint
  blockNumber: bigint
  blockHash: Hex
  txHash: Hex
  logIndex: number
}

export interface TokenTransfer {
  token: Address
  from: Address
  to: Address
  value: bigint
  blockNumber: bigint
  txHash: Hex
  logIndex: number
}

const byPosition = (
  a: { blockNumber: bigint; logIndex: number },
  b: { blockNumber: bigint; logIndex: number },
) =>
  a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1

function chunks<T>(values: readonly T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < values.length; i += SIPA_TOPICS_PER_FILTER) {
    out.push(values.slice(i, i + SIPA_TOPICS_PER_FILTER))
  }
  return out
}

type RawLog = {
  address: Address
  args: Record<string, unknown>
  blockNumber: bigint
  blockHash: Hex
  transactionHash: Hex
  logIndex: number
}

export async function readPortalDeposits(
  publicClient: Pick<PublicClient, "getContractEvents">,
  portals: readonly Address[],
  commitments: readonly Hex[],
  fromBlock: bigint,
  toBlock: bigint,
): Promise<PortalDeposit[]> {
  const unique = [...new Set(commitments.map((c) => c.toLowerCase() as Hex))]
  const logs = await Promise.all(
    chunks(unique).map((recipientCommitment) =>
      chunkedContractEvents(
        publicClient,
        {
          address: [...portals],
          abi: OxidePortalEventsAbi,
          eventName: "Deposit",
          args: { recipientCommitment },
        },
        fromBlock,
        toBlock,
      ),
    ),
  )
  return (logs.flat() as RawLog[])
    .map((log) => ({
      portal: log.address,
      recipientCommitment: (log.args.recipientCommitment as Hex).toLowerCase() as Hex,
      amount: log.args.amount as bigint,
      key: log.args.key as Hex,
      index: log.args.index as bigint,
      blockNumber: log.blockNumber,
      blockHash: log.blockHash,
      txHash: log.transactionHash,
      logIndex: log.logIndex,
    }))
    .sort(byPosition)
}

export async function readTokenTransfers(
  publicClient: PublicClient,
  tokens: readonly Address[],
  side: "from" | "to",
  sipas: readonly Address[],
  fromBlock: bigint,
  toBlock: bigint,
): Promise<TokenTransfer[]> {
  if (tokens.length === 0 || sipas.length === 0) return []
  const unique = [...new Set(sipas.map((s) => s.toLowerCase() as Address))]
  const logs = await Promise.all(
    chunks(unique).map((group) =>
      chunkedContractEvents(
        publicClient,
        { address: [...tokens], abi: erc20Abi, eventName: "Transfer", args: { [side]: group } },
        fromBlock,
        toBlock,
      ),
    ),
  )
  return (logs.flat() as RawLog[])
    .map((log) => ({
      token: log.address,
      from: log.args.from as Address,
      to: log.args.to as Address,
      value: log.args.value as bigint,
      blockNumber: log.blockNumber,
      txHash: log.transactionHash,
      logIndex: log.logIndex,
    }))
    .sort(byPosition)
}

export async function readSweepEmitters(
  publicClient: PublicClient,
  txHash: Hex,
  index: bigint,
): Promise<Address[]> {
  const { logs } = await publicClient.getTransactionReceipt({ hash: txHash })
  const sweeps = parseEventLogs({ abi: SIPAAbi, eventName: "Sweep", logs } as never) as unknown as {
    address: Address
    args: { index: bigint }
  }[]
  return sweeps.filter((log) => log.args.index === index).map((log) => log.address)
}
