import type { Address, Hex, PublicClient } from "viem"
import {
  readPortalDeposits,
  readSipaHoldingsAtHead,
  readSweepEmitters,
  readTokenTransfers,
  type PortalDeposit,
  type TokenTransfer,
} from "@obsidion/sdk"
import { logger } from "../utils/logger"
import { bestEffort, WalletError } from "@obsidion/core/errors"

export interface SipaSubject {
  address: Address
  commitment: Hex
  fromBlock: bigint
  inflows: boolean
  direct?: boolean
}

export interface ObservedSweep {
  portal: Address
  index: bigint
  amount: bigint
  messageKey: Hex
  blockNumber: bigint
  blockHash: Hex
  txHash: Hex
}

export interface ObservedSipa {
  sweeps: ObservedSweep[]
  outflows: TokenTransfer[]
  recoveries: TokenTransfer[]
  inflows?: TokenTransfer[]
  balances: Map<string, bigint>
}

export async function observeSipas(
  publicClient: PublicClient,
  params: {
    portals: readonly Address[]
    tokens: readonly Address[]
    subjects: readonly SipaSubject[]
    head: bigint
    holdings?: readonly Address[]
  },
): Promise<{
  observed: Map<string, ObservedSipa>
  strays: PortalDeposit[]
  held: Map<string, Map<string, bigint>>
  chainTime?: bigint
}> {
  const { portals, tokens, head } = params
  const holdings = params.holdings ?? []
  const subjects = dedupe(params.subjects)
  const startOf = new Map<string, bigint>()
  for (const s of subjects) {
    const key = s.commitment.toLowerCase()
    const known = startOf.get(key)
    if (known === undefined || s.fromBlock < known) startOf.set(key, s.fromBlock)
  }
  const windows = new Map<bigint, SipaSubject[]>()
  for (const s of subjects) {
    const from = startOf.get(s.commitment.toLowerCase())!
    windows.set(from, [...(windows.get(from) ?? []), s])
  }

  const [settled, holdingsRead] = await Promise.all([
    Promise.allSettled(
      [...windows].map(async ([from, group]) => {
        const addresses = group.filter((s) => !s.direct).map((s) => s.address)
        const [deposits, outflows, inflows] = await Promise.all([
          readPortalDeposits(
            publicClient,
            portals,
            group.map((s) => s.commitment),
            from,
            head,
          ),
          readTokenTransfers(publicClient, tokens, "from", addresses, from, head),
          readTokenTransfers(
            publicClient,
            tokens,
            "to",
            group.filter((s) => s.inflows && !s.direct).map((s) => s.address),
            from,
            head,
          ),
        ])
        return { group, deposits, outflows, inflows }
      }),
    ),
    readHoldings(
      publicClient,
      [...subjects.filter((s) => !s.direct).map((s) => s.address), ...holdings],
      tokens,
    ),
  ])
  const balances = holdingsRead?.balances

  const reads = settled.flatMap((read, i) => {
    if (read.status === "fulfilled") return [read.value]
    logger.warn(`[sipaObservation] window from ${[...windows.keys()][i]} failed:`, read.reason)
    return []
  })
  const out = new Map<string, ObservedSipa>()
  const unread = new Set<string>()
  for (const s of reads.flatMap((read) => read.group)) {
    const key = s.address.toLowerCase()
    const held = s.direct ? new Map<string, bigint>() : balances?.get(key)
    if (!held) unread.add(key)
    out.set(key, {
      sweeps: [],
      outflows: [],
      recoveries: [],
      ...(s.inflows ? { inflows: [] } : {}),
      balances: held ?? new Map(),
    })
  }
  const deposits = new Map<string, PortalDeposit>()
  for (const read of reads) {
    for (const deposit of read.deposits)
      deposits.set(`${deposit.txHash}:${deposit.logIndex}`, deposit)
    for (const flow of read.outflows) out.get(flow.from.toLowerCase())?.outflows.push(flow)
    for (const flow of read.inflows) out.get(flow.to.toLowerCase())?.inflows?.push(flow)
  }

  const byCommitment = new Map<string, SipaSubject[]>()
  for (const s of reads.flatMap((read) => read.group)) {
    const key = s.commitment.toLowerCase()
    byCommitment.set(key, [...(byCommitment.get(key) ?? []), s])
  }
  const strays: PortalDeposit[] = []
  for (const deposit of [...deposits.values()].sort(byPosition)) {
    const senders = sendersOf(deposit, byCommitment.get(deposit.recipientCommitment) ?? [], out)
    let owner: string | undefined = senders[0]
    if (senders.length > 1) {
      const emitters = await bestEffort(
        "tx.receiptUnread",
        readSweepEmitters(publicClient, deposit.txHash, deposit.index).catch((err: unknown) => {
          throw new WalletError("tx.receiptUnread", `deposit ${deposit.index}`, { cause: err })
        }),
      )
      if (!emitters) {
        for (const key of senders) unread.add(key)
        continue
      }
      owner = senders.find((key) => emitters.some((emitter) => emitter.toLowerCase() === key))
    }
    if (!owner) {
      strays.push(deposit)
      continue
    }
    out.get(owner)!.sweeps.push({
      portal: deposit.portal,
      index: deposit.index,
      amount: deposit.amount,
      messageKey: deposit.key,
      blockNumber: deposit.blockNumber,
      blockHash: deposit.blockHash,
      txHash: deposit.txHash,
    })
  }
  for (const key of unread) out.delete(key)
  for (const observed of out.values()) {
    const swept = new Set(observed.sweeps.map((s) => s.txHash.toLowerCase()))
    observed.recoveries = observed.outflows.filter((flow) => !swept.has(flow.txHash.toLowerCase()))
  }
  const held = new Map(
    balances ? holdings.map((a) => [a.toLowerCase(), balances.get(a.toLowerCase())!]) : [],
  )
  return { observed: out, strays, held, chainTime: holdingsRead?.timestamp }
}

async function readHoldings(
  publicClient: PublicClient,
  addresses: readonly Address[],
  tokens: readonly Address[],
): Promise<{ timestamp?: bigint; balances: Map<string, Map<string, bigint>> } | undefined> {
  if (addresses.length === 0) return { balances: new Map() }
  return bestEffort(
    "balance.unread",
    readSipaHoldingsAtHead(
      publicClient,
      addresses.map((sipa) => ({ sipa, tokens })),
    ),
  )
}

function sendersOf(
  deposit: PortalDeposit,
  candidates: readonly SipaSubject[],
  observed: Map<string, ObservedSipa>,
): string[] {
  const tx = deposit.txHash.toLowerCase()
  const senders = candidates
    .filter((s) => !s.direct)
    .map((s) => s.address.toLowerCase())
    .filter((key) => observed.get(key)?.outflows.some((flow) => flow.txHash.toLowerCase() === tx))
  const direct = candidates.find((s) => s.direct)
  return senders.length || !direct ? senders : [direct.address.toLowerCase()]
}

function dedupe(subjects: readonly SipaSubject[]): SipaSubject[] {
  const byAddress = new Map<string, SipaSubject>()
  for (const s of subjects) {
    const key = s.address.toLowerCase()
    const known = byAddress.get(key)
    byAddress.set(
      key,
      known
        ? {
            ...known,
            fromBlock: s.fromBlock < known.fromBlock ? s.fromBlock : known.fromBlock,
            inflows: known.inflows || s.inflows,
          }
        : s,
    )
  }
  return [...byAddress.values()]
}

const byPosition = (a: PortalDeposit, b: PortalDeposit) =>
  a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1
