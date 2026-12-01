/**
 * A session's Tasks and parts, built over its core: `openSession` takes them through its deps, so
 * the Session imports no feature. Each front wires the domains that have not moved here itself.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractSyncTarget } from "@obsidion/sdk"
import {
  WalletSyncCoordinator,
  balanceScope,
  createTagForwardResolver,
  claimSponsorRail,
  createWalletSyncSource,
  RAIL_REGISTERED,
  transferScan,
  type RegistryTagResolution,
  type SponsorRide,
  type SessionCore,
  type SessionFeatures,
  type TransferScan,
  type WalletSyncCoordinatorOptions,
} from "@obsidion/front-core/headless"
import { feeWork, type FeesPage, type FeeWork } from "./fees/fpcRefuel"
import {
  operationsWork,
  type OperationsPage,
  type OperationsWork,
} from "./operations/operationsTasks"
import {
  chainPass,
  noSweep,
  paylinkSweep,
  type ChainPassDeps,
  type PaylinkSweep,
} from "./paylink/paylinkTasks"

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
  /** The ClaimFPC instance and payer an account's sponsored batches last rode, if any yet. */
  sponsorRide(acting: AztecAddress): SponsorRide | undefined
}

/** The account's chain sync and sent-link sweep, which the front's account work builds over. */
export interface AccountScan {
  scan: TransferScan
  paylinks: PaylinkSweep
}

/** The Tasks, named Tasks and parts of each domain a front still wires itself. */
export type FrontWork = Omit<SessionFeatures, "parts"> & {
  parts: Omit<SessionFeatures["parts"], "paylinkSweep" | "refreshTransfers" | "oweFpcRefuel">
}

/** What the shared Tasks read of the front's page. */
export type SessionPage = FeesPage & OperationsPage

/** The shared Tasks the builder hands the front to list where they run, and the refuel's owe. */
export interface SharedWork {
  fees: FeeWork
  operations: OperationsWork
}

/**
 * A front's part of a session. A signed-in session builds the account's scan and sweep through
 * `account`, once. The front lists their Tasks, and the shared Tasks in `shared`, where they run:
 * the Runtime starts its Tasks in the order listed.
 */
export type SessionFront = (
  core: SessionCore,
  account: (reads: AccountReads) => AccountScan,
  shared: SharedWork,
) => FrontWork

/** Builds a session's Tasks and parts over its core, with `front` wiring its own domains. */
export function sessionTasks(page: SessionPage, front: SessionFront) {
  return (core: SessionCore): SessionFeatures => {
    const fees = feeWork(page)
    let account: AccountScan | undefined
    const work = front(core, (reads) => (account = accountScan(core, reads)), {
      fees,
      operations: operationsWork(core, page),
    })
    const scan = account?.scan
    return {
      ...work,
      // Assigned, not spread: a spread would read every part the front builds on its first read.
      parts: Object.assign(work.parts, {
        paylinkSweep: account?.paylinks ?? noSweep(),
        refreshTransfers: scan ? () => scan.refresh() : null,
        oweFpcRefuel: fees.oweFpcRefuel,
      }),
      close() {
        work.close()
        account?.scan.dispose()
      },
    }
  }
}

function accountScan(core: SessionCore, reads: AccountReads): AccountScan {
  const { deps, db, transfers, withdrawals, operations, milestones, wake } = core
  const { wallet, contractService } = deps
  const { account, token } = reads
  const scan = transferScan({
    now: deps.page.now,
    wallet,
    account,
    token,
    contractService,
    tag: () => core.identity.get().value?.handle,
    endpointScope: reads.endpointScope,
    visible: deps.visible,
    coordinator: ({ wallet, account, token, contractService }, readBalances) => {
      const warmContracts = paymentWarmTargets({
        account: account.getAddress(),
        token: AztecAddress.fromStringUnsafe(token.metadata.address),
        ride: () => reads.sponsorRide(account.getAddress()),
        railFpc: async () =>
          (await claimSponsorRail({ wallet, contractService }, RAIL_REGISTERED)).sponsor.fpcAddress,
      })
      return new WalletSyncCoordinator({
        source: createWalletSyncSource({
          readBalances,
          prepareToken: async () => void (await token.getTokenContract()),
          warmContracts,
          wallet,
          tokenAddress: token.metadata.address,
          accountAddress: account.getAddress().toString(),
          contractService,
        }),
        db,
        transactionStore: transfers,
        operations,
        tags: createTagForwardResolver(reads.resolveTag),
        contacts: reads.contactsByL2(),
        token: token.metadata,
        balance: {
          store: reads.balanceStore,
          scope: balanceScope(deps.page.config.network, account.getCompleteAddress().toString()),
          tokenAddress: token.metadata.address,
        },
        transactions: reads.transactions(),
        withdrawals: withdrawals.list,
        milestones,
      })
    },
  })
  const paylinks = paylinkSweep(
    { wallet, account, token, contractService },
    chainPass({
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

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    /** A full transfer scan now, settled once a pass begun after the call ends; null for a visitor. */
    refreshTransfers: (() => Promise<void>) | null
  }
}

/**
 * What a send syncs beyond the token the scan syncs for the account, in the order a warm-up syncs
 * it: the account, then the ClaimFPC the account's batches rode last, else the registered rail's
 * current one. A payer other than the account is a scope of the send beside it, so each contract,
 * the token too, syncs for both. The current ClaimFPC is read once, and again after a failed read.
 */
export function paymentWarmTargets(deps: {
  account: AztecAddress
  token: AztecAddress
  ride: () => SponsorRide | undefined
  railFpc: () => Promise<AztecAddress>
}): () => (() => Promise<ContractSyncTarget | undefined>)[] {
  let current: Promise<AztecAddress | undefined> | undefined
  const currentFpc = () =>
    (current ??= deps.railFpc().catch((err: unknown) => {
      current = undefined
      console.warn("[warm-up] could not read the registered rail's ClaimFPC", err)
      return undefined
    }))
  return () => {
    const ride = deps.ride()
    const scopes =
      ride?.payer && !ride.payer.equals(deps.account) ? [ride.payer, deps.account] : [deps.account]
    const at = (contractAddress: AztecAddress | undefined) =>
      contractAddress && { contractAddress, scopes }
    return [
      async () => at(deps.account),
      async () => at(ride?.fpcAddress ?? (await currentFpc())),
      async () => (scopes.length > 1 ? at(deps.token) : undefined),
    ]
  }
}
