// How long a withdrawal takes on this phone: the burns it kept, and the speed quote they time.
import {
  createBurnDurations,
  fasterOffers,
  quoteFasterWithdrawal,
  recordBurnDuration,
  type Database,
  type FasterOffer,
  type FasterWithdrawalReads,
  type QueryFactory,
} from "@obsidion/front-core"

/** An account's speed quote, and the burn times it learns from. */
export interface WithdrawSpeed {
  /**
   * The standard ETA and the Faster tip, from where the next burn lands on Ethereum given how long
   * this phone's recent burns took. Read again every 30 s while a flow shows it.
   */
  quote: FasterOffer
  /** Keeps how long a burn took from confirm to its block. */
  record(ms: number): Promise<void>
}

/** The web wallet's speed quote, timed by the burns kept on `db`, as a web wallet Session's are. */
export function openWithdrawSpeed({
  db,
  query,
  now,
  ...reads
}: Omit<FasterWithdrawalReads, "durations"> & {
  db: Database
  query: QueryFactory
  now: () => number
}): WithdrawSpeed {
  const durations = createBurnDurations({ db })
  return {
    quote: fasterOffers(
      query,
      (signal) => quoteFasterWithdrawal({ ...reads, durations }, signal),
      now,
    ),
    record: (ms) => recordBurnDuration(durations, ms),
  }
}
