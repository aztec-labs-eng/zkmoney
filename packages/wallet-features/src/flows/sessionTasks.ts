/**
 * A session's Tasks and parts, built over its core: `openSession` takes them through its deps, so
 * the Session imports no feature. Each front wires the domains that have not moved here itself.
 */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  WalletSyncCoordinator,
  balanceScope,
  createTagForwardResolver,
  claimSponsorRail,
  createWalletSyncSource,
  RAIL_REGISTERED,
  transferScan,
  type RegistryTagResolution,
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
  /**
   * Whether a payment looks near. While it does, each synced scan read also syncs the account
   * contract and the ClaimFPC, so the payment finds them synced. Without it, a scan syncs only the token.
   */
  paymentNear?(): boolean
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
      // The registered rail's ClaimFPC, which a send rides: read once, and again after a failed read.
      // ponytail: a payer's scope and a retired generation's ClaimFPC stay cold.
      let fpc: Promise<AztecAddress | undefined> | undefined
      const warmContracts = async () => {
        if (!reads.paymentNear?.()) return []
        const address = await (fpc ??= claimSponsorRail(
          { wallet, contractService },
          RAIL_REGISTERED,
        ).then(
          ({ sponsor }) => sponsor.fpcAddress,
          () => {
            fpc = undefined
            return undefined
          },
        ))
        return address ? [account.getAddress(), address] : [account.getAddress()]
      }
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
