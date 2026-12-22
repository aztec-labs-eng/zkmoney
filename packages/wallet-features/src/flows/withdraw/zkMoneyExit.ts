import type { Address, Hex } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  runMetadataMigration,
  WalletError,
  type OldVersionWithdrawal,
  type ReadonlyStore,
  type RefundedMoves,
} from "@obsidion/front-core/headless"
import { FrozenWithdrawalSource, planFrozenSelfRefunds } from "@obsidion/sdk"
import type { Pace } from "@obsidion/core/cadence"
import type { WithdrawableSource } from "../migration/oldVersionWithdraw"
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

export type SourceUsd = (source: WithdrawableSource, amount: bigint) => bigint

export interface AccountAmounts {
  main: bigint
  savings: bigint
}

export interface ZkMoneyQuote {
  moving: AccountAmounts
  tips: AccountAmounts
}

export interface ZkMoneyExit {
  fee(reads: readonly { ws: WithdrawableSource; read: FrozenExitRead }[]): Promise<ZkMoneyQuote>
  run(
    sources: readonly WithdrawableSource[],
    to: Address,
    onStage: (stage: ZkMoneyExitStage) => void,
    usd: SourceUsd,
  ): Promise<{ sent: bigint; left: bigint; hash?: Hex }>
}

const POLL_MS = 5_000
const CONFIRM_TIMEOUT_MS = 30 * 60 * 1000

async function openSource(ws: WithdrawableSource) {
  const session = await ws.open()
  if (!(session.source instanceof FrozenWithdrawalSource))
    throw new WalletError("withdraw.sourceNotFrozen")
  return session.source
}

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

export type ZkMoneyExitPage = OldVersionPage & { now: () => number; seconds: ReadonlyStore<number> }

async function inFlight(page: OldVersionPage) {
  const records = getOldVersionWithdrawalStore(page.platform.storage.account)
  await records.load()
  if (!records.isLoaded())
    throw new WalletError("withdraw.recordsUnread", "old-version withdrawals")
  return pendingRefundIds(records.list())
}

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

export function zkMoneyExit(
  moves: RefundedMoves,
  page: ZkMoneyExitPage,
  pace: Pick<Pace, "wait">,
  run: typeof runMetadataMigration = runMetadataMigration,
): ZkMoneyExit {
  return {
    async fee(reads) {
      const quote: ZkMoneyQuote = {
        moving: { main: 0n, savings: 0n },
        tips: { main: 0n, savings: 0n },
      }
      const skip = await inFlight(page)
      for (const { ws, read } of reads) {
        const batches = planFrozenSelfRefunds({
          ...read,
          candidates: read.candidates.filter((c) => !skip.has(c.id)),
          minimumAmount: WITHDRAW_RELAYER_TIP + 1n,
        })
        const account = ws.savings ? "savings" : "main"
        quote.moving[account] += batches.reduce((sum, batch) => sum + batch.amount, 0n)
        quote.tips[account] += BigInt(batches.length) * WITHDRAW_RELAYER_TIP
      }
      return quote
    },

    async run(sources, to, onStage, usd) {
      onStage("preparing")
      const skip = await inFlight(page)
      if (sources[0]) await register(sources[0], run, page, pace)
      const records = getOldVersionWithdrawalStore(page.platform.storage.account)
      const base: OldVersionWithdrawal = {
        id: crypto.randomUUID(),
        startTime: page.now(),
        to,
        feeUsd: "0",
        fromBlock: String(await page.chain.l1Client().getBlockNumber()),
        refunds: [],
        phase: "sending",
      }
      let sent = 0
      let left = 0n
      setProducingOldVersionWithdrawal(base.id)
      try {
        for (const ws of [
          ...sources.filter((s) => !s.savings),
          ...sources.filter((s) => s.savings),
        ]) {
          const result = await (
            await openSource(ws)
          ).refundTo(to, WITHDRAW_RELAYER_TIP, {
            skip,
            onSent: async ({ ids, deposits, amount, txHash }) => {
              const add = (record: OldVersionWithdrawal): OldVersionWithdrawal => ({
                ...record,
                feeUsd: String(BigInt(record.feeUsd) + usd(ws, WITHDRAW_RELAYER_TIP)),
                refunds: [
                  ...record.refunds,
                  {
                    portal: ws.source.portal,
                    ids,
                    deposits,
                    usd: String(usd(ws, amount - WITHDRAW_RELAYER_TIP)),
                    l2TxHash: txHash,
                    sentAt: page.now(),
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
        if (sent) await records.update(base.id, (record) => ({ ...record, allSent: true }))
      }
      if (!sent) throw new WalletError("withdraw.nothingToSend")
      onStage("sending")
      const done = await settled(page, moves, base.id, pace)
      const hash = done.refunds.at(-1)?.l1TxHash as Hex | undefined
      return { sent: withdrawalSent(done), left, ...(hash ? { hash } : {}) }
    },
  }
}
