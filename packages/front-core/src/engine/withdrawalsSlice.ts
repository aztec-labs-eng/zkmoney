/**
 * A Session's withdrawals: the Store, the tracker that walks each record to done, the reorg pass
 * that reopens a burn the chain dropped, and an account's rescan, which rebuilds the records a fresh
 * device lacks from the account's own recovery events.
 */
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createWithdrawEventSource,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
  type WithdrawalExecutor,
} from "@obsidion/sdk"
import type { Address } from "viem"
import type { WithdrawalRecord } from "../core/services/bridge/types"
import {
  rebuildWithdrawals,
  type WithdrawalRescanDeps,
} from "../core/services/bridge/withdrawalRescan"
import { resolveWithdrawalWiring } from "../core/services/bridge/withdrawalWiring"
import type { ConfirmationListener } from "../core/services/coordination/ReorgMonitor"
import type { ChainFacts } from "../oxide/chainFacts"
import type { withdrawalReads } from "../oxide/executorReads"
import { portalDomainOfToken } from "../oxide/oxideToken"
import type { Database } from "./database"
import { WalletError } from "./errors"
import { reorg } from "./reorg"
import { task, within, type Task } from "./runtime"
import type { Service } from "./service"
import type { SessionCore, SessionSlice } from "./sessionCore"
import { createWithdrawals, type Withdrawals } from "./withdrawals"
import { withdrawalTracker, type TrackerRails } from "./withdrawalTracker"

const RESCAN_BACKOFF = { baseMs: 30_000, maxMs: 10 * 60_000 }

/** What a Session's withdrawals read beside its core. */
export interface WithdrawalsSliceDeps {
  /** The Session's scope of the page's Database. */
  db: Database
  now: () => number
  wallet: Service<Pick<ObsidionWallet, "node">>
  /** The manifest's withdrawal rails; null where it has none. */
  rails(): Promise<TrackerRails | null>
}

/** A Session's withdrawals and the tracker that walks each record to done. */
export interface WithdrawalsSlice {
  withdrawals: Withdrawals
  withdrawalTracker: Task
}

/**
 * Opens a Session's withdrawals Store at once, so its opens queue ahead of the core's, and returns
 * the slice that puts the tracker over the core's operations.
 */
export function withdrawalsSlice({
  db,
  now,
  wallet,
  rails,
}: WithdrawalsSliceDeps): SessionSlice<WithdrawalsSlice> {
  const withdrawals = createWithdrawals({ db, now })
  return ({ operations }) => ({
    withdrawals,
    withdrawalTracker: withdrawalTracker({ wallet, rails, store: withdrawals, operations, now }),
  })
}

/** An account's rescan of its withdrawals, once per Session. */
export interface AccountRescan {
  account: Service<ObsidionAccount>
  token: Service<TokenService>
  /** {@link rescanWithdrawals} over the Session's Store. */
  run: ReturnType<typeof rescanWithdrawals>
  /** The tokens beside Main whose burns it also rebuilds, such as Savings' share tokens. */
  shares(account: ObsidionAccount): Promise<RescanToken[]>
}

export interface WithdrawalTasksDeps {
  wallet: Service<ObsidionWallet>
  /** Hears each record a reorg pass reopens, fails or confirms again. */
  onOutcome: ConfirmationListener
  /** A visitor's Session has none. */
  rescan?: AccountRescan
}

/**
 * The Tasks over a Session's withdrawals beside the tracker: the reorg pass, which every Session
 * runs, a visitor's too, and an account's rescan.
 */
export function withdrawalTasks(
  session: Pick<SessionCore, "transfers" | "operations"> & WithdrawalsSlice,
  { wallet, onOutcome, rescan }: WithdrawalTasksDeps,
): Task[] {
  const { transfers, operations, withdrawals, withdrawalTracker: tracker } = session
  return [
    reorg({ wallet, transfers, withdrawals, operations, tracker, onOutcome }),
    ...(rescan ? [withdrawalRescan(wallet, rescan)] : []),
  ]
}

/** A token whose recovery events the rescan rebuilds burns from. */
export interface RescanToken {
  tokenService: Pick<TokenService, "fetchTokenInformation" | "getTokenContract">
  /** The deployment the token belongs to, stamped on its rebuilt records; Main's live one when absent. */
  tuple?: OxideEnvTuple
  /** Reads the terms of an executor the token's burns name; as a plain executor's when absent. */
  readExecutor?: (executor: Address) => Promise<WithdrawalExecutor>
  /** What the console calls this scan; the token's own symbol when absent. */
  label?: string
  /** The scan may not read every executor: the pass runs, then fails, so a later call scans again. */
  partial?: boolean
}

