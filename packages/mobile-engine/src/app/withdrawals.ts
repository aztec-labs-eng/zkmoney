// An account's withdrawals: front-core's slice, with its tracker, its reorg pass and its rescan.
import {
  fixed,
  rescanWithdrawals,
  withdrawalsSlice,
  withdrawalTasks,
  type AccountRescan,
  type ConfirmationListener,
  type Database,
  type RescanDeps,
  type SessionCore,
  type Task,
  type TrackerRails,
  type WithdrawalsSlice,
} from "@obsidion/front-core"
import type { ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"

export interface WithdrawalsDeps extends Pick<RescanDeps, "chain" | "events" | "onSighted"> {
  /** The account's scope of the wallet database. */
  db: Database
  now: () => number
  wallet: ObsidionWallet
  account: ObsidionAccount
  /** Main's token, whose burns the rescan always rebuilds. */
  token: TokenService
  /** The tokens beside Main whose burns the rescan also rebuilds, such as Savings' share tokens; none when absent. */
  shares?: AccountRescan["shares"]
  /** The deployment's withdrawal rails; null where it has none. */
  rails(): Promise<TrackerRails | null>
}

/** The Tasks the engine runs for an account's withdrawals, given how it wakes one and who hears a reorg. */
export type WithdrawalTasks = (
  wake: (task: Task) => void,
  onOutcome: ConfirmationListener,
) => Task[]

/**
 * Opens the account's withdrawals Store at once, so its reads queue ahead of the core Stores', as
 * the web wallet's do. `tasks` puts the tracker, the reorg pass and the rescan over the core.
 */
export function openWithdrawals(deps: WithdrawalsDeps) {
  const wallet = fixed("wallet", deps.wallet)
  const slice = withdrawalsSlice({ db: deps.db, now: deps.now, wallet, rails: deps.rails })
  const tasks =
    (session: Pick<SessionCore, "transfers" | "operations"> & WithdrawalsSlice): WithdrawalTasks =>
    (wake, onOutcome) =>
      [
        session.withdrawalTracker,
        ...withdrawalTasks(session, {
          wallet,
          onOutcome,
          rescan: {
            account: fixed("account", deps.account),
            token: fixed("token", deps.token),
            run: rescanWithdrawals({
              store: session.withdrawals,
              wake: () => wake(session.withdrawalTracker),
              chain: deps.chain,
              ...(deps.events && { events: deps.events }),
              ...(deps.onSighted && { onSighted: deps.onSighted }),
            }),
            shares: deps.shares ?? (async () => []),
          },
        }),
      ]
  return { slice, tasks }
}
