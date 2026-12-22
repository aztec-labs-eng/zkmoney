import {
  nextFrozenSelfRefund,
  type FrozenMigrationRuntime,
  type RefundedDeposit,
} from "@obsidion/sdk"
import type { Address, Hex } from "viem"
import { WalletError, type L1ExitChannel, type RefundedMoves } from "@obsidion/front-core/headless"

export type FrozenExitRuntime = Pick<FrozenMigrationRuntime, "candidates" | "build">

export type FrozenExitRead = Awaited<ReturnType<FrozenExitRuntime["candidates"]>>

export function frozenExitSummary({ candidates, waiting, maxBatchAmount }: FrozenExitRead) {
  let refundable = 0n
  let links = 0n
  let overCap = 0n
  for (const c of candidates) {
    if (BigInt(c.amount) > maxBatchAmount) overCap += BigInt(c.amount)
    else {
      refundable += BigInt(c.amount)
      if (c.kind === "escrow-note") links += BigInt(c.amount)
    }
  }
  return { refundable, links, waiting: (waiting ?? 0n) + overCap }
}

export interface FrozenExitProgress {
  refunded: bigint
  hashes: Hex[]
}

export type FrozenExitSent = { refunded: bigint; hashes: Hex[] }
export type FrozenExitDone = FrozenExitSent & { left: bigint; to: Address }

export interface FrozenSourceFunds {
  refundable: bigint
  links: bigint
  waiting: bigint
}

export interface FrozenFunds {
  main: FrozenSourceFunds
  savings?: FrozenSourceFunds
  savingsFailed?: boolean
  openLinks: bigint
}

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let running = false
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let pending: { hash: Hex; deposits: RefundedDeposit[]; to: Address } | undefined

export async function runFrozenExit(
  moves: RefundedMoves,
  runtime: FrozenExitRuntime,
  channel: L1ExitChannel,
  onBatch?: (progress: FrozenExitProgress) => void,
  recipient: Address = channel.target,
) {
  if (running) throw new WalletError("withdraw.frozenExitRunning")
  running = true
  try {
    if (pending) {
      const { hash, deposits, to } = pending
      const ran = await channel.waitForReceipt(hash)
      pending = undefined
      if (ran) await moves.note(deposits, to, hash)
    }
    return await refundAll(moves, runtime, channel, recipient, onBatch)
  } finally {
    running = false
  }
}

async function refundAll(
  moves: RefundedMoves,
  runtime: FrozenExitRuntime,
  channel: L1ExitChannel,
  recipient: Address,
  onBatch?: (progress: FrozenExitProgress) => void,
) {
  const progress: FrozenExitProgress = { refunded: 0n, hashes: [] }
  const sent = new Set<string>()
  for (let fresh = true; ; fresh = false) {
    const next = await nextFrozenSelfRefund(runtime, recipient, { fresh })
    if (!next.refund) return { ...progress, stranded: next.remaining, waiting: next.waiting }
    const { ids, amount, to, data } = next.refund
    if (ids.some((id) => sent.has(id)))
      throw new WalletError("withdraw.frozenRefundUnconfirmed", ids.join(","))
    const hash = await channel.sendTransaction(to, data)
    pending = { hash, deposits: next.refund.deposits, to: recipient }
    const ok = await channel.waitForReceipt(hash)
    pending = undefined
    if (!ok) throw new WalletError("withdraw.frozenRefundReverted", undefined, { data: { hash } })
    ids.forEach((id) => sent.add(id))
    progress.refunded += amount
    progress.hashes.push(hash)
    await moves.note(next.refund.deposits, recipient, hash)
    onBatch?.({ ...progress, hashes: [...progress.hashes] })
  }
}
