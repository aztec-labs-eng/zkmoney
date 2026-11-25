// The signed-in account's Session: front-core's stores and the shared Tasks, over the mobile page.
import { CLAIM_FPC_FUNDING } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  createChainReads,
  createClock,
  createSubscriptionChecks,
  balanceScope,
  derived,
  fixed,
  keyedService,
  memoryStore,
  mergedRows,
  openSession,
  operationRows,
  pageFpcRefuel,
  pageSpeedupEstimator,
  reorg,
  SAVINGS_ESTIMATE_TICK_MS,
  savingsMoveTimings,
  selectEntry,
  stageIdentity,
  syncCatchUp,
  task,
  UpgradeActivity,
  type Page,
  type ReadonlyStore,
  type RecordSet,
  type RegistryTagResolution,
  type Session,
  type SponsorSession,
  type SubscriptionChecks,
  type TeeSignerSource,
  type TrackerRails,
  type Transaction,
} from "@obsidion/front-core/headless"
import { refuse } from "../platform/mobilePlatform"
import { createContactsByL2 } from "@obsidion/wallet-features/flows/contacts/inboxPorts"
import { sessionTasks, type SessionFront } from "@obsidion/wallet-features/flows/sessionTasks"
import type { PendingDepositsDevice } from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import type { WithdrawAuth } from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import type { ObsidionAccount, RecoveredPaylinkParams, TokenService } from "@obsidion/sdk"
import type { EngineBalance } from "../protocol"
import { depositReplay, shownBalance, type DepositPass } from "./depositReplay"

/** Front-core's page, with what a Session reads of it beside. */
export type MobilePage = ReturnType<typeof mobilePage>

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    page: MobilePage
    auth: MobileAuth
    subscriptionChecks: SubscriptionChecks
    device: ReadonlyStore<PendingDepositsDevice>
    accountSync: AccountSync
  }
}

/** What the app reads of the account's chain sync. */
export interface AccountSync {
  /** The account's transfers, newest first, with this device's own sends as their Operations. */
  transactions: ReadonlyStore<RecordSet<Transaction>>
  balance: ReadonlyStore<EngineBalance | undefined>
  refresh(): Promise<void>
}

/** What the account's sync reads of the sign-in that opened it. */
export interface AccountSyncDeps {
  /** Main's symbol and decimals, which the shown balance carries. */
  display: { symbol: string; decimals: number }
  /** A fresh registry read of a name, for the names a transfer carries. */
  resolveTag(tag: string): Promise<RegistryTagResolution>
  /** A rebuilt link's address. */
  linkFor(params: RecoveredPaylinkParams): string
  replayDeposits(signal: AbortSignal, reread: () => Promise<void>): Promise<DepositPass>
}

/** The signed-in passkey: its keys pay a sponsored send, and its secret makes a paylink. */
type MobileAuth = SponsorSession & Pick<WithdrawAuth, "getSecretKey">

/** What a Session reads of `page` beyond front-core's page. Each read builds on its first use. */
export function mobilePage(page: Page) {
  const { query, now, visible, wallet, config } = page
  const reads = createChainReads(
    {},
    {
      query,
      client: page.chain.l1Client,
      now,
      bridgeChainClient: refuse("bridge chain"),
      ensClient: () => null,
      recordedRowToken: refuse("recorded SIPA row"),
    },
    page.chain,
  )
  // The page makes no withdrawals, so the tracker has none to read.
  const noRails = keyedService<[], TrackerRails | null>(
    "withdrawalRails",
    { retry: "manual" },
    async () => null,
  )
  const speedupEstimator = pageSpeedupEstimator(wallet, config)
  return {
    ...page,
    // The page holds no Savings and reads no retired rollup.
    config: { ...config, holdings: undefined, sourceRollups: undefined },
    chain: {
      ...page.chain,
      holdings: reads.holdings,
      savingsPrices: reads.savingsPrices,
      withdrawalRails: () => noRails(),
    },
    savingsMoveTiming: savingsMoveTimings(query, () => ({ wallet, speedupEstimator })),
    savingsEstimateClock: createClock(SAVINGS_ESTIMATE_TICK_MS, now, visible),
    fpcRefuel: pageFpcRefuel(wallet, {
      publicClient: page.chain.l1Client,
      threshold: CLAIM_FPC_FUNDING[config.network].refuelBelow,
    }),
  }
}

/**
 * The page's part of each Session. The page detects no registrations, so the Task the core wakes
 * for one does nothing.
 */
