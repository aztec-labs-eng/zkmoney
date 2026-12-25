/**
 * The outcomes a withdrawal ended without. It ends once L1 shows its messages spent, whether or not
 * the release logs were there to read, and a build before `MessageOutcome` kept no kind of one.
 */
import {
  burnSeen,
  derived,
  readReleases,
  service,
  task,
  WalletError,
  within,
  withdrawalMessages,
  withdrawalRecipients,
  type Database,
  type Service,
  type Task,
  type TrackerRails,
  type WithdrawalMessage,
  type WithdrawalRecord,
  type Withdrawals,
} from "@obsidion/front-core/headless"

/**
 * How long after its end a withdrawal's outcomes are still read: about as far as the release search
 * looks back. A release past that look-back is read only from a tx its message names.
 */
const OUTCOMES_READ_FOR_MS = 7 * 24 * 60 * 60 * 1000

/** Withdrawals read in one run, so a long history costs a run no more than a short one. */
const READ_PER_RUN = 4

/**
 * The messages whose release's receipt was never read. A burn dated only by the rebuild that found
 * it settled on the same search a later read makes, so without a tx to look at it has none. One the
 * wallet saw unspent does: its release came after, where the search reaches. A burn an escrow took
 * has none, since its release holds no outcome.
 */
function unread(record: WithdrawalRecord): WithdrawalMessage[] {
  const ended = record.phase === "done" || record.phase === "recovered"
  if (!ended || withdrawalRecipients(record).viaEscrow) return []
  const inReach = !record.startTimeEstimated || record.unspentAt !== undefined
  return withdrawalMessages(record).filter(
    ({ released, outcome }) =>
      released &&
      outcome?.kind === "unknown" &&
      !outcome.releasedIn &&
      (outcome.l1TxHash || inReach),
  )
}

/** The withdrawals whose outcomes are still to be read at `at`. */
const dueAt = (records: readonly WithdrawalRecord[], at: number) =>
  records.filter((r) => (r.endTime ?? 0) > at - OUTCOMES_READ_FOR_MS && unread(r).length)

export interface WithdrawalOutcomesDeps {
  /** The database `store` is in. */
  db: Database
  store: Withdrawals
  /** The manifest's withdrawal rails; null where it has none. */
  rails: Service<TrackerRails | null>
  now: () => number
}

/**
 * The page's withdrawal rails, from the first withdrawal that is due until the session closes: a
 * build reads the manifest. The page builds failed ones again only when asked, so this asks until
 * they are built.
 */
export function sessionRails(
  { store, now }: Pick<WithdrawalOutcomesDeps, "store" | "now">,
  rails: () => Service<TrackerRails | null>,
): Service<TrackerRails | null> {
  // Kept once set: the save of the last due outcome would otherwise abort the run that made it, and
  // the next withdrawal would wait out that run's backoff.
  let wanted = false
  const when = derived([store.list], ({ records }) => (wanted ||= dueAt(records, now()).length > 0))
  const retry = { baseMs: 4_000, maxMs: 60_000 }
  return service("sessionRails", { from: [], when, retry }, (_, signal) => rails().ready(signal))
}

/**
 * Reads what the releases of ended withdrawals paid, the newest first: once a session and whenever
 * one ends without it. A run that leaves any unread fails and is tried again, up to five attempts
 * for one sequence of failures. The count and the next attempt's time survive a reload.
 */
export function withdrawalOutcomes({ db, store, rails, now }: WithdrawalOutcomesDeps): Task {
  const waiting = derived([store.list], ({ records }) =>
    records
      .filter((record) => unread(record).length)
      .map((record) => record.localId)
      .join(),
  )
  /** Tried this session, the longest ago first: they wait for those not tried, so none starves. */
  const tried = new Set<string>()
  return task("withdrawalOutcomes", {
    needs: { rails },
    after: { historyAtHead: true },
    every: "once",
    on: { waiting },
    backoff: { baseMs: 60_000, maxMs: 3_600_000, tries: 5 },
    async run({ rails, signal }) {
      if (!rails) return
      await within(store.ready, "withdrawals", { signal })
      const order = [...tried]
      const due = dueAt(store.list.get().records, now())
        .sort((a, b) => order.indexOf(a.localId) - order.indexOf(b.localId))
        .slice(0, READ_PER_RUN)
      for (const { localId } of due) {
        tried.delete(localId)
        tried.add(localId)
      }

      const read = async (record: WithdrawalRecord) => {
        const { spent, gasDelivered } = await readReleases(rails, record, unread(record))
        const found = spent.filter(({ outcome }) => outcome.l1TxHash)
        await db.write(async (w) => {
          let saved: WithdrawalRecord | undefined
          for (const { withdrawalId, outcome } of found) {
            const event = { type: "messageOutcome", withdrawalId, outcome } as const
            saved = await store.apply(record.localId, { ...event, ...burnSeen(record) }, w)
          }
          // The tracker saves it with the outcome too, where it reads the release first.
          if (saved?.stablecoinPayout && gasDelivered !== undefined) {
            const { phase, reorgEpoch, stablecoinPayout: payout } = saved
            const stablecoinPayout = { ...payout, gasDelivered: gasDelivered.toString() }
            const fields = { phase, reorgEpoch, stablecoinPayout }
            await store.apply(record.localId, { type: "patch", fields }, w)
          }
          // After every wait of the write: a run its session abandoned saves nothing.
          signal.throwIfAborted()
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
