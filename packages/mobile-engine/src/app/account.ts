// Accounts over the booted wallet: what sign-in reads the chain through, the account of a new
// passkey, the account in the PXE, its token, the deposits it replays, what it pays and the tag it
// claims.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { WalletSourceRollup } from "@obsidion/config-client"
import type { Pace } from "@obsidion/core/cadence"
import type { Network } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"
import {
  broadcasterArtifactOf,
  capacityRegistry,
  chainPricing,
  createBalanceStore,
  createCatchUp,
  createChainFacts,
  createIdentity,
  createNameClaims,
  createOxideL1Reader,
  createOxideTeeSignerSource,
  createRegistrations,
  createSubscriptionChecks,
  createTurn,
  deploymentScans,
  derived,
  fetchSignupResolverRecord,
  fixed,
  keyedService,
  memoryStore,
  openSessionCore,
  openSipaDiscovery,
  openTeeSigner,
  oxideEnvFromTuple,
  paylinkVoucherAvailable,
  RAIL_REGISTERED,
  RAIL_VOUCHER,
  registeredRailSponsor,
  resolveOxideAccountFactory,
  resolveTagViaRegistry,
  rollupScanFloor,
  slotGrids,
  subscriptionKey,
  within,
  withRetiredGenerations,
  type AccountServiceConfig,
  type Database,
  type DepositFactsConfig,
  type OxideIdentityDeps,
  type Prover,
  type QueryFactory,
  type ReadonlyStore,
  type RegisteredRailDeps,
  type RegistrationAsks,
  type RegistrationEnvRead,
  type SipaPipelinePage,
} from "@obsidion/front-core"
import type { PasskeyCreation } from "@obsidion/passkey-web"
import {
  claimSponsorRail,
  DEFAULT_CONTRACTS,
  PaylinkService,
  TokenService,
  WebAuthnAlphaAuthProvider,
  readClaimFpcIdentityCatalog,
  type ClaimSponsorContext,
  type createClassArtifactResolver,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { defineChain, type Address, type Hex, type PublicClient } from "viem"
import type { NativeSign } from "../platform/host"
import type { PasskeyAssertion } from "../protocol"
import type { AccountRuntime, FoundAccount, OpenedAccount } from "./engine"
import { openActivity } from "./activity"
import { mainFigure } from "./balance"
import { openClaims, reportShortAsk } from "./claim"
import { openContacts } from "./contacts"
import { openDepositReads } from "./deposit"
import { openPayments, paylinkUrl } from "./payments"
import { feePayerAccounts, ownAddresses } from "./feePayer"
import { openRegistration } from "./registration"
import { nameAccount, signIn, signUp, type SignInChain, type SignedIn } from "./signIn"
import { openAccountSipa } from "./sipa"
import { passkeySigner } from "./signer"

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
  /** The rollups a cutover left, which the profile's earlier generations name. */
  sourceRollups: readonly WalletSourceRollup[]
  /** The web wallet a link the account makes opens in. */
  linkOrigin: string
  /** The claim server a sign-up claims its tag at. */
  accountService: AccountServiceConfig
  /** Each account's records and the L1 scans, which the web wallet keeps on disk too. */
  saved: Database
  /** The profile's names and order of the coins, and Main's portals. */
  deposit: DepositFactsConfig
  /** Reads a historical contract class's artifact from the profile's catalog. */
  resolveClassArtifact: ReturnType<typeof createClassArtifactResolver>
}

/** The page's own primitives, which every reader and store here is built over. */
export interface PageDeps {
  query: QueryFactory
  now: () => number
  /** Ms since the page loaded: when each of an account's Milestones is reached. */
  sinceLoad: () => number
  /** The page's one prover: every send of the wallet takes its turn on it. */
  prover: Prover
  sign?: NativeSign
  /** What a registration of each kind is asked to deposit. */
  asks: RegistrationAsks
  /** What the page's polls wait on. */
  pace: Pick<Pace, "gateMs">
  /** The app is in front. */
  visible: ReadonlyStore<boolean>
}

