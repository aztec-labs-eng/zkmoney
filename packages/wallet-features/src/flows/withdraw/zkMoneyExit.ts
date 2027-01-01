/**
 * "Pay from zk.money": the account claims its name on this version with the zero-fee record update,
 * then asks relayers to run every old-version refund to an address the user names, private and with
 * no ETH. The migration rail pays the relayers, so each refund arrives whole.
 */
import type { Address, Hex } from "viem"
import {
  runMetadataMigration,
  WalletError,
  type OldVersionRefund,
  type OldVersionWithdrawal,
  type ReadonlyStore,
  type RefundedMoves,
} from "@obsidion/front-core/headless"
import {
  FrozenWithdrawalSource,
  MIGRATION_RESEND_AFTER_MS,
  MINIMUM_RELAYED_REFUND,
  planFrozenSelfRefunds,
} from "@obsidion/sdk"
import type { Pace } from "@obsidion/core/cadence"
import { noteOldVersionWithdrawn, type WithdrawableSource } from "../migration/oldVersionWithdraw"
import type { FrozenExitRead } from "./frozenExitRun"
import {
  getOldVersionWithdrawalStore,
  pendingRefundIds,
  setProducingOldVersionWithdrawal,
  settleOldVersionWithdrawal,
  withdrawalSent,
  type OldVersionPage,
} from "./oldVersionWithdrawals"

export type ZkMoneyExitStage = "preparing" | "sending"

/** A source's raw amount in USD: a Savings source refunds shares. */
export type SourceUsd = (source: WithdrawableSource, amount: bigint) => bigint

/** Main's and Savings' amounts, each in its own units. */
export interface AccountAmounts {
  main: bigint
  savings: bigint
}

export interface ZkMoneyQuote {
  /** What the refunds move, all of which arrives. */
  moving: AccountAmounts
}

export interface ZkMoneyExit {
  /** What the refunds move, less those still on their way after a settle of every withdrawal. */
  quote(reads: readonly { ws: WithdrawableSource; read: FrozenExitRead }[]): Promise<ZkMoneyQuote>
  /**
   * Claims the name if it is not claimed, then asks relayers for every refund to `to`, saving each
   * one as sent. Resolves once Ethereum ran every refund, with what was sent and what is left, in
   * USD.
   */
  run(
    sources: readonly WithdrawableSource[],
    to: Address,
    onStage: (stage: ZkMoneyExitStage) => void,
    usd: SourceUsd,
  ): Promise<{ sent: bigint; left: bigint; hash?: Hex }>
}

const POLL_MS = 5_000
/** How long the screen waits for the relayers. Activity follows a withdrawal after that. */
const CONFIRM_TIMEOUT_MS = 30 * 60 * 1000

/** The source, with `to` named in its refunds to take the source's subsidy. */
async function openSource(ws: WithdrawableSource, to: Address) {
  const session = await ws.open(to)
  if (!(session.source instanceof FrozenWithdrawalSource))
    throw new WalletError("withdraw.sourceNotFrozen")
  return session.source
}

/** Drives this version's registration run to its end: the account's record names this version. */
async function register(
  ws: WithdrawableSource,
  run: typeof runMetadataMigration,
  page: ZkMoneyExitPage,
  pace: Pick<Pace, "wait">,
) {
  const { controller } = await ws.registration()
  await controller.load()
  const record = await run(controller, {
    signal: new AbortController().signal,
    page: { pace, now: page.now, seconds: page.seconds },
  })
  if (record?.phase !== "done")
    throw new WalletError(
      "withdraw.oldVersionSetupFailed",
      record?.error?.detail ?? record?.error?.code,
    )
}

/** What a run reads: the records' page, and its clock. */
export type ZkMoneyExitPage = OldVersionPage & { now: () => number; seconds: ReadonlyStore<number> }

/** This browser's withdrawals. Throws while they don't read: they may hold refunds on their way. */
async function loadedRecords(page: OldVersionPage) {
  const records = getOldVersionWithdrawalStore(page.platform.storage.account)
  await records.load()
  if (!records.isLoaded())
    throw new WalletError("withdraw.recordsUnread", "old-version withdrawals")
  return records
}

/**
 * Whether an older build broadcast `refund` {@link MIGRATION_RESEND_AFTER_MS} before `now`, in ms,
 * to a relayer that is gone. The settle ends a refund that has a relay request.
 */
const late = (record: OldVersionWithdrawal, refund: OldVersionRefund, now: number) =>
  !refund.relay && now - (refund.sentAt ?? record.startTime) >= MIGRATION_RESEND_AFTER_MS

/**
 * Settles every withdrawal still sending, so the next ask can take the funds of each refund that
 * ended. The settle ends a refund whose relay request expired, and this ends a `late` one by
 * Ethereum's clock. A refund the settle finds on Ethereum stays run. Resolves to the records.
 */
