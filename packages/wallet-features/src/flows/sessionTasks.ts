import {
  accountScanner,
  balanceScope,
  createTagForwardResolver,
  createWalletSyncSource,
  transferScan,
  type RegistryTagResolution,
  type SessionCore,
  type SessionFeatures,
  type TransferEventsDeps,
  type TransferScan,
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

export interface AccountReads
  extends Pick<ChainPassDeps, "secretKey" | "endpointScope" | "linkFor"> {
  account: NonNullable<SessionCore["account"]>
  token: NonNullable<SessionCore["token"]>
  balanceStore: NonNullable<SessionCore["balanceStore"]>
  resolveTag(tag: string): Promise<RegistryTagResolution>
  contactsByL2(): TransferEventsDeps["contacts"]
}

export interface AccountScan {
  scan: TransferScan
  paylinks: PaylinkSweep
}

export type FrontWork = Omit<SessionFeatures, "parts"> & {
  parts: Omit<SessionFeatures["parts"], "paylinkSweep" | "refreshTransfers" | "oweFpcRefuel">
}

export type SessionPage = FeesPage & OperationsPage

export interface SharedWork {
  fees: FeeWork
  operations: OperationsWork
}

export type SessionFront = (
  core: SessionCore,
  account: (reads: AccountReads) => AccountScan,
  shared: SharedWork,
) => FrontWork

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
  const { deps, db, transfers, operations, milestones, wake } = core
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
    scanner: ({ wallet, account, token, contractService }, readBalances) =>
      accountScanner({
        source: createWalletSyncSource({
          readBalances,
          prepareToken: async () => void (await token.getTokenContract()),
          wallet,
          tokenAddress: token.metadata.address,
          accountAddress: account.getAddress().toString(),
          contractService,
        }),
        db,
        now: deps.page.now,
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
        milestones,
      }),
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
      now: deps.page.now,
    }),
    wake,
  )
  return { scan, paylinks }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    refreshTransfers: (() => Promise<void>) | null
  }
}