/** Past the minute one connect is given: the service waits without end for a deployment that names no enclave. */
const TEE_READY_MS = 90_000
/** As long as the web wallet's sheet waits on the voucher check: a stalled read must not pin it. */
const VOUCHER_CHECK_MS = 8_000
/** A claim reuses the deployment's resolver operator that long, as the web wallet's does. */
const RESOLVER_REUSE_MS = 5 * 60_000

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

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
    { network, oxideProfile: ctx.oxide, sourceRollups: ctx.sourceRollups },
    { query: page.query, client: () => l1 },
  )
  TokenService.setImmutablesSource((token) => chain.tokenImmutablesOf(token.toString()).read())
  const deposits = openDepositReads({
    config: ctx.deposit,
    chain,
    client: () => l1,
    swapChainId: BigInt(l1ChainId),
    query: page.query,
    capacity: capacityRegistry({
      network,
      client: () => l1,
      wallet: fixed("wallet", wallet),
      preBootNode: () => wallet.node,
      query: page.query,
    }),
    slotGrid: slotGrids(page.query, () => wallet.node),
    now: page.now,
  })
  /** The profile's bridge, as the manifest loader completes it: mainnet's entry names no domain. */
  const pinnedTuple = () => chain.oxideTuple.read()
  const scans = deploymentScans(page.query, () => l1Scans, ctx.saved)
  /** What the SIPA Tasks read: the chain's facts, the deployments' scans and the broadcaster's class. */
  const rail: SipaPipelinePage = {
    config: { l1ChainId, network },
    chain: {
      oxideTuple: chain.oxideTuple,
      deploymentTable: chain.deploymentTable,
      tokenMetadata: chain.tokenMetadata,
      txAmountCap: chain.txAmountCap,
      scans,
      broadcasterArtifact: broadcasterArtifactOf(ctx.resolveClassArtifact),
    },
    client: () => l1Scans,
  }
  const subscriptions = createSubscriptionChecks(page.query)
  /** The claim server and the deployment's registration env, which a claim derives its address in. */
  const registration = {
    config: ctx.accountService,
    chain: {
      oxideTuple: chain.oxideTuple,
      oxideEnv: page.query<[], RegistrationEnvRead>("oxideEnv", {
        load: async () => {
          const tuple = await chain.oxideTuple.read()
          // The address the deposit goes to commits the ClaimFPC the name message is reported to,
          // and the sponsored rail admits the account only once that message lands.
          const claimFpc = await contracts.getContractAddress(DEFAULT_CONTRACTS.claimFpc)
          if (!claimFpc)
            throw new WalletError(
              "config.invalid",
              "the profile names no ClaimFPC to report a name to",
            )
          const resolver = await fetchSignupResolverRecord(scans, tuple, network)
          const env = oxideEnvFromTuple(tuple, {
            resolverOperator: resolver.owner as Address,
            l1ChainId,
            accountFactory: resolveOxideAccountFactory({ tuple }),
            namePortalRecipient: claimFpc.toString() as Hex,
          })
          return { tuple, env, publicClient: l1 }
        },
        stale: RESOLVER_REUSE_MS,
      })(),
    },
  }
  /** Where a tag resolves: the Registry the deployment's manifest names. */
  const registry = {
    publicClient: l1,
    manifestUrl: ctx.oxide.manifestUrl,
    portal: ctx.oxide.portal,
    network,
    ...(ctx.oxide.expectedGitSha && { expectedGitSha: ctx.oxide.expectedGitSha }),
  }
  const deriveAddress: SignInChain["deriveAddress"] = async (msk, passkeys) =>
    (await wallet.deriveAccountAddress(msk, passkeys)).toString()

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

  /** Sign-in also admits an account on a retired rollup, which the web wallet upgrades. */
  const signInChain = async (tuple: OxideEnvTuple): Promise<SignInChain> => {
    const [current, retired] = await Promise.all([
      identity(tuple),
      // A failed read leaves no account ruled out, and an account this rollup verifies signs in.
      bestEffort("unknown", chain.retiredRollupSources.read()),
    ])
    return {
      deriveAddress,
      identity: withRetiredGenerations(current, retired),
      resolveTag: (tag) => resolveTagViaRegistry(tag, { ...registry, tuple }),
      ensDomain: required(tuple, "ensDomain"),
      accountService: ctx.accountService,
    }
  }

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

  /** A signer over the app's passkey of `pubkeyHex`, for the account of `passkeys`. */
  const signerOver = (pubkeyHex: string, passkeys: readonly string[]) => {
    const key = Buffer.from(pubkeyHex, "hex")
    return new WebAuthnAlphaAuthProvider(
      key.subarray(0, 32),
      key.subarray(32),
      passkeySigner(page.sign, key),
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
    runtime: AccountRuntime,
  ): Promise<OpenedAccount> => {
    const provider = signerOver(found.pubkeyHex, found.passkeys)
    const account = await wallet.createObsidionAccount(found.msk, provider)
    const recipient = account.getAddress()

    const mainToken = required(tuple, "l2Token")
    await TokenService.ensureImmutablesStored(
      wallet,
      contracts,
      AztecAddress.fromStringUnsafe(mainToken),
    )
    const walletService = fixed("wallet", wallet)
    const contractService = fixed("contracts", contracts)
    const discovery = openSipaDiscovery(rail, walletService, contractService)
    await discovery().ready()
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
    const prefix = `obsidion.${recipient.toString()}.`
    const db = ctx.saved.scoped(prefix)
    // First, so its open queues before the other Stores': the stored figure shows first.
    const balances = createBalanceStore({ db, now: page.now })
    // The scan's: a scan that rebuilds history before the first balance opens the boot sync.
    const catchUp = createCatchUp()
    const core = openSessionCore({
      db,
      now: page.now,
      sinceLoad: page.sinceLoad,
      catchUp,
      account: true,
    })
    const figure = mainFigure(
      balances,
      { network, completeAddress: account.getCompleteAddress().toString(), mainAddress },
      core.milestones.sync,
      page.now,
    )
    const store = core.sipaDeposits
    const registrations = createRegistrations({
      db,
      legacy: ctx.saved,
      deposits: store,
      account: true,
      now: page.now,
    })
    const nameClaims = createNameClaims({ db })
    const turn = createTurn()
    const named = createIdentity({ db, legacy: ctx.saved, opened: () => recipient.toString() })
    /** The account's name: the passkey's, or the one a registration on this page settled. */
    const name = derived([named], (held) => held.value?.handle ?? found.tag)

    // A sign-in and a balance need none of these, so each exists once a payment asks for it.
    const teeWanted = memoryStore(false)
    const teeSigner = openTeeSigner(
      createOxideTeeSignerSource({
        l1RpcUrl: ctx.l1RpcUrl,
        l1Chain: defineChain({
          id: l1ChainId,
          name: "L1",
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          rpcUrls: { default: { http: [ctx.l1RpcUrl] } },
        }),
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
    const feeRail = railDeps(
      tuple,
      found,
      account,
      feePayerAccounts({
        wallet,
        subscriptionChecks: subscriptions,
        found,
        credentialId: found.credentialId,
        acting: account,
        signer: provider,
        signerFor: signerOver,
        db: ctx.saved.scoped(`feePayer/${recipient.toString()}/`),
      }),
    )
    const paylinks = keyedService<[], PaylinkService>(
      "paylinks",
      { retry: "manual" },
      async () =>
        new PaylinkService(wallet, account, main, contracts, undefined, await connected()),
    )
    const resolveTag = (tag: string) => resolveTagViaRegistry(tag, { ...registry, tuple })
    const book = core.contacts
    const { operations } = core
    const payments = openPayments({
      node: wallet.node,
      account,
      token: main,
      prepare: async () => main.setTeeSigner(await connected()),
      sponsor: () => registeredSponsor(feeRail),
      subscribed: (paid: ClaimSponsorContext) =>
        subscriptions.landed(subscriptionKey(account, paid.fpcAddress, paid.railId)),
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
      // Read at each use: a registration that settles on this page names the account.
      get tag() {
        return name.get()
      },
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
      balance: { store: balances, scope: figure.scope },
      milestones: core.milestones,
      wallet,
      account,
      token: main,
      info: { address: mainAddress, symbol, decimals },
      contracts,
      deposits: store,
      operations,
      masterSecret: found.msk,
      // Read at each use: a registration that settles on this page names the account.
      get tag() {
        return name.get()
      },
      network,
      nodeUrl: ctx.nodeUrl,
      resolveTag,
      contacts: book,
      linkFor: (params) => paylinkUrl(ctx.linkOrigin, params),
    })
    const contacts = openContacts({
      book,
      transactions: activity.transactions,
      // A save commits to what a fresh manifest names, as the web wallet's does.
      resolveFresh: (tag) => resolveTagViaRegistry(tag, registry),
    })

    const wakeBroadcasts = () => sipa.broadcasts.wake()
    const claims = openClaims({
      registrations,
      nameClaims,
      turn,
      deposits: store,
      page: registration,
      networkId: wallet.networkId,
      account,
      secretKey: found.msk,
      pubkeyHex: found.pubkeyHex,
      credentialId: found.credentialId,
      wakeBroadcasts,
    })
    const accountRegistration = openRegistration({
      database: ctx.saved,
      prefix,
      address: recipient.toString(),
      registrations,
      sipaDeposits: store,
      nameClaims,
      identity: named,
      turn,
      page: registration,
      pace: page.pace,
      prices: chainPricing(
        () => registration,
        () => l1,
      ),
      l1: () => l1,
      query: page.query,
      asks: page.asks,
      now: page.now,
      decimalsOf: async (token) => (await chain.tokenMetadata(token).read()).decimals,
      reportShortAsk: (schedule) => reportShortAsk(page.asks, schedule),
      payloads: claims.ports.registrationPayloads,
      wakeBroadcasts,
    })
    const sipa = openAccountSipa({
      page: rail,
      wallet: walletService,
      discovery,
      account,
      msk: found.msk,
      token: main,
      tokenFor,
      query: page.query,
      store,
      db,
      milestones: core.milestones,
      catchUp,
      visible: page.visible,
      refreshBalance: activity.refreshBalance,
      // Read at each use: a registration that settles on this page names the account.
      get tag() {
        return name.get()
      },
      wake: runtime.wake,
      chain,
      contracts: contractService,
      operations,
      prover: page.prover,
      sponsor: () => registeredSponsor(feeRail),
      rail: { ...feeRail, tuple: async () => tuple, l1Client: () => l1Scans },
      registration: {
        ...claims.ports,
        resumeDeps: accountRegistration.resumeDeps,
        reportSchedule: (schedule) => reportShortAsk(page.asks, schedule),
      },
      subscriptionChecks: subscriptions,
      now: page.now,
    })

    return {
      ...payments,
      activity,
      services: { wallet, account, token: main, contractService: contracts },
      contacts,
      balance: {
        view: figure.view,
        symbol,
        decimals,
        refresh: activity.refreshBalance,
      },
      operations,
      milestones: core.milestones,
      deposits,
      claim: claims.claim,
      registration: accountRegistration,
      node: wallet.node,
      address: recipient.toString(),
      role: found.role,
      backupEligible: found.backupEligible,
      name,
      ...(found.reserved && { reserved: found.reserved }),
      sipa,
    }
  }

  /** `found`, which the PXE must not hold beside another account. */
  const foundOn = async (tuple: OxideEnvTuple, found: SignedIn): Promise<FoundAccount> => {
    const own = await ownAddresses(found, deriveAddress)
    const held = await wallet.pxe.getRegisteredAccounts()
    const stale = held.some(
      (other) => !own.some((address) => same(other.address.toString(), address)),
    )
    const foundAs = (found: SignedIn): FoundAccount => ({
      stale,
      ...(found.unnamed && { withTag: (tag: string) => foundAs(nameAccount(found, tag)) }),
      open: (runtime) => open(tuple, found, runtime),
    })
    return foundAs(found)
  }

  return {
    /** The deployment's facts, which the page reads once for every account and the sign-up. */
    chain,
    async find(assertion: PasskeyAssertion, earlier?: PasskeyAssertion): Promise<FoundAccount> {
      // The profile's bridge, as the manifest loader completes it: mainnet's entry names no domain.
      const tuple = await chain.oxideTuple.read()
      return foundOn(tuple, await signIn(await signInChain(tuple), assertion, earlier))
    },
    async create(passkey: PasskeyCreation): Promise<FoundAccount> {
      const found = await signUp(deriveAddress, passkey)
      return foundOn(await pinnedTuple(), found)
    },
  }
}
