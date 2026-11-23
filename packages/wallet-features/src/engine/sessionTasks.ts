/**
 * A session's Tasks and parts, built over its core: `openSession` takes them through its deps, so
 * the Session imports no feature. Each front passes the engine it runs and wires the domains that
 * have not moved here itself.
 */
import type {
  RegistryTagResolution,
  SessionCore,
  SessionFeatures,
  TransferScan,
  TransferScanDeps,
  WalletSyncCoordinatorOptions,
  balanceScope,
  createTagForwardResolver,
  createWalletSyncSource,
  transferScan,
} from "@obsidion/front-core/headless"
import {
  chainPass,
  noSweep,
  paylinkSweep,
  type ChainPassDeps,
  type PaylinkEngine,
  type PaylinkSweep,
} from "./paylink/paylinkTasks"

/**
 * What the builder and the shared Tasks run of front-core and the SDK. Each front passes its own,
 * so this package loads neither: Hermes cannot load them.
 */
export interface SessionEngine extends PaylinkEngine {
  transferScan: typeof transferScan
  createWalletSyncSource: typeof createWalletSyncSource
  createTagForwardResolver: typeof createTagForwardResolver
  balanceScope: typeof balanceScope
  /** front-core's `WalletSyncCoordinator` over `options`. */
  syncCoordinator(
    options: WalletSyncCoordinatorOptions,
  ): ReturnType<TransferScanDeps["coordinator"]>
}

/** What the account's scan and link sweep read of the front that wires them. */
export interface AccountReads
  extends Pick<ChainPassDeps, "secretKey" | "endpointScope" | "linkFor"> {
  account: NonNullable<SessionCore["account"]>
  token: NonNullable<SessionCore["token"]>
  balanceStore: NonNullable<SessionCore["balanceStore"]>
  /** What a tag names, read from a fresh manifest: the contact cache never vouches for a sender. */
  resolveTag(tag: string): Promise<RegistryTagResolution>
  /** The account's contacts, by the L2 address a sender pays from. */
  contactsByL2(): WalletSyncCoordinatorOptions["contacts"]
  /** The rows a pending transfer may sit in: it settles wherever it sits, even past the newest. */
  transactions(): WalletSyncCoordinatorOptions["transactions"]
}

/** The account's chain sync and sent-link sweep, which the front's account work builds over. */
export interface AccountScan {
  scan: TransferScan
  paylinks: PaylinkSweep
}

/** The Tasks, named Tasks and parts of each domain a front still wires itself. */
export type FrontWork = Omit<SessionFeatures, "parts"> & {
  parts: Omit<SessionFeatures["parts"], "paylinkSweep">
}

/**
 * A front's part of a session. A signed-in session builds the account's scan and sweep through
 * `account`, once, and the front lists their Tasks where they run: the Runtime starts its Tasks in
 * the order listed.
 */
export type SessionFront = (
  core: SessionCore,
  account: (reads: AccountReads) => AccountScan,
) => FrontWork

/** Builds a session's Tasks and parts over its core, with `front` wiring its own domains. */
export function sessionTasks(engine: SessionEngine, front: SessionFront) {
  return (core: SessionCore): SessionFeatures => {
    let account: AccountScan | undefined
    const work = front(core, (reads) => (account = accountScan(engine, core, reads)))
    return {
      ...work,
      // Assigned, not spread: a spread would read every part the front builds on its first read.
      parts: Object.assign(work.parts, { paylinkSweep: account?.paylinks ?? noSweep(engine) }),
      close() {
        work.close()
        account?.scan.dispose()
      },
    }
  }
}

function accountScan(engine: SessionEngine, core: SessionCore, reads: AccountReads): AccountScan {
  const { deps, db, transfers, withdrawals, operations, milestones, wake } = core
  const { wallet, contractService } = deps
  const { account, token } = reads
  const scan = engine.transferScan({
    now: deps.page.now,
    wallet,
    account,
    token,
    contractService,
    tag: () => core.identity.get().value?.handle,
    endpointScope: reads.endpointScope,
    visible: deps.visible,
    coordinator: ({ wallet, account, token, contractService }, readBalances) =>
      engine.syncCoordinator({
        source: engine.createWalletSyncSource({
          readBalances,
          prepareToken: async () => void (await token.getTokenContract()),
          wallet,
          tokenAddress: token.metadata.address,
          accountAddress: account.getAddress().toString(),
          contractService,
        }),
        db,
        transactionStore: transfers,
        operations,
        tags: engine.createTagForwardResolver(reads.resolveTag),
        contacts: reads.contactsByL2(),
        token: token.metadata,
        balance: {
          store: reads.balanceStore,
          scope: engine.balanceScope(
            deps.page.config.network,
            account.getCompleteAddress().toString(),
          ),
          tokenAddress: token.metadata.address,
        },
        transactions: reads.transactions(),
        withdrawals: withdrawals.list,
        milestones,
      }),
  })
  const paylinks = paylinkSweep(
    engine,
    { wallet, account, token, contractService },
    chainPass(engine, {
      transfers,
      paylinks: core.paylinks,
      operations,
      db,
      secretKey: reads.secretKey,
      endpointScope: reads.endpointScope,
      linkFor: reads.linkFor,
    }),
    wake,
  )
  return { scan, paylinks }
}
