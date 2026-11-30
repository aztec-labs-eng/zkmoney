// The signed-in account's Session: front-core's stores and the shared Tasks, over the mobile page.
import { CLAIM_FPC_FUNDING } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createChainReads,
  createClock,
  createRequests,
  createSubscriptionChecks,
  balanceScope,
  bestEffort,
  broadcastState,
  chainClock,
  createClaims,
  derived,
  fixed,
  keyedService,
  memoryStore,
  mergedRows,
  openSession,
  openSipaDiscovery,
  openSipaKeys,
  pageFpcRefuel,
  pageSpeedupEstimator,
  pageTokenServices,
  reorg,
  resolverDeployments,
  rotationView,
  SAVINGS_ESTIMATE_TICK_MS,
  savingsMoveTimings,
  selectEntry,
  sipaBroadcasts,
  sponsoredRail,
  stageIdentity,
  syncCatchUp,
  task,
  tokenMetadata,
  trackerRails,
  UpgradeActivity,
  withdrawalReads,
  withFeePayer,
  type AddressScreener,
  type BalanceEntry,
  type Claims,
  type DepositTokensConfig,
  type FeePayerEntry,
  type Page,
  type ReadonlyStore,
  type Requests,
  type RecordSet,
  type RegistryTagResolution,
  type Session,
  type SipaProcessingState,
  type SponsorSession,
  type SubscriptionChecks,
  type TeeSignerSource,
  type TrackerRails,
  type Transaction,
} from "@obsidion/front-core/headless"
import { absent, refuse } from "../platform/mobilePlatform"
import { markWalletOpened } from "../platform/walletStore"
import { walletOpenedReport } from "@obsidion/wallet-features/flows/identity/walletOpenedReport"
import { acrossEscrowFactory, acrossExit, type Features } from "@obsidion/config-client"
import {
  acrossBridgeOut,
  bridgeOutQueries,
} from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import { acrossBridge, bridgeChainClients } from "@obsidion/wallet-features/flows/walletChains"
import { createContactsByL2 } from "@obsidion/wallet-features/flows/contacts/inboxPorts"
import { broadcastGate } from "@obsidion/wallet-features/flows/broadcasts/broadcastGate"
import { slotExecutor } from "@obsidion/wallet-features/flows/broadcasts/slotExecutor"
import { createSipaAddresses } from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { sipaPipeline } from "@obsidion/wallet-features/flows/deposit/sipaTasks"
import {
  activityReads,
  contactActivity,
  feedBase,
  feedSources,
} from "@obsidion/wallet-features/flows/feedSources"
import { slotGrids } from "@obsidion/wallet-features/flows/pageChain"
import { sessionTasks, type SessionFront } from "@obsidion/wallet-features/flows/sessionTasks"
import {
  rescanWithdrawals,
  withdrawalRescan,
  type WithdrawAuth,
} from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import type {
  PaylinkSession,
  PendingDepositsDevice,
} from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import {
  normalizePubkeyHex,
  type AlphaAuthProvider,
  type createNode,
  type ObsidionAccount,
  type ObsidionWallet,
  type RecoveredPaylinkParams,
  type RecoveryMetadata,
  type TokenService,
} from "@obsidion/sdk"
import type { EngineBalance } from "../protocol"

/** Front-core's page, with what a Session reads of it beside. */
export type MobilePage = ReturnType<typeof mobilePage>

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    page: MobilePage
    auth: MobileAuth
    subscriptionChecks: SubscriptionChecks
    device: ReadonlyStore<PendingDepositsDevice>
    accountSync: AccountSync
    requests: Requests
    /** The page's claims of paylinks, which a claim flow reads (`src/app/linkClaim.ts`). */
    claims: Claims
    // A paylink's claim names these for a claim that funds a registration, which the page never makes.
    signup: PaylinkSession["signup"]
    registrationPayloads: PaylinkSession["registrationPayloads"]
    holdBroadcast: PaylinkSession["holdBroadcast"]
    registrationFront: PaylinkSession["registrationFront"]
  }
}

