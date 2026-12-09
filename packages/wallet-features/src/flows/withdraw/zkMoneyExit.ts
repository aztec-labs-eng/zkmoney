/**
 * "Pay from zk.money": the account claims its name on this version with the zero-fee record update,
 * then its sponsored broadcasts send every old-version refund to an address the user names, private
 * and with no ETH. The relayer that runs each refund takes a flat tip from it. On a deployment that
 * relays its L1 calls the relay's vault pays the relayer, so a refund carries no tip.
 */
import type { Address, Hex } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { deploymentUsesRelay } from "@obsidion/core/oxide"
import {
  runMetadataMigration,
  WalletError,
  type OldVersionWithdrawal,
  type PageChainCore,
  type ReadonlyStore,
  type RefundedMoves,
} from "@obsidion/front-core/headless"
import { FrozenMetadataMigrationSource, planFrozenSelfRefunds } from "@obsidion/sdk"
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

/** A source's raw amount in USD: a Savings source refunds shares. */
export type SourceUsd = (source: WithdrawableSource, amount: bigint) => bigint

/** Main's and Savings' amounts, each in its own units. */
export interface AccountAmounts {
  main: bigint
  savings: bigint
}

export interface ZkMoneyQuote {
  /** What the refunds move, before tips. A refund no larger than its tip stays behind. */
  moving: AccountAmounts
  /** What the relayers take from them. */
  tips: AccountAmounts
}

export interface ZkMoneyExit {
  /** What the refunds move and what the relayers take, leaving out refunds already on their way. */
  fee(reads: readonly { ws: WithdrawableSource; read: FrozenExitRead }[]): Promise<ZkMoneyQuote>
  /**
   * Claims the name if it is not claimed, then broadcasts every refund to `to`, saving each one as
   * sent. Resolves once Ethereum ran every refund, with what was sent and what is left, in USD.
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

async function openSource(ws: WithdrawableSource) {
  const session = await ws.open()
  if (!(session.source instanceof FrozenMetadataMigrationSource))
    throw new WalletError("withdraw.sourceNotFrozen")
  return session.source
}

/** Drives this version's registration run to its end: the name record and recurring sponsorship. */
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

/** What a run reads: the records' page, the deployment it sends on, and its clock. */
export type ZkMoneyExitPage = OldVersionPage & {
  chain: OldVersionPage["chain"] & Pick<PageChainCore, "oxideTuple">
  now: () => number
  seconds: ReadonlyStore<number>
}

/**
 * What a refund pays whoever runs it. The refunds are sent on this version's deployment: where it
 * relays them, the L1 caller is the relay's executor, which collects no tip.
 */
async function refundTip(page: ZkMoneyExitPage): Promise<bigint> {
  return deploymentUsesRelay(await page.chain.oxideTuple.read()) ? 0n : WITHDRAW_RELAYER_TIP
}

/** The refunds on their way. Throws while this browser's records don't read, which may hold some. */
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
    async fee(reads) {
      const quote: ZkMoneyQuote = {
        moving: { main: 0n, savings: 0n },
        tips: { main: 0n, savings: 0n },
      }
      const [skip, tip] = await Promise.all([inFlight(page), refundTip(page)])
      for (const { ws, read } of reads) {
        const batches = planFrozenSelfRefunds({
          ...read,
          candidates: read.candidates.filter((c) => !skip.has(c.id)),
          minimumAmount: tip + 1n,
        })
        const account = ws.savings ? "savings" : "main"
        quote.moving[account] += batches.reduce((sum, batch) => sum + batch.amount, 0n)
        quote.tips[account] += BigInt(batches.length) * tip
      }
      return quote
    },

    async run(sources, to, onStage, usd) {
      onStage("preparing")
      const [skip, tip] = await Promise.all([inFlight(page), refundTip(page)])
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
        // Main first, then Savings, which pays out its own token.
        for (const ws of [
          ...sources.filter((s) => !s.savings),
          ...sources.filter((s) => s.savings),
        ]) {
          const result = await (
            await openSource(ws)
          ).refundTo(to, tip, {
            skip,
            onSent: async ({ ids, deposits, amount, txHash }) => {
              const add = (record: OldVersionWithdrawal): OldVersionWithdrawal => ({
                ...record,
                feeUsd: String(BigInt(record.feeUsd) + usd(ws, tip)),
                refunds: [
                  ...record.refunds,
                  {
                    portal: ws.source.portal,
                    ids,
                    deposits,
                    usd: String(usd(ws, amount - tip)),
                    relayerTip: tip.toString(),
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
        // A stopped run sends no more, so its record can end once its refunds do.
        if (sent) await records.update(base.id, (record) => ({ ...record, allSent: true }))
      }
      if (!sent) throw new WalletError("withdraw.nothingToSend")
      // Every refund is broadcast, so closing the app now loses nothing.
      onStage("sending")
      const done = await settled(page, moves, base.id, pace)
      const hash = done.refunds.at(-1)?.l1TxHash as Hex | undefined
      return { sent: withdrawalSent(done), left, ...(hash ? { hash } : {}) }
    },
  }
}
