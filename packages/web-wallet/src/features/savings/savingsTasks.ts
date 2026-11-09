import { useSyncExternalStore } from "react"
import {
  bestEffort,
  readSavingsPrice,
  service,
  task,
  tupleField,
  within,
  type Milestones,
  type QueryEntry,
  type QueryFactory,
  type QueryState,
  type ReadonlyStore,
  type SavingsPrice,
  type SavingsSource,
  type Service,
  type Task,
  memoryStore,
} from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import type { ContractService, ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"
import { l1PublicClient } from "../../config/oxideTuple"
import type { PageFacts } from "../../session/pageChain"
import type { rescanWithdrawals } from "../withdraw/withdrawGateway"
import type { savingsRescanToken } from "./savingsGateway"

/** How long a failed read of the deployment, or a failed replay, waits before it tries again. */
export const SAVINGS_RETRY_MS = 30_000
const RETRY = { baseMs: SAVINGS_RETRY_MS, maxMs: SAVINGS_RETRY_MS }

type Ready = [ObsidionWallet, ObsidionAccount, TokenService, ContractService]
type Inputs<T> = { [K in keyof T]: Service<T[K]> }

/** Savings over the account and Main's token; null where the profile has no sUSDS deployment. */
export const openSavingsSource = (
  from: Inputs<Ready>,
  open: (...ready: Ready) => Promise<SavingsSource | null>,
) =>
  service("savings", { from, retry: RETRY }, (ready, signal) =>
    within(open(...ready), "savings", { signal }),
  )

/** How often the vault's share price is read while something shows it. */
export const SAVINGS_PRICE_INTERVAL_MS = 60_000

/** The vault's share price on L1; null where the profile has no Savings. */
export async function readChainSavingsPrice(
  { config, chain }: PageFacts,
  signal: AbortSignal,
): Promise<SavingsPrice | null> {
  const tuple = await chain.savingsTuple.read(signal)
  if (!tuple) return null
  const vault = await chain.savingsVault(tupleField(tuple, "portal")).read(signal)
  return readSavingsPrice(l1PublicClient(config), vault, { l1ChainId: config.l1ChainId })
}

/**
 * The vault's share price: read after the first balance, then every minute while subscribed and
 * the page shows. A read finds it stale after a minute. A failed read keeps the last price.
 */
export const savingsPrices = (
  query: QueryFactory,
  milestones: Pick<Milestones, "after">,
  read: (signal: AbortSignal) => Promise<SavingsPrice | null>,
) =>
  query<[], SavingsPrice | null>("savingsPrice", {
    poll: SAVINGS_PRICE_INTERVAL_MS,
    load: async (signal) => {
      if (!(await milestones.after({ firstBalance: true }, signal)))
        throw new WalletError("aborted", "the session ended before its first balance")
      return read(signal)
    },
    stale: SAVINGS_PRICE_INTERVAL_MS,
  })()

/** The share price a move out's tray line names; a failed read is logged and names none. */
export const exitSharePrice = async (price: Pick<QueryEntry<SavingsPrice | null>, "read">) =>
  (await bestEffort("unknown", price.read()))?.sharePrice

/** A visitor's: it holds no Savings. */
export const NO_PRICE: ReadonlyStore<QueryState<SavingsPrice | null>> = memoryStore<
  QueryState<SavingsPrice | null>
>({ status: "ready", value: null, refreshing: false }).readonly

/** The latest replay on this page: the account it ran for and whether it ended clean. */
// eslint-disable-next-line no-restricted-syntax -- ZKM-1629
const replayed = memoryStore<{ account: string; complete: boolean } | undefined>(undefined)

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
  needs: Inputs<{
    wallet: ObsidionWallet
    account: ObsidionAccount
    token: TokenService
    savings: SavingsSource | null
  }>,
  milestones: Pick<Milestones, "mark">,
  chain: {
    rescan: ReturnType<typeof rescanWithdrawals>
    savingsToken: ReturnType<typeof savingsRescanToken>
  },
): Task {
  return task("savingsMovesReplay", {
    needs,
    after: { firstBalance: true, depositsReplayed: { whenCatchingUp: 0 } },
    every: "once",
    backoff: RETRY,
    async run({ wallet, account, token, savings, signal }) {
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
          await within(savings.settle(), "savings settle", { signal })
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