/** What the app reads of the account's chain sync. */
export interface AccountSync {
  /** The account's transfers, newest first, with this device's own sends as their Operations. */
  transactions: ReadonlyStore<RecordSet<Transaction>>
  balance: ReadonlyStore<EngineBalance | undefined>
  /** Settles once the balance read lands, or at once while the page is hidden. */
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
}

/** The signed-in passkey: its keys pay a sponsored send, and its secret makes a paylink. */
type MobileAuth = SponsorSession & Pick<WithdrawAuth, "getSecretKey">

/**
 * What a Session reads of `page` beyond front-core's page. Each read builds on its first use.
 * `deposits` names and orders the tokens a deposit address takes, as the profile lists them, and
 * `profileRollupVersion` is the profile's rollup, which tells a paylink made on a retired one.
 * `node` is the page's node client, which reads the rollup's slot grid.
 * `screener` checks a withdrawal's recipient against the policy oxide's relayer enforces.
 * `features` names the chains a withdrawal can land on beside Ethereum.
 */
export function mobilePage(
  page: Page,
  deposits: Pick<DepositTokensConfig, "assets" | "portals">,
  profileRollupVersion: string,
  node: ReturnType<typeof createNode>,
  screener: AddressScreener,
  features: Features,
) {
  const { query, now, visible, wallet, config } = page
  const bridgeChainClient = bridgeChainClients({ features })
  const reads = createChainReads(
    {},
    {
      query,
      client: page.chain.l1Client,
      now,
      bridgeChainClient,
      ensClient: () => null,
      recordedRowToken: refuse("recorded SIPA row"),
    },
    page.chain,
  )
  const across = acrossBridge({ features })
  const chain = {
    ...page.chain,
    holdings: reads.holdings,
    savingsPrices: reads.savingsPrices,
    withdrawalRails: () => rails(),
    ...withdrawalReads(page.chain.l1Client, query),
    // Only a withdrawal's finalize by hand or a swap's recovery reads it, and the page runs neither.
    teeSignerOfToken: refuse("token co-signer"),
    /** The Across escrow factory a burn from `tuple` pays; undefined where nothing bridges out. */
    acrossEscrowFactory: async (tuple: OxideEnvTuple) => {
      if (!across?.oxide.exit) return undefined
      const { deployment } = await page.chain.oxideDeployment.read()
      return acrossEscrowFactory(acrossExit(across, deployment), tuple)
    },
  }
  const facts = { config: { ...config, features }, chain }
  // The page bridges out of Main alone, so every token's deployment is the active one.
  const bridgeOut =
    across &&
    acrossBridgeOut(facts, {
      tupleOf: () => page.chain.oxideTuple.read(),
      client: bridgeChainClient,
    })
  const bridgeOutOf = (provider: string) => (provider === "across" ? bridgeOut ?? null : null)
  const rails = keyedService<[], TrackerRails | null>(
    "withdrawalRails",
    { retry: "manual" },
    async (_args, _inputs, signal) =>
      trackerRails(page.chain.l1Client(), await page.chain.oxideTuple.read(signal), bridgeOutOf),
  )
  const speedupEstimator = pageSpeedupEstimator(wallet, config)
  return {
    ...page,
    // The page holds no Savings and reads no retired rollup.
    config: {
      ...config,
      ...deposits,
      features,
      holdings: undefined,
      sourceRollups: undefined,
      profileRollupVersion,
    },
    chain,
    /** The chains a withdrawal lands on beside Ethereum, and their quotes: none without Across. */
    bridge: bridgeOutQueries(query, facts, { bridgeOut: bridgeOutOf }),
    screener,
    savingsMoveTiming: savingsMoveTimings(query, () => ({ wallet, speedupEstimator })),
    savingsEstimateClock: createClock(SAVINGS_ESTIMATE_TICK_MS, now, visible),
    tokenServices: pageTokenServices(wallet),
    /** The chain's seconds, which place a paylink's claim window. */
    chainClock: chainClock(query, wallet, now),
    /** The rollup's slot grid, which places the block that opens a paylink's claim window. */
    slotGrid: slotGrids(query, () => node),
    fpcRefuel: pageFpcRefuel(wallet, {
      publicClient: page.chain.l1Client,
      threshold: CLAIM_FPC_FUNDING[config.network].refuelBelow,
    }),
  }
}