async function settledRecords(page: ZkMoneyExitPage, moves: RefundedMoves) {
  const records = await loadedRecords(page)
  const sending = records.list().filter((record) => record.phase === "sending")
  if (!sending.length) return records
  const head = await page.chain.l1Client().getBlock()
  const now = Number(head.timestamp) * 1000
  for (const record of sending) {
    const gone = new Set(
      record.refunds.filter((refund) => late(record, refund, now)).map((refund) => refund.l2TxHash),
    )
    await settleOldVersionWithdrawal(
      page,
      moves,
      record.id,
      async (txHash) => (gone.has(txHash) ? "dropped" : "pending"),
      head,
    )
  }
  return records
}

/** The ask that follows every ended ask for a refund of `ids`: each one offers more gas and tip. */
const nextAsk = (records: readonly OldVersionWithdrawal[]) => (ids: readonly string[]) =>
  records
    .flatMap((record) => record.refunds)
    .filter((refund) => refund.dropped && refund.ids.some((id) => ids.includes(id)))
    .reduce((ask, refund) => Math.max(ask, (refund.relay?.attempt ?? -1) + 1), 0)

async function settled(
  page: ZkMoneyExitPage,
  moves: RefundedMoves,
  id: string,
  pace: Pick<Pace, "wait">,
) {
  // eslint-disable-next-line local/timer-in-view -- ZKM-1625
  for (const end = page.now() + CONFIRM_TIMEOUT_MS; ; await pace.wait(POLL_MS)) {
    const record = await settleOldVersionWithdrawal(page, moves, id)
    if (record?.phase === "done") return record
    if (record?.phase === "failed") throw new WalletError("withdraw.oldVersionFailed", id)
    if (page.now() > end) throw new WalletError("withdraw.oldVersionPending", id)
  }
}

/**
 * `pace`: the page's, which the wait for each refund to settle reads on. `run` drives the name
 * claim's registration run; a test passes a fake in its place.
 */
export function zkMoneyExit(
  moves: RefundedMoves,
  page: ZkMoneyExitPage,
  pace: Pick<Pace, "wait">,
  run: typeof runMetadataMigration = runMetadataMigration,
): ZkMoneyExit {
  return {
    async quote(reads) {
      const moving: AccountAmounts = { main: 0n, savings: 0n }
      const skip = pendingRefundIds((await settledRecords(page, moves)).list())
      for (const { ws, read } of reads) {
        const batches = planFrozenSelfRefunds({
          ...read,
          candidates: read.candidates.filter((c) => !skip.has(c.id)),
          minimumAmount: MINIMUM_RELAYED_REFUND,
        })
        moving[ws.savings ? "savings" : "main"] += batches.reduce(
          (sum, batch) => sum + batch.amount,
          0n,
        )
      }
      return { moving }
    },

    async run(sources, to, onStage, usd) {
      onStage("preparing")
      const records = await settledRecords(page, moves)
      const skip = pendingRefundIds(records.list())
      const attempt = nextAsk(records.list())
      if (sources[0]) await register(sources[0], run, page, pace)
      const base: OldVersionWithdrawal = {
        id: crypto.randomUUID(),
        startTime: page.now(),
        to,
        fromBlock: String(await page.chain.l1Client().getBlockNumber()),
        refunds: [],
        phase: "sending",
      }
      let sent = 0
      let left = 0n
      try {
        setProducingOldVersionWithdrawal(base.id)
        try {
          // Main first, then Savings, which pays out its own token.
          for (const ws of [
            ...sources.filter((s) => !s.savings),
            ...sources.filter((s) => s.savings),
          ]) {
            const result = await (
              await openSource(ws, to)
            ).refundTo(to, {
              skip,
              attempt,
              onSent: async ({ ids, deposits, amount, txHash, relay }) => {
                const add = (record: OldVersionWithdrawal): OldVersionWithdrawal => ({
                  ...record,
                  refunds: [
                    ...record.refunds,
                    {
                      portal: ws.source.portal,
                      ids,
                      deposits,
                      usd: String(usd(ws, amount)),
                      l2TxHash: txHash,
                      sentAt: page.now(),
                      relay,
                    },
                  ],
                })
                await (sent++ ? records.update(base.id, add) : records.put(add(base)))
              },
            })
            left += usd(ws, result.stranded + result.waiting)
          }
        } finally {
          setProducingOldVersionWithdrawal(undefined)
          // A stopped run sends no more, so its record can end once its refunds do.
          if (sent) await records.update(base.id, (record) => ({ ...record, allSent: true }))
        }
        if (!sent) throw new WalletError("withdraw.nothingToSend")
        // Every refund is asked for, so closing the app now loses nothing.
        onStage("sending")
        const done = await settled(page, moves, base.id, pace)
        const hash = done.refunds.at(-1)?.l1TxHash as Hex | undefined
        return { sent: withdrawalSent(done), left, ...(hash ? { hash } : {}) }
      } finally {
        // Not after a stopped name claim: read again, its run would show as a stopped upgrade.
        noteOldVersionWithdrawn()
      }
    },
  }
}
