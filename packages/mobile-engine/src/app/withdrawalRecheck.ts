import { task, within, type Service, type Task } from "@obsidion/front-core/headless"
import type { ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"
import type {
  rescanWithdrawals,
  RescanToken,
} from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"

/**
 * How long the app waits between reads of the account's withdrawals while it is in front. A read
 * scans from block 1, so besides the PXE sync it costs one tx effect per past withdrawal.
 */
export const WITHDRAWAL_RECHECK_MS = 5 * 60_000

/** About one block: a return to the front this soon after any read ended reads nothing. */
export const WITHDRAWAL_RECHECK_GAP_MS = 60_000

type Rescan = ReturnType<typeof rescanWithdrawals>

/**
 * Reads the account's withdrawals again every `WITHDRAWAL_RECHECK_MS` while the app is in front,
 * and once each time it comes back to front, so a withdrawal made on another device reaches
 * Activity and the tracker without a new sign-in. Hidden, it pauses. Its first read goes through
 * `first`, the Session's one rescan, so it joins that pass. Each later read takes a `fresh` rescan,
 * because a rescan keeps every token it once read clean. A run joins the task's read still going,
 * such as one that hiding cut off, so the task never reads twice at once.
 */
export function withdrawalRecheck(
  needs: {
    wallet: Service<ObsidionWallet>
    account: Service<ObsidionAccount>
    token: Service<TokenService>
  },
  deps: {
    first: Rescan
    fresh: () => Rescan
    shares: (account: ObsidionAccount) => Promise<RescanToken[]>
    /** The page's wall time, ms epoch. */
    now: () => number
  },
): Task {
  let first: Rescan | undefined = deps.first
  let readAt = -Infinity
  let reading: Promise<void> | undefined
  const read = async (wallet: ObsidionWallet, account: ObsidionAccount, token: TokenService) => {
    const rescan = first ?? deps.fresh()
    first = undefined
    const owner = account.getAddress().toString()
    try {
      const tokens = [{ tokenService: token }, ...(await deps.shares(account))]
      await rescan(wallet, owner, tokens)
    } finally {
      readAt = deps.now()
    }
  }
  return task("withdrawalRecheck", {
    needs,
    after: { firstBalance: true, depositsReplayed: { whenCatchingUp: 0 } },
    every: WITHDRAWAL_RECHECK_MS,
    async run({ wallet, account, token, signal }) {
      // A clock set back since the last read never holds the next one off.
      const since = deps.now() - readAt
      if (since >= 0 && since < WITHDRAWAL_RECHECK_GAP_MS) return
      reading ??= read(wallet, account, token).finally(() => (reading = undefined))
      await within(reading, "withdrawalRecheck", { signal })
    },
  })
}
