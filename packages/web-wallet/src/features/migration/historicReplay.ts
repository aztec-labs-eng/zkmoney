/**
 * Once per page, account and retired network: the account's activity on a retired rollup, read
 * through the source generation session the probe opened and filed into this rollup's stores the way
 * the live rollup's is. Transfers go through the transfer scanner; payment links through the source
 * wallet's own link rescan, writing this rollup's transaction store; withdrawals through its
 * withdrawal rescan and then this rollup's tracker; deposits through its deposit sync. Each kind runs
 * on its own, so one failing leaves the others, and a failed pass is forgotten so the next boot tries
 * it again. Every write runs while no account switch may commit.
 */
import { DEFAULT_DECIMALS, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type {
  OxideEnvTuple,
  SourceGenerationSession,
  SourceTransactionStore,
} from "@obsidion/core/types"
import {
  ContactStorage,
  createTagForwardResolver,
  replayHistoricDeposits,
  replayHistoricTransfers,
  replayHistoricWithdrawals,
  SIPADepositStore,
  TransactionStorage,
  WithdrawalStorage,
} from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import { getActiveStorageId, withSessionLock } from "../../platform/storage/activeStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { createContactsByL2 } from "../../platform/xmtp/adapters"
import { resolveTagForCommit } from "../contacts/registryResolution"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { ensureWithdrawalTracker } from "../withdraw/withdrawGateway"
import { sourceSipaScanParams, type SourceSipaScan } from "./sourceSipaSources"

export interface HistoricReplay {
  session: SourceGenerationSession
  tuple: OxideEnvTuple
  wallet: ObsidionWallet
  /** What finding the deployment's SIPAs needs. */
  sipa: Omit<SourceSipaScan, "chain" | "tuple">
}

const replays = new Map<string, Promise<unknown>>()

/** `run` once per page for `key`; a failed run is forgotten, so a later call tries again. */
function once(key: string, run: () => Promise<unknown>): Promise<unknown> {
  let pending = replays.get(key)
  if (!pending) {
    pending = run()
    replays.set(key, pending)
    pending.catch(() => {
      if (replays.get(key) === pending) replays.delete(key)
    })
  }
  return pending
}

export async function replayHistoricActivityOnce(o: HistoricReplay): Promise<void> {
  const { session, tuple, wallet } = o
  const storageId = getActiveStorageId()
  const identity = loadWalletIdentity()
  if (!storageId || !identity) return
  const scope = `${session.rollupAddress}\n${tuple.l2Token}\n${storageId}`
  const holdSession = <T>(fn: () => Promise<T>) =>
    withSessionLock(async () => {
      if (getActiveStorageId() !== storageId)
        throw new Error("the account changed during the history replay")
      return fn()
    })
  const common = {
    storage: webStorage,
    networkId: session.rollupAddress,
    token: tuple.l2Token,
    accountAddress: session.address,
    holdSession,
  }
  const token = { address: tuple.l2Token, symbol: WALLET_TOKEN_SYMBOL, decimals: DEFAULT_DECIMALS }
  const kinds: Record<string, () => Promise<unknown>> = {
    transfers: () =>
      replayHistoricTransfers({
        storage: webStorage,
        transactionStore: TransactionStorage.get(webStorage),
        tags: createTagForwardResolver(resolveTagForCommit),
        contacts: createContactsByL2(ContactStorage.get()),
        token,
        networkId: session.rollupAddress,
        context: {
          accountAddress: session.address,
          accountTag: identity.handle ?? session.address,
        },
        transfers: () => session.transfers({ tuple }),
        holdSession,
      }),
    // The source reads between its writes, so each write holds the session on its own.
    // ponytail: no done marker; after one pass the rescan's cursor sits at the source head, so a later
    // pass reads a reorg margin.
    paylinks: () =>
      session.paylinks({
        tuple,
        store: heldStore(TransactionStorage.get(webStorage), holdSession),
        cursor: {
          getItem: (key) => holdSession(() => webStorage.getItem(key)),
          setItem: (key, value) => holdSession(() => webStorage.setItem(key, value)),
        },
        linkBase: `${location.origin}/link#`,
      }),
    withdrawals: async () => {
      const created = await replayHistoricWithdrawals({
        ...common,
        store: WithdrawalStorage.get(webStorage),
        records: () => session.withdrawals({ tuple }),
      })
      if (!created?.length) return
      const tracker = await ensureWithdrawalTracker(wallet)
      for (const record of created) await tracker?.watch(record)
      tracker
        ?.syncOnce()
        .catch((err) => console.warn("[migration] replayed withdrawals pass failed", err))
    },
    deposits: () =>
      replayHistoricDeposits({
        ...common,
        store: SIPADepositStore.get(webStorage),
        records: async () =>
          session.deposits({ ...(await sourceSipaScanParams({ ...o.sipa, tuple })), token }),
      }),
  }
  await Promise.all(
    Object.entries(kinds).map(([kind, run]) =>
      once(`${kind}\n${scope}`, run).catch((error) =>
        console.warn(`[migration] ${kind} replay failed for ${tuple.portal}:`, error),
      ),
    ),
  )
}

/** The store's methods the source wallet's link rescan calls, each run under `hold`. */
function heldStore(
  store: TransactionStorage,
  hold: <T>(fn: () => Promise<T>) => Promise<T>,
): SourceTransactionStore {
  return {
    hasTxHash: (txHash) => hold(() => store.hasTxHash(txHash)),
    findByTxHash: (txHash) => hold(() => store.findByTxHash(txHash)),
    updateTransaction: (match, change) =>
      hold(() => store.updateTransaction(match as never, change as never)),
    addRecoveredPaylinkTransaction: (row) =>
      hold(() => store.addRecoveredPaylinkTransaction(row as never)),
    addRecoveredPaylinkPayout: (row) => hold(() => store.addRecoveredPaylinkPayout(row as never)),
  }
}