const mobileFront =
  (
    page: MobilePage,
    auth: MobileAuth,
    /** Main, and the account's scope of the balance store, where the scan writes Main's read. */
    main: { token: TokenService; scope: string },
    sync: AccountSyncDeps,
  ): SessionFront =>
  (core, accountScan, { fees, operations }) => {
    const { account, balanceStore, contacts, transfers, milestones } = core
    if (!account || !balanceStore || !contacts)
      throw new WalletError("invariant", "the Session has no account")
    // Built already: the Session's token waits for a payment, which connects the TEE signer.
    const token = fixed("scanToken", main.token)
    const transactions = mergedRows([
      transfers.where("time", { reverse: true }),
      derived([core.operations.view], (ops) => operationRows(ops)),
    ])
    const { scan, paylinks } = accountScan({
      account,
      token,
      balanceStore,
      resolveTag: sync.resolveTag,
      contactsByL2: () => createContactsByL2(contacts),
      transactions: () => transactions,
      endpointScope: () => undefined,
      secretKey: () => auth.getSecretKey(),
      linkFor: sync.linkFor,
    })
    const deposits = depositReplay({
      now: page.now,
      replay: sync.replayDeposits,
      refreshBalance: () => scan.refreshBalance(),
      replayed: () => milestones.mark("depositsReplayed"),
    })
    return {
      tasks: [
        scan.task,
        deposits.task,
        paylinks.task,
        reorg({
          wallet: core.wallet,
          transfers,
          withdrawals: core.withdrawals,
          operations: core.operations,
          tracker: core.withdrawalTracker,
          onOutcome: () => {},
        }),
        operations.provingMarks,
        operations.settle,
        operations.interruptedSweep,
        fees.refuels,
      ],
      named: {
        registrationDetection: task("registrationDetection", {
          needs: {},
          every: "once",
          run: async () => {},
        }),
      },
      parts: {
        auth,
        subscriptionChecks: createSubscriptionChecks(page.query),
        // Only the web's e2e funding parks deposits.
        device: memoryStore<PendingDepositsDevice>({ pendingDeposits: null }).readonly,
        accountSync: {
          transactions,
          balance: derived([balanceStore.view, deposits.completeSince], (records, since) =>
            shownBalance(
              selectEntry(records, main.scope, main.token.metadata.address),
              since,
              sync.display,
            ),
          ),
          async refresh() {
            void core.wake(paylinks.task)
            await scan.refreshBalance()
          },
        },
      },
      // The page holds no Savings and reads no older version, so nothing waits on their replay.
      started: () => {
        milestones.mark("movesReplayed")
        milestones.mark("oldVersionsRead")
      },
      close: () => {},
    }
  }

export interface AccountSessionDeps {
  /** The account a sign-in built, which the Session holds. */
  account: ObsidionAccount
  /** Main's token, which the Session builds on. */
  token: TokenService
  /** The keys the account signs with, which a sponsored send's registration gate reads. */
  keys: NonNullable<Awaited<ReturnType<SponsorSession["sessionKeys"]>>>
  teeSignerSource: TeeSignerSource
  /** The account's @tag, which the scan records as its side of a transfer. */
  tag: string
  sync: AccountSyncDeps
}

/** Opens the Session of the account at `address`, over the records the page keeps for it. */
export async function openAccountSession(
  page: MobilePage,
  { account, token, keys, teeSignerSource, tag, sync }: AccountSessionDeps,
): Promise<Session> {
  const address = account.getAddress().toString()
  const prefix = `activity/${address}/`
  await page.database.write(async (w) =>
    stageIdentity(w, prefix, { address, handle: tag, claimedAt: page.now() }),
  )
  const auth: MobileAuth = {
    // No record names a payer: the account pays its own batches.
    accountRecord: async () => undefined,
    sessionKeys: async () => keys,
    getSecretKey: async () => keys.secretKey,
    providerFor: refuse("backup passkey"),
    recordFeePayer: refuse("fee payer record"),
  }
  return openSession({
    namespace: { id: address, prefix },
    database: page.database,
    leaving: page.leaving,
    wallet: page.wallet,
    contractService: page.contractService,
    visible: page.visible,
    // The transfer scan holds this one while it catches up, and Activity reads it.
    catchUp: syncCatchUp,
    teeSignerSource,
    sinceLoad: () => performance.now(),
    // No older build of the app kept records anywhere else.
    storagePrefixes: { root: "legacy/", sipaSlots: "legacy/sipa-slots/" },
    openedAddress: () => address,
    custody: () => memoryStore(false).readonly,
    signIn: {
      storageId: address,
      auth: refuse("auth service"),
      createToken: async () => token,
      handoff: account,
    },
    rollup: {
      upgrades: UpgradeActivity.get({ getItem: async () => null, setItem: refuse("upgrade runs") }),
      oldVersionWithdrawals: () => memoryStore({ records: [], hydrated: true }).readonly,
    },
    features: sessionTasks(
      page,
      mobileFront(
        page,
        auth,
        {
          token,
          scope: balanceScope(page.config.network, account.getCompleteAddress().toString()),
        },
        sync,
      ),
    ),
    page,
  })
}