/** The page keeps no deposit while a sweep processes it. */
const NOTHING_WAITS = memoryStore<ReadonlyMap<string, SipaProcessingState>>(new Map()).readonly
/** The page holds no Savings, so no move replay waits. */
const MOVES_REPLAYED = memoryStore(true).readonly

/**
 * Main's stored read as the app shows it: complete once read after the deposits settled. A read
 * stamped in the same millisecond may have started before it.
 */
export function shownBalance(
  read: BalanceEntry | undefined,
  settled: number | undefined,
  token: { symbol: string; decimals: number },
): EngineBalance | undefined {
  if (!read) return undefined
  return {
    atomic: read.atomic.toString(),
    ...token,
    complete: settled !== undefined && (read.readAt ?? 0) > settled,
  }
}

/**
 * From when a balance read holds every swept deposit: once the claim replayed them all and none
 * waits on L2, after the claim's last balance read.
 */
export function depositsSettled(
  replayed: boolean,
  deposits: { records: readonly { phase: string }[] },
  claimReadAt: number | undefined,
): number | undefined {
  if (!replayed || deposits.records.some((d) => d.phase === "pendingClaim")) return undefined
  return claimReadAt ?? 0
}

/** The page registers no name, so no signup holds funds. */
const NO_CUSTODY = memoryStore(false).readonly

