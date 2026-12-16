/**
 * The Tasks that list in Activity a rotated wallet's history from before its backup passkey, which
 * stays on the previous one-key account.
 */
import type { Holding } from "@obsidion/core/oxide"
import {
  createCatchUp,
  createTagForwardResolver,
  isMoveBurn,
  previousAccountFind,
  previousAccountHistory,
  previousAccountScan,
  rebuildPaylinks,
  transferEvents,
  type Session,
  type Task,
} from "@obsidion/front-core/headless"
import { PaylinkService, createTransferEventSource } from "@obsidion/sdk"
import type { AccountReads } from "../sessionTasks"
import { rescanWithdrawals, type RescanDeps } from "../withdraw/withdrawGateway"
import type { PreviousAccountWatcher } from "./previousAccountWatcher"

export interface PreviousAccountTaskDeps {
  watcher: Pick<PreviousAccountWatcher, "locate" | "readHistory" | "registeredAddress">
  session: Pick<
    Session,
    "db" | "transfers" | "paylinks" | "identity" | "wallet" | "contractService" | "page"
  >
  /** The account scan's reads, which the previous account's scan shares. */
  reads: Omit<AccountReads, "balanceStore" | "lastFeeSponsor">
  rescan: RescanDeps
}

/** Finds the previous account, then reads its deposits, burns, paylinks and transfers. */
export function previousAccountTasks(deps: PreviousAccountTaskDeps): Task[] {
  const { watcher, session, reads } = deps
  const { account, token } = reads
  const { db, transfers, page, wallet, contractService } = session
  // Move burns stay out: their deposits were paid to the previous account, so nothing here can
  // claim them. `deployed` is read before each scan. The previous account's burns are not this
  // account's sightings.
  let deployed: readonly Holding[] = []
  const previousRescan = rescanWithdrawals({
    ...deps.rescan,
    onSighted: undefined,
    keep: (burn) => !isMoveBurn(burn, deployed),
    strict: true,
  })
  return [
    previousAccountFind({ wallet, account, find: (ready) => watcher.locate(ready) }),
    previousAccountHistory({ wallet, account, read: (ready) => watcher.readHistory(ready) }),
    previousAccountScan({
      now: page.now,
      wallet,
      account,
      token,
      contractService,
      previousAccount: (ready) => watcher.registeredAddress(ready),
      tag: () => session.identity.get().value?.handle,
      endpointScope: reads.endpointScope,
      scanner: ({ wallet, token, contractService }, address) =>
        transferEvents({
          source: createTransferEventSource({
            wallet,
            tokenAddress: token.metadata.address,
            accountAddress: address,
            contractService,
          }),
          db,
          now: page.now,
          transactionStore: transfers,
          tags: createTagForwardResolver(reads.resolveTag),
          contacts: reads.contactsByL2(),
          token: token.metadata,
          // Its rows land live: the account's own scan holds the activity skeleton.
          catchUp: createCatchUp(),
        }),
      links: async ({ wallet, account, token, contractService }, address, signal) => {
        const masterSecret = await reads.secretKey()
        if (!masterSecret) return false
        const { complete } = await rebuildPaylinks({
          source: createTransferEventSource({
            wallet,
            tokenAddress: token.metadata.address,
            accountAddress: address,
            contractService,
          }),
          accountAddress: address,
          masterSecret,
          networkId: wallet.networkId,
          endpointScope: reads.endpointScope(),
          signal,
          paylinkService: new PaylinkService(wallet, account, token, contractService),
          linkFor: reads.linkFor,
          store: transfers,
          links: session.paylinks,
          now: page.now,
          db,
          token: token.metadata,
        })
        return complete
      },
      burns: async ({ wallet, token }, address) => {
        deployed = (await page.chain.holdings.read()).holdings
        return previousRescan(wallet, address, [{ tokenService: token }])
      },
    }),
  ]
}
