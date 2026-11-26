// The signed-in account's Session: front-core's stores and the shared Tasks, over the mobile page.
import { CLAIM_FPC_FUNDING } from "@obsidion/core/constants"
import {
  createCatchUp,
  createChainReads,
  createClock,
  createSubscriptionChecks,
  highFees,
  keyedService,
  memoryStore,
  openSession,
  pageFpcRefuel,
  pageSpeedupEstimator,
  SAVINGS_ESTIMATE_TICK_MS,
  savingsMoveTimings,
  task,
  UpgradeActivity,
  type Page,
  type ReadonlyStore,
  type Session,
  type SponsorSession,
  type SubscriptionChecks,
  type TeeSignerSource,
  type TrackerRails,
} from "@obsidion/front-core/headless"
import { refuse } from "../platform/mobilePlatform"
import { sessionTasks, type SessionFront } from "@obsidion/wallet-features/flows/sessionTasks"
import type { PendingDepositsDevice } from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import type { WithdrawAuth } from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import type { ObsidionAccount, TokenService } from "@obsidion/sdk"

/** Front-core's page, with what a Session reads of it beside. */
export type MobilePage = ReturnType<typeof mobilePage>

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    page: MobilePage
    auth: MobileAuth
    subscriptionChecks: SubscriptionChecks
    device: ReadonlyStore<PendingDepositsDevice>
  }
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
    // The fee reads the web's Home warns on. The page reads only whether fees are above the ClaimFPC's cap.
    highFees: highFees(
      query,
      { network: config.network, publicClient: page.chain.l1Client },
      wallet,
    ),
    savingsMoveTiming: savingsMoveTimings(query, () => ({ wallet, speedupEstimator })),
    savingsEstimateClock: createClock(SAVINGS_ESTIMATE_TICK_MS, now, visible),
    fpcRefuel: pageFpcRefuel(wallet, {
      publicClient: page.chain.l1Client,
      threshold: CLAIM_FPC_FUNDING[config.network].refuelBelow,
    }),
  }
}

/**
 * The page's part of each Session: the shared refuel and operation Tasks, and what a sponsored send
 * reads. The page detects no registrations, so the Task the core wakes for one does nothing.
 */
const mobileFront =
  (page: MobilePage, auth: MobileAuth): SessionFront =>
  (_core, _account, { fees, operations }) => ({
    tasks: [operations.provingMarks, operations.settle, operations.interruptedSweep, fees.refuels],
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
    },
    started: () => {},
    close: () => {},
  })

export interface AccountSessionDeps {
  /** The account a sign-in built, which the Session holds. */
  account: ObsidionAccount
  /** Main's token, which the Session builds on. */
  token: TokenService
  /** The keys the account signs with, which a sponsored send's registration gate reads. */
  keys: NonNullable<Awaited<ReturnType<SponsorSession["sessionKeys"]>>>
  teeSignerSource: TeeSignerSource
}

/** Opens the Session of the account at `address`, over the records the page keeps for it. */
export function openAccountSession(
  page: MobilePage,
  { account, token, keys, teeSignerSource }: AccountSessionDeps,
): Session {
  const address = account.getAddress().toString()
  const auth: MobileAuth = {
    // No record names a payer: the account pays its own batches.
    accountRecord: async () => undefined,
    sessionKeys: async () => keys,
    getSecretKey: async () => keys.secretKey,
    providerFor: refuse("backup passkey"),
    recordFeePayer: refuse("fee payer record"),
  }
  return openSession({
    namespace: { id: address, prefix: `activity/${address}/` },
    database: page.database,
    leaving: page.leaving,
    wallet: page.wallet,
    contractService: page.contractService,
    visible: page.visible,
    catchUp: createCatchUp(),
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
    features: sessionTasks(page, mobileFront(page, auth)),
    page,
  })
}