/** What a Session's rescans read and write beside the wallet and account each call names. */
export interface RescanDeps
  extends Pick<WithdrawalRescanDeps, "keep" | "chainName">,
    Pick<Parameters<typeof createWithdrawEventSource>[0], "onSighted"> {
  store: Withdrawals
  /** Runs the tracker over the records a rescan rebuilt. */
  wake(): void
  /** Rejects a pass that skipped a burn whose executor it could not read, after rebuilding the rest. */
  strict?: boolean
  /** Main's deployment, the L1 token's symbol, the portal's domain and each executor's terms. */
  chain: Pick<ChainFacts, "oxideTuple" | "tokenMetadata" | "tokenImmutablesOf" | "portalDomain"> &
    Pick<ReturnType<typeof withdrawalReads>, "withdrawalExecutorAt">
  /** Reads a token's recovery events; `createWithdrawEventSource` unless given. */
  events?: typeof createWithdrawEventSource
}

/**
 * Once per session and token: rebuild the records this browser lost from an account's own
 * recovery events on every token it holds, Savings' included, and wake the tracker for them.
 * Reading the events syncs PXE first, so a fresh device gets its whole history. Tokens run one at a
 * time; a token missing from an earlier call is scanned when a later call names it. A failed pass,
 * or one that skipped a burn whose executor it could not read, is dropped so a later call tries
 * again. Resolves to the records created.
 */
export function rescanWithdrawals(deps: RescanDeps, scan = rescanToken) {
  const passes = new Map<string, Promise<WithdrawalRecord[]>>()
  return async (
    wallet: ObsidionWallet,
    /** The account whose burns are read. */
    owner: string,
    tokens: RescanToken[],
  ): Promise<WithdrawalRecord[]> => {
    const rebuilt: WithdrawalRecord[] = []
    for (const token of tokens) {
      const key = token.tuple?.l2Token ?? "main"
      let pass = passes.get(key)
      if (!pass) {
        let skipped = false
        const forget = () => {
          if (passes.get(key) === made) passes.delete(key)
        }
        const skip = () => {
          skipped = true
          forget()
        }
        const made = scan(deps, wallet, owner, token, skip).then((records) => {
          if (token.partial || (deps.strict && skipped))
            throw new WalletError(
              "scan.incomplete",
              `rescan ${token.label ?? key} ran without every executor`,
            )
          return records
        })
        passes.set(key, made)
        made.catch(forget)
        pass = made
      }
      rebuilt.push(...(await pass))
    }
    return rebuilt
  }
}

/**
 * Rebuilds the withdrawals of Main and of each token `shares` names, once per session. A fresh
 * device gets a move out's burn from its share token, which the move's finalize by hand needs. A
 * failed pass retries, scanning only the tokens that failed.
 */
function withdrawalRescan(
  wallet: Service<ObsidionWallet>,
  { account, token, run: rescan, shares }: AccountRescan,
): Task {
  return task("withdrawalRescan", {
    needs: { wallet, account, token },
    after: { firstBalance: true, depositsReplayed: { whenCatchingUp: 0 } },
    every: "once",
    backoff: RESCAN_BACKOFF,
    async run({ wallet, account, token, signal }) {
      const owner = account.getAddress().toString()
      const tokens = [{ tokenService: token }, ...(await shares(account))]
      await within(rescan(wallet, owner, tokens), "withdrawalRescan", { signal })
    },
  })
}

async function rescanToken(
  deps: RescanDeps,
  wallet: ObsidionWallet,
  owner: string,
  {
    tokenService,
    tuple,
    label,
    readExecutor = (address) => deps.chain.withdrawalExecutorAt(address, "plain").read(),
  }: RescanToken,
  forget: () => void,
): Promise<WithdrawalRecord[]> {
  const token = await tokenService.fetchTokenInformation()
  const deployment = tuple ?? (await deps.chain.oxideTuple.read())
  const wiring = resolveWithdrawalWiring(deployment)
  if (!wiring) return []
  // The L1 token the burned amounts count, not the L2 token's own symbol.
  const { symbol: tokenSymbol } = await deps.chain
    .tokenMetadata(bridgeUnderlying(deployment) as Address)
    .read()
  // Reading the token's events runs its sync, which needs its immutables stored in this PXE.
  await tokenService.getTokenContract()
  const events = deps.events ?? createWithdrawEventSource
  const rebuilt = await rebuildWithdrawals({
    source: events({
      wallet,
      portal: await portalDomainOfToken(deps.chain, deployment.l2Token),
      accountAddress: owner,
      // Every executor the account's burns name, not only the one the bridge lists today.
      readExecutor: (address) =>
        readExecutor(address).catch((err: unknown) => {
          forget()
          throw err
        }),
      onSighted: deps.onSighted,
    }),
    store: deps.store,
    keep: deps.keep,
    chainName: deps.chainName,
    tokenSymbol,
    tokenDecimals: token.decimals,
    networkId: wallet.networkId,
    deployment: { portal: wiring.portal, l2Token: wiring.l2Token },
    report: ({ tokenSymbol, events, unknown, created, savingsMoves }) =>
      console.info(
        `[withdrawGateway] rescan ${
          label ?? tokenSymbol
        }: ${events} withdrawals, ${unknown} unknown, ${
          created.length
        } rebuilt (${savingsMoves} Savings moves)`,
      ),
  })
  // Most rebuilt burns settled long ago; until a pass reads that, their rows show in progress.
  if (rebuilt.length > 0) deps.wake()
  return rebuilt
}
