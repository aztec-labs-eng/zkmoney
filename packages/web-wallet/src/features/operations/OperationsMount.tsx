/**
 * The one boot pass for user transactions, mounted only in the active tab: once a session is open,
 * whatever an earlier tab left `local` ends with its flow's record; `sent` operations settle from
 * the chain, and the withdrawal tracker picks up burns past submit.
 */
import { useEffect } from "react"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import {
  bestEffort,
  useStore,
  type Activity,
  type Database,
  type Withdrawals,
  useResource,
} from "@obsidion/front-core"
import { openedSession } from "../../platform/session"
import { slowWhenHidden } from "../../platform/visibilityScheduler"
import { usePxeBoot } from "../../ui/PxeBoot"
import { ensureWithdrawalTracker } from "../withdraw/withdrawGateway"
import { getOperationStore } from "./operations"

export const RESOLVE_SENT_MS = 10_000

const warn = (err: unknown) =>
  console.warn("[OperationsMount] could not recover interrupted operations:", err)

/**
 * End what an earlier tab left before submit: every operation, and the session's flow records.
 * One tab runs the wallet and this one starts nothing before `activeSince`, when it became the
 * active tab, so a record that started by then and holds no hash can never be sent. First the
 * operation and its flow's record are made to agree on a hash either one holds, so neither is
 * failed while the other says it is on chain.
 */
export async function recoverInterrupted(
  { db, activity, withdrawals }: Stores,
  activeSince: number,
  now: number = Date.now(),
): Promise<void> {
  // Hashes are reconciled before anything is failed; a store that did not open is not empty, so
  // nothing is failed until a later boot reads it.
  const reconciled = await bestEffort(
    "unknown",
    Promise.all([activity.ready, withdrawals.ready])
      .then(() => reconcileHashes({ db, activity, withdrawals }, activeSince))
      .then(() => true),
  )
  if (!reconciled) return
  const age = now - activeSince
  await Promise.all([
    activity.failInterrupted(now, age).catch(warn),
    getOperationStore().failInterrupted(activeSince, now).catch(warn),
    withdrawals.failInterrupted(now, age).catch(warn),
  ])
}

/** The session's flow records. */
interface Stores {
  db: Database
  activity: Activity
  withdrawals: Withdrawals
}

async function reconcileHashes({ db, activity, withdrawals }: Stores, activeSince: number) {
  const ops = getOperationStore()
  await ops.load()
  const burns = await withdrawals.all()
  for (const op of ops.list()) {
    const row = await activity.get(op.operationId)
    const burn = burns.find((w) => w.operationId === op.operationId)
    if (op.state === "sent" && op.txHash) {
      const txHash = op.txHash
      // The row's hash and its burn's are one fact.
      await db.write(async (w) => {
        if (row && !row.txHash) await activity.setHash(op.operationId, txHash, w)
        if (burn?.phase === "submitting" && !burn.l2TxHash) {
          await withdrawals.apply(
            burn.localId,
            {
              type: "patch",
              fields: {
                phase: "submitting",
                l2TxHash: txHash as `0x${string}`,
                reorgEpoch: burn.reorgEpoch,
              },
            },
            w,
          )
        }
      })
    } else if (op.state === "local" && op.startedAt <= activeSince) {
      const txHash = row?.txHash || burn?.l2TxHash
      if (txHash) await ops.markSent(op.operationId, txHash)
    }
  }
}

let swept = false

export function OperationsMount({
  node,
  activeSince,
}: {
  node: AztecNode
  activeSince: number
}): null {
  const ready = usePxeBoot().bootStatus === "ready"
  const open = useStore(openedSession)
  const obsidionWallet = useResource(open?.wallet)

  useEffect(() => {
    if (!ready || !open || swept) return
    swept = true
    void recoverInterrupted(open, activeSince)
  }, [ready, open, activeSince])

  useEffect(() => {
    if (!ready) return
    const store = getOperationStore()
    const pass = () => void bestEffort("unknown", store.resolveSent(node))
    const scheduler = slowWhenHidden(Infinity)
    pass()
    const handle = scheduler.setInterval(pass, RESOLVE_SENT_MS)
    return () => scheduler.clearInterval(handle)
  }, [ready, node])

  // One tracker per session: a visitor's runs over the anonymous store until a sign-in opens another.
  useEffect(() => {
    if (!ready || !obsidionWallet || !open) return
    ensureWithdrawalTracker(obsidionWallet, open.withdrawals).catch((err) =>
      console.warn("[OperationsMount] withdrawal tracker boot failed:", err),
    )
  }, [ready, obsidionWallet, open])

  return null
}
