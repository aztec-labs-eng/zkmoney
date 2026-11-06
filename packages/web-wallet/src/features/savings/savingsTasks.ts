import { useSyncExternalStore } from "react"
import { WalletError, bestEffort } from "@obsidion/core/errors"
import {
  memoryStore,
  resource,
  task,
  within,
  type Milestones,
  type Resource,
  type SavingsHolding,
  type SavingsPrice,
  type SavingsSource,
  type Task,
} from "@obsidion/front-core"
import type { ContractService, ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"
import { createExternalState } from "../../lib/externalState"
import type { rescanWithdrawals } from "../withdraw/withdrawGateway"
import type { savingsRescanToken } from "./savingsGateway"

/** How long a failed read of the deployment, or a failed replay, waits before it tries again. */
export const SAVINGS_RETRY_MS = 30_000
const RETRY = { baseMs: SAVINGS_RETRY_MS, maxMs: SAVINGS_RETRY_MS }

type Inputs = {
  wallet: Resource<ObsidionWallet>
  account: Resource<ObsidionAccount>
  token: Resource<TokenService>
}
type Ready = [ObsidionWallet, ObsidionAccount, TokenService, ContractService]
type Resources<T> = { [K in keyof T]: Resource<T[K]> }

/** Savings over the account and Main's token; null where the profile has no sUSDS deployment. */
export const savingsResource = (
  from: Resources<Ready>,
  open: (...ready: Ready) => Promise<SavingsSource | null>,
) =>
  resource("savings", { from, backoff: RETRY }, (ready, { signal }) =>
    within(open(...ready), "savings", { signal }),
  )

/** How often the vault's share price is read while the page shows. */
const SAVINGS_PRICE_INTERVAL_MS = 60_000

/**
 * The vault's share price, read after the first balance and then every minute: undefined before
 * the first read answers, null once it failed or without Savings. A later failure keeps the price.
 */
export function savingsPrice(savings: Resource<SavingsSource | null>) {
  const price = memoryStore<SavingsPrice | null | undefined>(undefined)
  return {
    price: price.readonly,
    task: task("savingsPrice", {
      needs: { savings },
      after: { firstBalance: true },
      every: SAVINGS_PRICE_INTERVAL_MS,
      async run({ savings, signal }) {
        const read = savings
          ? await bestEffort("unknown", within(savings.readPrice(), "savings price", { signal }))
          : undefined
        if (!signal.aborted) price.set(read ?? price.get() ?? null)
      },
    }),
  }
}

/** How often a pending move's deposit is looked for, shown or hidden. */
const SAVINGS_SETTLE_INTERVAL_MS = 30_000

/**
 * The Savings settle pass: adopts rebuilt burns and claims each pending move's deposit. It runs
 * after the first balance, on a wake, and every 30 s while `due` says a move waits on it. `passed`
 * holds whether the last pass ended clean.
 */
export function savingsSettle(savings: Resource<SavingsSource | null>, due: () => boolean) {
  const passed = memoryStore<boolean | undefined>(undefined)
  // The pass an aborted run left running: the next one waits for it, so no two claim at once.
  let running: Promise<boolean | undefined> = Promise.resolve(true)
  return {
    passed: passed.readonly,
    task: task("savingsSettle", {
      needs: { savings },
      after: { firstBalance: true },
      every: SAVINGS_SETTLE_INTERVAL_MS,
      whenHidden: SAVINGS_SETTLE_INTERVAL_MS,
      async run({ savings, woken, signal }) {
        if (!savings || !(woken || due())) return
        await within(running, "savings settle", { signal })
        running = bestEffort(
          "unknown",
          savings.settle().then(() => true),
        )
        const ok = await within(running, "savings settle", { signal })
        if (!signal.aborted) passed.set(ok ?? false)
      },
    }),
  }
}

/** A visitor's: it holds no Savings. */
export const NO_HOLDING = memoryStore<SavingsHolding>({ position: null, hydrated: false }).readonly

/** The latest replay on this page: the account it ran for and whether it ended clean. */
// eslint-disable-next-line no-restricted-syntax -- ZKM-1629
const replayed = createExternalState<{ account: string; complete: boolean } | undefined>(undefined)

/**
 * Whether this page replayed `account`'s Savings moves: undefined before a replay ended, false
 * while the latest one failed. Its milestone is marked either way, so it can't tell them apart.
 */
export function savingsMovesReplayed(account: string | undefined): boolean | undefined {
  const latest = replayed.get()
  return account && latest?.account === account.toLowerCase() ? latest.complete : undefined
}

export function useSavingsMovesReplayed(account: string | undefined): boolean | undefined {
  useSyncExternalStore(replayed.subscribe, replayed.get, replayed.get)
  return savingsMovesReplayed(account)
}

/**
 * Replays the moves this browser has no record of: both tokens' burns are rebuilt, then a settle
 * pass stores their deposits, which can be unspent. A catching-up balance waits for the first try.
 */
export function savingsMovesReplay(
  needs: Inputs & { savings: Resource<SavingsSource | null> },
  milestones: Pick<Milestones, "mark">,
  chain: {
    rescan: ReturnType<typeof rescanWithdrawals>
    savingsToken: ReturnType<typeof savingsRescanToken>
  },
  settle: ReturnType<typeof savingsSettle>,
): Task {
  return task("savingsMovesReplay", {
    needs,
    after: { firstBalance: true, depositsReplayed: { whenCatchingUp: 0 } },
    every: "once",
    backoff: RETRY,
    async run({ wallet, account, token, savings, signal, wake }) {
      let complete = false
      try {
        if (savings) {
          const owner = account.getAddress().toString()
          const rebuilt = Promise.all([
            chain.rescan(wallet, owner, [{ tokenService: token }]),
            chain
              .savingsToken(wallet, account)
              .then((savingsToken) =>
                savingsToken ? chain.rescan(wallet, owner, [savingsToken]) : [],
              ),
          ])
          await within(rebuilt, "savingsMovesReplay", { signal })
          await within(wake(settle.task), "savings settle", { signal })
          if (!settle.passed.get()) throw new WalletError("unknown", "the settle pass failed")
        }
        complete = true
      } finally {
        if (!signal.aborted) {
          milestones.mark("movesReplayed")
          replayed.set({ account: account.getAddress().toString().toLowerCase(), complete })
        }
      }
    },
  })
}
