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

/** About one block: a return to the front this soon after a read reads nothing. */
export const WITHDRAWAL_RECHECK_GAP_MS = 60_000

type Rescan = ReturnType<typeof rescanWithdrawals>

/**
 * Reads the account's withdrawals again every `every` ms while the app is in front, and once each
 * time it comes back to front, so a withdrawal made on another device reaches Activity and the
 * tracker without a new sign-in. Hidden, it pauses. Its first run reads through `first`, the
 * Session's one rescan, so it joins that pass. Only a run that ends clean moves the next run to a
 * `fresh` rescan, so an aborted or failed pass is joined or retried, never run twice at once.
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
    every?: number
  },
): Task {
  let rescan = deps.first
  let readAt = -Infinity
  return task("withdrawalRecheck", {
    needs,
    after: { firstBalance: true, depositsReplayed: { whenCatchingUp: 0 } },
    every: deps.every ?? WITHDRAWAL_RECHECK_MS,
    async run({ wallet, account, token, signal }) {
      if (deps.now() - readAt < WITHDRAWAL_RECHECK_GAP_MS) return
      const owner = account.getAddress().toString()
      const tokens = [{ tokenService: token }, ...(await deps.shares(account))]
      await within(rescan(wallet, owner, tokens), "withdrawalRecheck", { signal })
      readAt = deps.now()
      rescan = deps.fresh()
    },
  })
}
