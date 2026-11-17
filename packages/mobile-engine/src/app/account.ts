// Accounts over the booted wallet: what sign-in reads the chain through, the account in the PXE,
// its token, the deposits it replays and what it pays.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Features, HoldingWords } from "@obsidion/config-client"
import { CLAIM_FPC_FUNDING, type Network } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"
import {
  boundRails,
  claimSipaDeposits,
  createBalanceStore,
  createCatchUp,
  createChainFacts,
  createChainReads,
  createMoveStore,
  createSubscriptionChecks,
  createOxideL1Reader,
  createOxideTeeSignerSource,
  fleetSignerConnector,
  deploymentScanRange,
  deploymentScans,
  deriveBootstrapKey,
  derived,
  deriveStealthKey,
  fixed,
  fpcRefuels,
  keyedService,
  memoryStore,
  moveQuotes,
  openMoves,
  openSessionCore,
  openTeeSigner,
  paylinkVoucherAvailable,
  RAIL_REGISTERED,
  RAIL_VOUCHER,
  registeredRailSponsor,
  resolveTagViaRegistry,
  rollupScanFloor,
  savingsLine,
  scanSipaDeposits,
  setupSipaDiscovery,
  simulateSwapRoute,
  sipaRows,
  swapQuotes,
  trackerRails,
  vaultSwapQuotes,
  vaultSwapTargets,
  withdrawalExecutor,
  withdrawalReads,
  within,
  type AddressScreener,
  type ChainReadsConfig,
  type Database,
  type EnsClient,
  type ExecutorTerms,
  type MovesPage,
  type OxideIdentityDeps,
  type Prover,
  type QueryFactory,
  type ReadonlyStore,
  type RegisteredRailDeps,
  type Task,
} from "@obsidion/front-core"
import {
  claimSponsorRail,
  DEFAULT_CONTRACTS,
  FpcRefuelService,
  PaylinkService,
  TokenService,
  WebAuthnAlphaAuthProvider,
  predictAccountAddressLocally,
  readClaimFpcIdentityCatalog,
  sipaNullifierHidingKey,
  type FpcRefuelTarget,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { defineChain, type Address, type Hex, type PublicClient } from "viem"
import type { NativeSign } from "../platform/host"
import type { PasskeyAssertion } from "../protocol"
import type { FoundAccount, OpenedAccount } from "./engine"
import { failureOf } from "./failure"
import { openActivity } from "./activity"
import { mainFigure } from "./balance"
import { openContacts } from "./contacts"
import { accountMoves, openSavingsTasks, pagePlatform, tokenCoSigners } from "./moves"
import { openPayments, paylinkUrl } from "./payments"
import { feePayerAccounts, ownAddresses } from "./feePayer"
import { openRecipients } from "./recipients"
import { openSavings } from "./savings"
import { signIn, type SignInChain, type SignedIn } from "./signIn"
import { sponsorMined } from "./sponsorMined"
import { passkeySigner } from "./signer"
import { withdrawFacts, type WithdrawQuoteReads } from "./withdraw"
import { openWithdrawBurn } from "./withdrawBurn"

/** The booted wallet and what named its chain. */
export interface WalletContext {
  wallet: ObsidionWallet
  /** For the reads a sign-in waits on: it gives up within seconds. */
  l1: PublicClient
  /** For log scans, which a public RPC answers slowly. */
  l1Scans: PublicClient
  l1RpcUrl: string
  nodeUrl: string
  network: Network
  l1ChainId: number
  /** The rollup version the boot checks settled on. */
  rollupVersion: string
  oxide: OxideEnvProfile
  /** The features document's, or none when it could not be read. */
  features: Features
  /** The web wallet a link the account makes opens in. */
  linkOrigin: string
  /** The profile's Savings portals and the holdings it lists. */
  savings: ChainReadsConfig
  /** What the profile calls each holding it lists. */
  holdingCopy: Readonly<Record<string, HoldingWords>>
  /** Each account's records and the L1 scans, which the web wallet keeps on disk too. */
  saved: Database
  /** The build's screener: none where the build screens no address. */
  screener: AddressScreener
  /** The L1's ENS client, or null on a chain with no ENS registry. */
  ens: EnsClient | null
}

/** The page's own primitives, which every reader and store here is built over. */
export interface PageDeps {
  query: QueryFactory
  now: () => number
  /** Whether the page shows: the transfer scan's refreshes read only then. */
  visible: ReadonlyStore<boolean>
  /** Ms since the page loaded: when each of an account's Milestones is reached. */
  sinceLoad: () => number
  /** The page's one prover: every send of the wallet takes its turn on it. */
  prover: Prover
  sign?: NativeSign
}

/** Past the minute one connect is given: the service waits without end for a deployment that names no enclave. */
const TEE_READY_MS = 90_000
/** As long as the web wallet's sheet waits on the voucher check: a stalled read must not pin it. */
const VOUCHER_CHECK_MS = 8_000

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** A chain read the page never makes. */
const unread = (what: string) => (): never => {
  throw new WalletError("invariant", `the page reads no ${what}`)
}

const required = <K extends keyof OxideEnvTuple>(tuple: OxideEnvTuple, field: K) => {
  const value = tuple[field]
  if (!value) throw new WalletError("config.invalid", `the Oxide deployment names no ${field}`)
  return value
}

/** Signs accounts in on `ctx`'s wallet, and tells the sdk where a token's immutables are read. */
export function openAccounts(ctx: WalletContext, page: PageDeps) {
  const { wallet, l1, l1Scans, network, l1ChainId } = ctx
  const contracts = wallet.contractService
  const chain = createChainFacts(
    { network, oxideProfile: ctx.oxide },
    { query: page.query, client: () => l1 },
  )
  TokenService.setImmutablesSource((token) => chain.tokenImmutablesOf(token.toString()).read())
  const l1Chain = defineChain({
    id: l1ChainId,
    name: "L1",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [ctx.l1RpcUrl] } },
  })
  const coSigners = tokenCoSigners(chain, fleetSignerConnector(ctx.l1RpcUrl, l1Chain))
  const { withdrawalExecutorAt, executorPortalAt, swapSimulator } = withdrawalReads(
    () => l1,
    page.query,
  )
  // The holdings and their prices, which is all the page reads of them.
  const reads = createChainReads(
    ctx.savings,
    {
      query: page.query,
      client: () => l1,
      now: page.now,
      database: ctx.saved,
      bridgeChainClient: unread("bridge chain"),
      ensClient: () => null,
      broadcasterArtifact: unread("broadcaster artifact"),
      recordedRowToken: unread("SIPA row token"),
    },
    chain,
  )
  const executorTerms = (tuple: OxideEnvTuple) =>
    withdrawalExecutor({ withdrawalExecutorAt }, tuple)
  const recipients = openRecipients({
    query: page.query,
    screener: ctx.screener,
    l1,
    l1ChainId,
    ens: ctx.ens,
    failure: failureOf,
  })
  // The release search reads L1's logs. The page bridges out to no other chain.
  const withdrawalRails = keyedService(
    "withdrawalRails",
    { retry: "manual" },
    async (_args, _inputs, signal) =>
      trackerRails(l1Scans, await chain.oxideTuple.read(signal), undefined),
  )
  const subscriptions = createSubscriptionChecks(page.query)
  /** The page's ClaimFPC refuel check, at the network's threshold, as the web wallet's is. */
  const fpcRefuel = fixed(
    "fpcRefuel",
    new FpcRefuelService(wallet, wallet.node, l1Scans, {
      threshold: CLAIM_FPC_FUNDING[network].refuelBelow,
    }),
  )

  /** What names an account on Ethereum, for this rollup alone: every ClaimFPC generation it publishes. */
  const identity = async (tuple: OxideEnvTuple) => {
    const { rollupVersion } = ctx
    const bindings = await readClaimFpcIdentityCatalog(wallet, contracts)
    return {
      reader: createOxideL1Reader(l1),
      registry: required(tuple, "registry") as Address,
      rollupVersion,
      catalog: bindings.map((binding) => ({
        fpcAddress: binding.fpcAddress,
        accountFactory: binding.accountFactory as Address,
        namePortal: binding.namePortal as Address,
        rollupVersion,
      })),
    } satisfies OxideIdentityDeps
  }

  const signInChain = async (tuple: OxideEnvTuple): Promise<SignInChain> => ({
    deriveAddress: async (msk, passkeys) =>
      (await wallet.deriveAccountAddress(msk, passkeys)).toString(),
    identity: await identity(tuple),
    ensDomain: required(tuple, "ensDomain"),
  })

  /**
   * What the registered rail reads for `account`, which the sign-in's keys sign for: the chain, the
   * name the account holds, the portal's message about it and who pays its batches.
   */
  const railDeps = (
    tuple: OxideEnvTuple,
    found: SignedIn,
    account: ObsidionAccount,
    accounts: RegisteredRailDeps["accounts"],
  ): RegisteredRailDeps => {
    const owns = (other: ObsidionAccount) =>
      same(other.getAddress().toString(), account.getAddress().toString())
    return {
      subscriptionChecks: subscriptions,
      wallet,
      contractService: contracts,
      accounts,
      ownsAccount: async (other) => owns(other),
      keys: async (other) => {
        if (!owns(other))
          throw new WalletError("invariant", "the signed-in keys sign for no other account")
        return { secretKey: found.msk, pubkeyHex: `0x${found.pubkeyHex}` }
      },
      generations: () => identity(tuple),
      token: async () => required(tuple, "l2Token"),
      gateChain: () => ({
        publicClient: l1Scans,
        portal: ctx.oxide.portal as Hex,
        l1ChainId,
        scanFloor: (rollupVersion) => rollupScanFloor(chain, l1Scans, rollupVersion),
      }),
    }
  }

  /** The ClaimFPC a batch of the account's rides on the registered rail, as the web wallet's does. */
  const registeredSponsor = async (rail: RegisteredRailDeps) => {
    const loaded = await claimSponsorRail(wallet, contracts, RAIL_REGISTERED)
    if (loaded.rail.gate !== "registration") {
      throw new WalletError(
        "config.invalid",
        `the ${RAIL_REGISTERED} rail gates on ${loaded.rail.gate}, which this page cannot satisfy`,
      )
    }
    return registeredRailSponsor(rail, {
      ...loaded,
      railName: RAIL_REGISTERED,
      accounts: await rail.accounts(loaded.sponsor),
    })
  }

  /** A signer over the app's passkey of `pubkeyHex`, for the account of `passkeys`, through `sign`. */
  const signerOver =
    (sign: NativeSign | undefined) => (pubkeyHex: string, passkeys: readonly string[]) => {
      const key = Buffer.from(pubkeyHex, "hex")
      return new WebAuthnAlphaAuthProvider(
        key.subarray(0, 32),
        key.subarray(32),
        passkeySigner(sign, key),
        passkeys,
      )
    }

  /**
   * The account in the PXE, with its token. A fresh PXE holds neither the senders the account's
   * notes are tagged by nor the token's immutables, and reads a balance of zero without them.
   */
  const open = async (
    tuple: OxideEnvTuple,
    found: SignedIn,
    credentialId: string,
    wake: (task: Task) => void,
  ): Promise<OpenedAccount> => {
    const prompting = memoryStore(false)
    const native = page.sign
    const sign: NativeSign | undefined =
      native &&
      (async (hash) => {
        prompting.set(true)
        try {
          return await native(hash)
        } finally {
          prompting.set(false)
        }
      })
    const signerFor = signerOver(sign)
    const provider = signerFor(found.pubkeyHex, found.passkeys)
    const account = await wallet.createObsidionAccount(found.msk, provider)
    const recipient = account.getAddress()

    const mainToken = required(tuple, "l2Token")
    await TokenService.ensureImmutablesStored(
      wallet,
      contracts,
      AztecAddress.fromStringUnsafe(mainToken),
    )
    const sponsorFpc = await contracts.getContractAddress(DEFAULT_CONTRACTS.claimFpc)
    await setupSipaDiscovery({
      pxe: wallet.pxe as never,
      node: wallet.node as never,
      scans: deploymentScans(page.query, () => l1Scans, ctx.saved),
      publicClient: l1Scans,
      tuple,
      network,
      ...(sponsorFpc && { sponsorFpc }),
    })
    const main = await TokenService.create(wallet, account)
    const { address: mainAddress, symbol, decimals } = await main.fetchTokenInformation()
    // A sweep is stored on the token of the row it settled on, which can be another than Main's.
    const others = keyedService<[string], TokenService>(
      "tokenService",
      { retry: "manual", key: (l2Token) => [l2Token.toLowerCase()] },
      ([l2Token]) => TokenService.create(wallet, account, AztecAddress.fromStringUnsafe(l2Token)),
    )
    const tokenFor = (l2Token: string) =>
      same(l2Token, mainToken) ? Promise.resolve(main) : others(l2Token).ready()

    // One scope per account, as a web wallet Session's namespace is.
    const db = ctx.saved.scoped(`obsidion.${recipient.toString()}.`)
    // First, so its open queues before the other Stores': the stored figure shows first.
    const balances = createBalanceStore({ db, now: page.now })
    const movesPage: MovesPage = {
      chain: {
        holdings: reads.holdings,
        holdingPrice: reads.holdingPrice,
        oxideTuple: chain.oxideTuple,
        txAmountCap: chain.txAmountCap,
        portalTuple: chain.portalTuple,
        withdrawalExecutorAt,
        executorPortalAt,
        teeSignerOfToken: coSigners,
      },
      config: { holdings: ctx.savings.holdings, network, l1ChainId },
      tokenServices: (_account, l2Token) => others(l2Token),
    }
    const savingsMoves = accountMoves(movesPage)
    const withdrawals = savingsMoves.withdrawals({
      db,
      now: page.now,
      wallet,
      account,
      token: main,
      chain: { ...chain, withdrawalExecutorAt },
      rails: () => withdrawalRails().ready(),
    })
    // The scan's: a scan that rebuilds history before the first balance opens the boot sync.
    const catchUp = createCatchUp()
    const core = openSessionCore({
      db,
      now: page.now,
      sinceLoad: page.sinceLoad,
      catchUp,
      account: true,
      slice: withdrawals.slice,
    })
    const figure = mainFigure(
      balances,
      { network, completeAddress: account.getCompleteAddress().toString(), mainAddress },
      core.milestones.sync,
      page.now,
    )
    const store = core.sipaDeposits
    const moves = createMoveStore(db)
    /** Whether the boot sync's move replay is in, or its wait ran out. */
    const movesReplayed = memoryStore(false)
    void core.milestones
      .after({ movesReplayed: true })
      .then((over) => over && movesReplayed.set(true))
    const masterNullifierHidingKey = await sipaNullifierHidingKey(account)
    const stealthPublicKey = deriveStealthKey(found.msk).publicKey
    const recoveryAccount = predictAccountAddressLocally(
      required(tuple, "accountFactory") as Address,
      deriveBootstrapKey(found.msk).address,
    )

    // A sign-in and a balance need none of these, so each exists once a payment asks for it.
    const teeWanted = memoryStore(false)
    const teeSigner = openTeeSigner(
      createOxideTeeSignerSource({
        l1RpcUrl: ctx.l1RpcUrl,
        l1Chain,
        getTuple: () => tuple,
        oxideClient: () => contracts.getOxideClient(),
      }),
      teeWanted,
    )
    const connected = async () => {
      teeWanted.set(true)
      // A payment connects now, where the service would wait out its backoff after a failure.
      if (teeSigner.get().status === "failed") teeSigner.retry()
      return within(teeSigner.ready(), "TEE signer", { ms: TEE_READY_MS })
    }
    const rail = railDeps(
      tuple,
      found,
      account,
      feePayerAccounts({
        wallet,
        subscriptionChecks: subscriptions,
        found,
        credentialId,
        acting: account,
        signer: provider,
        signerFor,
        db: ctx.saved.scoped(`feePayer/${recipient.toString()}/`),
      }),
    )
    const owedRefuels = memoryStore<ReadonlyMap<string, FpcRefuelTarget>>(new Map())
    /** Who pays each of the account's batches, and what a mined one owes: its payments' and its burns'. */
    const sponsorship = {
      sponsor: () => registeredSponsor(rail),
      sponsorMined: sponsorMined({ subscriptions, account, owed: owedRefuels }),
    }
    const paylinks = keyedService<[], PaylinkService>(
      "paylinks",
      { retry: "manual" },
      async () =>
        new PaylinkService(wallet, account, main, contracts, undefined, await connected()),
    )
    const registry = {
      publicClient: l1,
      manifestUrl: ctx.oxide.manifestUrl,
      portal: ctx.oxide.portal,
      network,
      ...(ctx.oxide.expectedGitSha && { expectedGitSha: ctx.oxide.expectedGitSha }),
    }
    const resolveTag = (tag: string) => resolveTagViaRegistry(tag, { ...registry, tuple })
    const book = core.contacts
    const { operations } = core
    const payments = openPayments({
      node: wallet.node,
      account,
      token: main,
      prepare: async () => main.setTeeSigner(await connected()),
      ...sponsorship,
      paylinks: () => paylinks().ready(),
      voucherAvailable: async () =>
        (await bestEffort(
          "unknown",
          within(
            paylinkVoucherAvailable({ wallet, contractService: contracts, account }),
            "voucher check",
            { ms: VOUCHER_CHECK_MS },
          ),
        )) === true,
      voucherRail: async () => (await claimSponsorRail(wallet, contracts, RAIL_VOUCHER)).sponsor,
      resolveTag,
      contacts: book,
      msk: found.msk,
      ...(found.tag && { tag: found.tag }),
      networkId: wallet.networkId,
      linkOrigin: ctx.linkOrigin,
      now: page.now,
    })

    const activity = openActivity({
      db,
      now: page.now,
      transfers: core.transfers,
      links: core.paylinks,
      catchUp,
      visible: page.visible,
      balance: { store: balances, scope: figure.scope },
      milestones: core.milestones,
      wallet,
      account,
      token: main,
      info: { address: mainAddress, symbol, decimals },
      contracts,
      deposits: store,
      operations,
      withdrawals: core.withdrawals,
      moves,
      movesReplayed: movesReplayed.readonly,
      l1ChainId,
      masterSecret: found.msk,
      ...(found.tag && { tag: found.tag }),
      network,
      nodeUrl: ctx.nodeUrl,
      resolveTag,
      contacts: book,
      linkFor: (params) => paylinkUrl(ctx.linkOrigin, params),
    })
    const services = { wallet: fixed("wallet", wallet), account: fixed("account", account) }
    const savings = savingsLine(
      {
        page: { config: { holdings: ctx.savings.holdings, network }, chain: reads },
        moves,
        withdrawals: core.withdrawals,
      },
      services.account,
      balances,
    )
    // One for the account: its Tasks and its move flow's quotes go through it.
    const ports = savingsMoves.ports({
      ...services,
      token: fixed("token", main),
      contractService: fixed("contractService", contracts),
      withdrawals: core.withdrawals,
      withdrawalTracker: core.withdrawalTracker,
      operations,
      moves,
      db,
      wake,
      page: { now: page.now, prover: page.prover },
      balances: balances.view,
      platform: pagePlatform({ secret: found.msk, l1: l1Scans, recoveryAccount, sponsorship }),
    })
    // A paylink's token is priced on no deployment here: the page pays no paylink out to L1.
    const withdrawQuotes: WithdrawQuoteReads = {
      executor: page.query<[], ExecutorTerms>("withdrawalExecutorTerms", {
        load: () => executorTerms(tuple),
      })(),
      swap: swapQuotes(page.query, {
        active: () => Promise.resolve(tuple),
        token: () => Promise.reject(new WalletError("invariant", "the page prices no paylink")),
        simulate: (args, on) =>
          simulateSwapRoute(args, on, { swapSimulator, executor: executorTerms }),
      }),
    }
    const burnWithdrawal = openWithdrawBurn({
      token: main,
      account,
      prepare: async () => main.setTeeSigner(await connected()),
      ...sponsorship,
      chain: { ...chain, withdrawalExecutorAt },
      l1,
      session: {
        wallet: fixed("wallet", wallet),
        withdrawals: core.withdrawals,
        operations,
        db,
        page: { now: page.now, prover: page.prover },
        wake,
        withdrawalTracker: core.withdrawalTracker,
      },
    })
    const contacts = openContacts({
      book,
      transactions: activity.transactions,
      // A save commits to what a fresh manifest names, as the web wallet's does.
      resolveFresh: (tag) => resolveTagViaRegistry(tag, registry),
    })

    return {
      ...payments,
      activity,
      refuels: fpcRefuels({
        owed: owedRefuels,
        refuel: fpcRefuel,
        prover: page.prover,
        now: page.now,
      }),
      services: { wallet, account, token: main, contractService: contracts },
      contacts,
      balance: { view: figure.view, store: balances, symbol, decimals },
      operations,
      milestones: core.milestones,
      withdrawals: core.withdrawals,
      withdrawalTasks: withdrawals.tasks(core),
      savings: openSavings({ config: { holdings: ctx.savings.holdings }, chain: reads }, savings),
      moves: {
        line: savings,
        words: ctx.holdingCopy,
        quote: moveQuotes(page.query, ports),
        vaultSwapQuote: vaultSwapQuotes(page.query, ports),
        vaultSwapTargets: derived([boundRails(ports)], vaultSwapTargets),
        txAmountCap: (portal) => chain.txAmountCap(portal as Address),
        portal: tuple.portal,
        commands: openMoves({ db, moves, withdrawals: core.withdrawals, now: page.now, ports }),
      },
      savingsTasks: openSavingsTasks({
        ...services,
        db,
        moves,
        withdrawals: core.withdrawals,
        now: page.now,
        holdings: reads.holdings,
        shareToken: (l2Token) => others(l2Token).ready(),
        scan: activity.scan,
        milestones: core.milestones,
        ports: () => ports,
      }),
      withdrawQuotes,
      prompting: prompting.readonly,
      burnWithdrawal,
      recipients,
      async readWithdrawFacts(signal) {
        const [{ deployment }, txAmountCap] = await Promise.all([
          chain.oxideDeployment.read(signal),
          chain.txAmountCap(tuple.portal as Address).read(signal),
        ])
        const { features } = ctx
        return withdrawFacts({ network, l1ChainId, features, deployment, tuple, txAmountCap })
      },
      node: wallet.node,
      address: recipient.toString(),
      ...(found.tag && { tag: found.tag }),
      async replayDeposits(signal, reread) {
        /** The rows a deposit settles on, each token's symbol and decimals read off L1. */
        const rows = await sipaRows(await chain.deploymentTable.read(signal), l1ChainId, (token) =>
          chain.tokenMetadata(token).read(signal),
        )
        const rail = { store, tuple, rows, recipient, signal }
        const scanned = await scanSipaDeposits({
          ...rail,
          publicClient: l1Scans,
          wallet,
          node: wallet.node,
          masterNullifierHidingKey,
          discover: true,
          // The app publishes nothing: it only stores what the chain already holds.
          republishes: false,
          db,
          stealthPublicKey,
          recoveryAccount,
          txAmountCap: (row) => chain.txAmountCap(row.portal).read(signal),
          l1ChainId,
          networkId: wallet.networkId,
          // No deposit to the account predates the deployment.
          historyStartBlock: async (head) =>
            (
              await deploymentScanRange(l1Scans, tuple, head)
            ).fromBlock,
        })
        const claimed = await claimSipaDeposits({
          ...rail,
          node: wallet.node as never,
          tokenServiceFor: tokenFor,
          refreshBalance: reread,
          onProgress: (done, total) => core.milestones.progress("deposits", done, total),
        })
        if (!scanned.complete || !claimed.complete) return "short"
        return claimed.pendingSettlement > 0 ? "settling" : "stored"
      },
    }
  }

  return {
    async find(assertion: PasskeyAssertion): Promise<FoundAccount> {
      // The profile's bridge, as the manifest loader completes it: mainnet's entry names no domain.
      const tuple = await chain.oxideTuple.read()
      const named = await signInChain(tuple)
      const found = await signIn(named, assertion)
      const own = await ownAddresses(found, named.deriveAddress)
      const held = await wallet.pxe.getRegisteredAccounts()
      return {
        stale: held.some(
          (other) => !own.some((address) => same(other.address.toString(), address)),
        ),
        open: (wake) => open(tuple, found, assertion.credentialId, wake),
      }
    },
  }
}
