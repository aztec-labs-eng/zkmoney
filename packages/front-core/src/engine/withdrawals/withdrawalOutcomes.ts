/**
 * The outcomes a withdrawal ended without. It ends once L1 shows its messages spent, whether or not
 * the release logs were there to read, and a build before `MessageOutcome` kept no kind of one.
 */
import { withdrawalRecipients } from "../../core/services/bridge/withdrawalRecipients"
import type { WithdrawalRecord } from "../../core/services/bridge/types"
import { WalletError } from "../errors"
import { task, within, type Task } from "../runtime/runtime"
import type { Database } from "../store/database"
import { derived } from "../store/store"
import { readReleases } from "./releaseReads"
import { withdrawalMessages, type WithdrawalMessage } from "./withdrawalMessage"
import { burnSeen } from "./withdrawalMessageEvents"
import type { TrackerRails } from "./withdrawalTracker"
import type { Withdrawals } from "./withdrawals"

/**
 * How long after its end a withdrawal's outcomes are still read: the 50,000 blocks the release
 * search looks back over where it has no start of its own, so its release is always in reach.
 */
const OUTCOMES_READ_FOR_MS = 7 * 24 * 60 * 60 * 1000

/** Withdrawals read in one run, so a long history costs a run no more than a short one. */
const READ_PER_RUN = 4

/** Its release's receipt was never read. One an escrow took holds no outcome to read. */
const unread = ({ released, outcome }: WithdrawalMessage) =>
  released && outcome?.kind === "unknown" && !outcome.releasedIn

const awaitsOutcome = (record: WithdrawalRecord) =>
  (record.phase === "done" || record.phase === "recovered") &&
  !withdrawalRecipients(record).viaEscrow &&
  withdrawalMessages(record).some(unread)

export interface WithdrawalOutcomesDeps {
  /** The database `store` is in. */
  db: Database
  store: Withdrawals
  /** The manifest's withdrawal rails; null where it has none. */
  rails(): Promise<TrackerRails | null>
  now: () => number
}

/**
 * Reads what the releases of ended withdrawals paid, the newest first: once a session and whenever
 * one ends without it. A run that leaves any unread fails, and is tried five times in all.
 */
export function withdrawalOutcomes({ db, store, rails, now }: WithdrawalOutcomesDeps): Task {
  const waiting = derived([store.list], ({ records }) =>
    records
      .filter(awaitsOutcome)
      .map((record) => record.localId)
      .join(),
  )
  return task("withdrawalOutcomes", {
    needs: {},
    after: { historyAtHead: true },
    every: "once",
    on: { waiting },
    backoff: { baseMs: 60_000, maxMs: 3_600_000, tries: 5 },
    async run({ signal }) {
      await within(store.ready, "withdrawals", { signal })
      const since = now() - OUTCOMES_READ_FOR_MS
      const due = store.list
        .get()
        .records.filter((record) => awaitsOutcome(record) && (record.endTime ?? 0) > since)
        .slice(0, READ_PER_RUN)
      if (!due.length) return
      const wired = await within(rails(), "withdrawal rails", { signal })
      if (!wired) return

      const read = async (record: WithdrawalRecord) => {
        const messages = withdrawalMessages(record).filter(unread)
        const { spent } = await readReleases(wired, record, messages)
        const found = spent.filter(({ outcome }) => outcome.l1TxHash)
        await db.write(async (w) => {
          signal.throwIfAborted()
          for (const { withdrawalId, outcome } of found) {
            const event = { type: "messageOutcome", withdrawalId, outcome } as const
            await store.apply(record.localId, { ...event, ...burnSeen(record) }, w)
          }
        })
        if (spent.some(({ outcome }) => !outcome.releasedIn))
          throw new WalletError("withdrawal.stepUnfinished", record.l2TxHash)
      }
      const reads = await within(Promise.allSettled(due.map(read)), "release outcomes", { signal })
      const failed = reads.find((read) => read.status === "rejected")
      if (failed) throw failed.reason
    },
  })
}