/** The app adds no backup passkey and registers no name, so it owes neither broadcast. */
const OWES_NONE = { landed: async () => false, send: refuse("rotation or registration broadcast") }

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
    // The web Session's wiring in wallet-features' sessionFront.ts `views()`, which is private to it.
    const reads = activityReads(transfers, core.paylinks, core.operations)
    const requests = createRequests({
      db: core.db,
      // A request this device paid is paid by its send's operation.
      payments: derived(
        [mergedRows([reads.paying, reads.transfers]), core.sipaDeposits.view] as const,
        (rows, sipa) => ({
          rows: rows.records,
          deposits: sipa.records,
          loaded: rows.loaded && sipa.loaded,
          failed: rows.failed || sipa.failed,
        }),
      ),
    })
    const base = feedBase(
      requests,
      core.withdrawals,
      core.sipaDeposits,
      core.bridgeIns,
      NOTHING_WAITS,
      core.paylinks,
      core.operations,
      core.moves,
      MOVES_REPLAYED,
      {
        upgrades: core.rollup.upgrades,
        oldVersionWithdrawals: core.rollup.oldVersionWithdrawals(),
      },
      rotationView(core),
      page.wallClock,
    )
    const homeRows = mergedRows([transfers.view, reads.pending, reads.paying, reads.transfers])
    const transactions = mergedRows([transfers.where("time", { reverse: true }), reads.transfers])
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
    // What the deposit Tasks tell the shown balance: a clean replay, and a read after a claim.
    const replayed = memoryStore(false)
    const claimReadAt = memoryStore<number | undefined>(undefined)
    const sipaKeys = openSipaKeys(page, core.wallet, account, () => auth.getSecretKey())
    const sipaDiscovery = openSipaDiscovery(page, core.wallet, core.contractService)
    const subscriptionChecks = createSubscriptionChecks(page.query)
    /** The core with what a sponsored broadcast reads beside it. */
    const sponsored = {
      ...core,
      page,
      auth,
      subscriptionChecks,
      oweFpcRefuel: fees.oweFpcRefuel,
    }
    const wakeBroadcasts = () => void core.wake(broadcasts.task)
    const deposits = sipaPipeline({
      store: core.sipaDeposits,
      registrations: core.registrations,
      db: core.db,
      wallet: core.wallet,
      keys: sipaKeys,
      discovery: sipaDiscovery,
      deployments: resolverDeployments(page.query, page),
      account,
      token,
      milestones: {
        mark(milestone) {
          if (milestone === "depositsReplayed") replayed.set(true)
          milestones.mark(milestone)
        },
        progress: (of, done, total) => milestones.progress(of, done, total),
      },
      visible: page.visible,
      catchUp: core.deps.catchUp,
      custody: NO_CUSTODY,
      upgrades: core.rollup.upgrades,
      refreshBalance: () => {
        claimReadAt.set(page.now())
        return scan.refreshBalance()
      },
      wakeBroadcasts,
      page,
    })
    // ponytail: no pool of pre-broadcast addresses, so a background proof never runs unasked. Add
    // `sipaAddresses.pool` if handing out an address while its broadcast proves is too slow.
    const sipaAddresses = createSipaAddresses({
      page,
      store: core.sipaDeposits,
      wallet: core.wallet,
      keys: sipaKeys,
      discovery: sipaDiscovery,
      identity: core.identity,
      railPending: sponsoredRail(
        { wallet: core.wallet, account, contractService: core.contractService },
        sponsored,
      ),
      wakeBroadcasts,
      wake: core.wake,
    })
    const gate = broadcastGate(page.prover, page.now)
    const broadcasts = sipaBroadcasts<ObsidionWallet>({
      ...gate,
      executors: (wallet) => ({
        slot: slotExecutor(wallet, { ...sponsored, sipaKeys, sipaDiscovery }),
        rotation: OWES_NONE,
        registration: OWES_NONE,
      }),
      wallet: core.wallet,
      db: core.db,
      store: core.sipaDeposits,
      operations: core.operations,
      txState: broadcastState,
      now: page.now,
    })
    // A sign-out deletes the page's records, so each Session rebuilds the account's withdrawals.
    const rescan = rescanWithdrawals({
      store: core.withdrawals,
      deployment: () => page.chain.oxideTuple.read(),
      l1Symbol: async (address) => (await tokenMetadata(page, address)).symbol,
      wake: () => void core.wake(core.withdrawalTracker),
      readExecutor: page.chain.withdrawalExecutorAt,
      chain: page.chain,
      chainName: (chainId) =>
        acrossBridge(page.config)?.chains.find((c) => c.chainId === chainId)?.name,
    })
    const stops: (() => void)[] = []
    return {
      tasks: [
        scan.task,
        // The page holds no Savings, so Main is the only token to read.
        withdrawalRescan({ wallet: core.wallet, account, token }, rescan, async () => []),
        deposits.check,
        deposits.scan,
        deposits.claim,
        broadcasts.task,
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
        walletOpenedReport({
          account,
          database: core.deps.database,
          now: page.now,
          telemetry: page.platform.telemetry,
          markWalletOpened,
        }),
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
        subscriptionChecks,
        // Only the web's e2e funding parks deposits.
        device: memoryStore<PendingDepositsDevice>({ pendingDeposits: null }).readonly,
        requests,
        claims: createClaims(),
        signup: absent("signup"),
        // The page registers no name, so it signs no registration broadcast.
        registrationPayloads: new Map(),
        holdBroadcast: refuse("registration broadcast"),
        registrationFront: absent("registration rebuild"),
        reads,
        feedBase: base,
        homeRows,
        feed: feedSources(base, homeRows),
        contactActivity: contactActivity(
          transfers,
          reads,
          requests,
          core.withdrawals,
          core.sipaDeposits,
        ),
        sipaKeys,
        sipaDiscovery,
        sipaPipeline: deposits,
        sipaAddresses,
        // The page funds no deposit from a connected wallet.
        fundDeposit: refuse("deposit funding"),
        accountSync: {
          transactions,
          balance: derived(
            [balanceStore.view, core.sipaDeposits.view, replayed.readonly, claimReadAt.readonly],
            (records, deposits, done, readAt) =>
              shownBalance(
                selectEntry(records, main.scope, main.token.metadata.address),
                depositsSettled(done, deposits, readAt),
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
        // A fresh PXE misses the notes of the senders discovery registers until it has them.
        void bestEffort("scan.incomplete", sipaDiscovery().ready())
        // A broadcast waits out the user's own proof, then runs.
        stops.push(
          page.prover.state.subscribe(() => gate.busy() || void core.wake(broadcasts.task)),
        )
      },
      close: () => {
        for (const stop of stops) stop()
        sipaKeys.close()
        sipaDiscovery.close()
      },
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
  /** The passkey that signed in: its credential, its key, and every key the account lists. */
  passkey: { credentialId: string; pubkeyHex: string; passkeys: readonly string[] }
  /** The signed-in passkey's signer for the account of `passkeys`. */
  signerOver(passkeys: readonly string[]): AlphaAuthProvider
}

/** Where the Session keeps, under the account's prefix, which account pays on each ClaimFPC. */
const FEE_PAYER = "feePayer"

export interface MobileAuthDeps
  extends Pick<AccountSessionDeps, "keys" | "passkey" | "signerOver"> {
  database: Pick<MobilePage["database"], "get" | "write">
  prefix: string
  /** The signed-in account's address. */
  address: string
}

/**
 * The signed-in passkey's part of a Session. Its record lists every key the account has, so
 * front-core's `sponsorAccounts` pays a rotated account's batches through the earlier one-key
 * account that holds the ClaimFPC note, and records that account here. Only the passkey that signed
 * in signs: the phone opens no account with a backup passkey.
 */
export function mobileAuth({
  database,
  prefix,
  address,
  keys,
  passkey,
  signerOver,
}: MobileAuthDeps): MobileAuth {
  const key = prefix + FEE_PAYER
  const feePayers = async (reads: Pick<MobilePage["database"], "get">) => {
    const raw = await reads.get(key)
    return raw === undefined ? undefined : (JSON.parse(raw) as Record<string, FeePayerEntry>)
  }
  const signedIn = (credentialId: string) => {
    if (credentialId !== passkey.credentialId)
      throw new WalletError("invariant", "only the passkey that signed in acts on this device")
  }
  return {
    accountRecord: async (l2Address): Promise<RecoveryMetadata | undefined> => {
      if (l2Address.toLowerCase() !== address.toLowerCase()) return undefined
      const feePayer = await feePayers(database)
      return {
        credentialId: passkey.credentialId,
        l2Address: address,
        pubkey: passkey.pubkeyHex,
        // The phone signs in only with a passkey whose PRF derives the master key.
        isMskRoot: true,
        passkeySet: passkey.passkeys,
        ...(feePayer && { feePayer }),
      }
    },
    sessionKeys: async () => keys,
    getSecretKey: async () => keys.secretKey,
    providerFor: ({ credentialId, pubkeyHex, passkeys }) => {
      signedIn(credentialId)
      if (normalizePubkeyHex(pubkeyHex) !== normalizePubkeyHex(passkey.pubkeyHex))
        throw new WalletError("invariant", "the passkey that signed in has another key")
      return signerOver(passkeys)
    },
    recordFeePayer: async (credentialId, fpc, payer) => {
      signedIn(credentialId)
      await database.write(async (w) => {
        const record = {
          l2Address: address,
          pubkey: passkey.pubkeyHex,
          feePayer: await feePayers(w),
        }
        w.put(key, JSON.stringify(withFeePayer(record, fpc, payer)))
      })
    },
  }
}

/** Opens the Session of the account at `address`, over the records the page keeps for it. */
export async function openAccountSession(
  page: MobilePage,
  { account, token, keys, teeSignerSource, tag, sync, passkey, signerOver }: AccountSessionDeps,
): Promise<Session> {
  const address = account.getAddress().toString()
  const prefix = `activity/${address}/`
  await page.database.write(async (w) =>
    stageIdentity(w, prefix, { address, handle: tag, claimedAt: page.now() }),
  )
  const auth = mobileAuth({
    database: page.database,
    prefix,
    address,
    keys,
    passkey,
    signerOver,
  })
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
    custody: () => NO_CUSTODY,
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
