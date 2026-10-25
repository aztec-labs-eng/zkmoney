/**
 * "Pay from zk.money": the account claims its name on this version with the zero-fee record update,
 * then its sponsored broadcasts send every old-version refund to an address the user names, private
 * and with no ETH. The relayer that runs each refund takes a flat tip from it.
 */
import { OxidePortalAbi } from "@oxide/l1-contracts"
import type { Address, Hex } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { runMetadataMigration } from "@obsidion/front-core"
import { FrozenMetadataMigrationSource, planFrozenSelfRefunds } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { pause } from "../migration/freezeWatch"
import type { WithdrawableSource } from "../migration/oldVersionWithdraw"

export type ZkMoneyExitStage = "preparing" | "sending"

/** A source's raw amount in USD: a Savings source refunds shares. */
export type SourceUsd = (source: WithdrawableSource, amount: bigint) => bigint

export interface ZkMoneyExit {
  /** What the relayers take from the refunds, in total, in Main's and Savings' own units. */
  fee(sources: readonly WithdrawableSource[]): Promise<{ main: bigint; savings: bigint }>
  /**
   * Claims the name if it is not claimed, then broadcasts every refund to `to`. Resolves once
   * Ethereum ran every refund, with what was sent and what is left, in USD.
   */
  run(
    sources: readonly WithdrawableSource[],
    to: Address,
    onStage: (stage: ZkMoneyExitStage) => void,
    usd: SourceUsd,
  ): Promise<{ sent: bigint; left: bigint; hash?: Hex }>
}

const POLL_MS = 5_000
/** How long a sent refund may wait for its relayer before the run stops. */
const CONFIRM_TIMEOUT_MS = 30 * 60 * 1000
/** How far back the receipt link looks for a refund's L1 transaction. */
const REFUND_LOG_BLOCKS = 10_000n

// Sent refunds that Ethereum has not run yet. A later run skips them, so it never sends one twice.
const inFlight = new Set<string>()

async function openSource(ws: WithdrawableSource) {
  const session = await ws.open()
  if (!(session.source instanceof FrozenMetadataMigrationSource))
    throw new Error("This version's funds can't be withdrawn yet")
  return session.source
}

/** Drives this version's registration run to its end: the name record and recurring sponsorship. */
async function register(ws: WithdrawableSource) {
  const { controller } = await ws.registration()
  await controller.load()
  const record = await runMetadataMigration(controller, { signal: new AbortController().signal })
  if (record?.phase !== "done")
    throw new Error(record?.error ?? "Your account couldn't be set up on this version. Try again.")
}

async function confirmed(refunded: (ids: string[]) => Promise<boolean>, ids: string[]) {
  for (const end = Date.now() + CONFIRM_TIMEOUT_MS; !(await refunded(ids)); ) {
    if (Date.now() > end)
      throw new Error(
        "Your withdrawal is sent, but Ethereum has not run it yet. Come back later to check.",
      )
    await pause(POLL_MS)
  }
  ids.forEach((id) => inFlight.delete(id))
}

/** The L1 transaction that ran the refund of `ids`, for the receipt link. Never throws. */
async function refundTx(portal: Address, ids: string[]): Promise<Hex | undefined> {
  try {
    const client = l1PublicClient(getConfig())
    const head = await client.getBlockNumber()
    const logs = await client.getContractEvents({
      address: portal,
      abi: OxidePortalAbi,
      eventName: "WithdrawalOrRefund",
      args: { nullifier: ids as Hex[] },
      fromBlock: head > REFUND_LOG_BLOCKS ? head - REFUND_LOG_BLOCKS : 0n,
    })
    return logs.at(-1)?.transactionHash ?? undefined
  } catch {
    return undefined
  }
}

export function zkMoneyExit(): ZkMoneyExit {
  return {
    async fee(sources) {
      const tips = { main: 0n, savings: 0n }
      await Promise.all(
        sources.map(async (ws) => {
          const read = await (await openSource(ws)).runtime.candidates({})
          const batches = planFrozenSelfRefunds({
            ...read,
            candidates: read.candidates.filter((c) => !inFlight.has(c.id)),
            minimumAmount: WITHDRAW_RELAYER_TIP + 1n,
          })
          tips[ws.savings ? "savings" : "main"] += BigInt(batches.length) * WITHDRAW_RELAYER_TIP
        }),
      )
      return tips
    },

    async run(sources, to, onStage, usd) {
      onStage("preparing")
      if (sources[0]) await register(sources[0])
      let sent = 0n
      let left = 0n
      let last: { portal: Address; ids: string[] } | undefined
      const confirming: Promise<void>[] = []
      // Main first, then Savings, which pays out its own token.
      for (const ws of [
        ...sources.filter((s) => !s.savings),
        ...sources.filter((s) => s.savings),
      ]) {
        const source = await openSource(ws)
        const result = await source.refundTo(to, WITHDRAW_RELAYER_TIP, {
          skip: inFlight,
          onSent: ({ ids }) => {
            ids.forEach((id) => inFlight.add(id))
            const check = confirmed((next) => source.runtime.refunded(next), ids)
            // Awaited after the last send; this only keeps an early failure from reading as unhandled.
            check.catch(() => {})
            confirming.push(check)
            last = { portal: ws.source.portal as Address, ids }
            onStage("sending")
          },
        })
        for (const refund of result.sent) sent += usd(ws, refund.amount - WITHDRAW_RELAYER_TIP)
        left += usd(ws, result.stranded + result.waiting)
      }
      await Promise.all(confirming)
      const hash = last && (await refundTx(last.portal, last.ids))
      return { sent, left, ...(hash ? { hash } : {}) }
    },
  }
}
