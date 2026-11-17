// Accounts over the booted wallet: what sign-in reads the chain through, the account of a new
// passkey, the account in the PXE, its token, the deposits it replays, what it pays and the tag it
// claims.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Pace } from "@obsidion/core/cadence"
import { CLAIM_FPC_FUNDING, type Network } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"
import {
  activityReads,
  chainPricing,
  claimSipaDeposits,
  createBalanceStore,
  createCatchUp,
  createChainFacts,
  createIdentity,
  createNameClaims,
  createOxideL1Reader,
  createOxideTeeSignerSource,
  createReceiveCodes,
  createRegistrations,
  createSubscriptionChecks,
  createTurn,
  deploymentScanRange,
  derived,
  deploymentScans,
  deriveBootstrapKey,
  deriveStealthKey,
  fetchSignupResolverRecord,
  fixed,
  fpcRefuels,
  keyedService,
  memoryStore,
  openRequests,
  openSessionCore,
  openTeeSigner,
  oxideEnvFromTuple,
  paylinkVoucherAvailable,
  RAIL_REGISTERED,
  RAIL_VOUCHER,
  registeredRailSponsor,
  resolveOxideAccountFactory,
  resolveTagViaRegistry,
  rollupScanFloor,
  scanSipaDeposits,
  setupSipaDiscovery,
  sipaRows,
  within,
  type AccountServiceConfig,
  type Database,
  type OxideIdentityDeps,
  type Prover,
  type QueryFactory,
  type ReadonlyStore,
  type RegisteredRailDeps,
  type RegistrationAsks,
  type RegistrationEnvRead,
} from "@obsidion/front-core"
import type { PasskeyCreation } from "@obsidion/passkey-web"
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
import { openActivity } from "./activity"
import { mainFigure } from "./balance"
import { openClaims, reportShortAsk } from "./claim"
import { openContacts } from "./contacts"
import { mintCodeRequest, openPayments, paylinkUrl } from "./payments"
import { activeName, openReceiveCode } from "./receiveCode"
import { openRegistration } from "./registration"
import { openRequestLists } from "./requests"
import { feePayerAccounts, ownAddresses } from "./feePayer"
import { signIn, signUp, type SignInChain, type SignedIn } from "./signIn"
import { sponsorMined } from "./sponsorMined"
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
  /** The web wallet a link the account makes opens in. */
  linkOrigin: string
  /** The claim server a sign-up claims its tag at. */
  accountService: AccountServiceConfig
  /** Each account's records and the L1 scans, which the web wallet keeps on disk too. */
  saved: Database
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
  /** What a registration of each kind is asked to deposit. */
  asks: RegistrationAsks
  /** What the page's polls wait on. */
  pace: Pick<Pace, "gateMs">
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
    { network, oxideProfile: ctx.oxide },
    { query: page.query, client: () => l1 },
  )
  TokenService.setImmutablesSource((token) => chain.tokenImmutablesOf(token.toString()).read())
  const subscriptions = createSubscriptionChecks(page.query)
  /** The page's ClaimFPC refuel check, at the network's threshold, as the web wallet's is. */
  const fpcRefuel = fixed(
    "fpcRefuel",
    new FpcRefuelService(wallet, wallet.node, l1Scans, {
      threshold: CLAIM_FPC_FUNDING[network].refuelBelow,
    }),
  )

  /** The profile's bridge, as the manifest loader completes it: mainnet's entry names no domain. */
  const pinnedTuple = async () => (await chain.oxideDeployment.read()).pinned.tuple
  const scans = deploymentScans(page.query, () => l1Scans, ctx.saved)
  /** The claim server and the deployment's registration env, which a claim derives its address in. */
  const registration = {
    config: ctx.accountService,
    chain: {
      oxideTuple: chain.oxideTuple,
      oxideEnv: page.query<[], RegistrationEnvRead>("oxideEnv", {
        load: async () => {
          const tuple = await pinnedTuple()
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

  const signInChain = async (tuple: OxideEnvTuple): Promise<SignInChain> => ({
    deriveAddress,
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
  const open = async (tuple: OxideEnvTuple, found: SignedIn): Promise<OpenedAccount> => {
    const provider = signerOver(found.pubkeyHex, found.passkeys)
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
      scans,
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
    const rail = railDeps(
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
    const owedRefuels = memoryStore<ReadonlyMap<string, FpcRefuelTarget>>(new Map())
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
      sponsor: () => registeredSponsor(rail),
      sponsorMined: sponsorMined({ subscriptions, account, owed: owedRefuels }),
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

    // The rows that pay a request, this device's sends among them.
    const reads = activityReads(core.transfers, core.paylinks, operations)
    const requests = openRequests({ db, reads, sipaDeposits: store })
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
      requests,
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
    })
    return {
      ...payments,
      activity,
      requests: openRequestLists({
        requests,
        paying: reads.paying,
        contacts: book,
        now: page.now,
        linkOrigin: ctx.linkOrigin,
        // Read at each use: a registration that settles on this page names the account.
        get tag() {
          return name.get()
        },
      }),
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
      claim: openClaims({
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
      }),
      registration: accountRegistration,
      receiveCode: openReceiveCode({
        codes: createReceiveCodes({ db, legacy: ctx.saved }),
        requests,
        transfers: core.transfers,
        sipaDeposits: store,
        contacts: book,
        networkId: wallet.networkId,
        address: recipient.toString(),
        name: activeName(name, registrations.view, accountRegistration.state),
        mint: (tag, form) =>
          mintCodeRequest(
            { token: main, networkId: wallet.networkId, linkOrigin: ctx.linkOrigin },
            tag,
            recipient.toString(),
            form,
          ),
        now: page.now,
      }),
      node: wallet.node,
      address: recipient.toString(),
      name,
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

  /** `found`, which the PXE must not hold beside another account. */
  const foundOn = async (tuple: OxideEnvTuple, found: SignedIn): Promise<FoundAccount> => {
    const own = await ownAddresses(found, deriveAddress)
    const held = await wallet.pxe.getRegisteredAccounts()
    return {
      stale: held.some((other) => !own.some((address) => same(other.address.toString(), address))),
      open: () => open(tuple, found),
    }
  }

  return {
    /** The deployment's facts, which the page reads once for every account and the sign-up. */
    chain,
    async find(assertion: PasskeyAssertion): Promise<FoundAccount> {
      const tuple = await pinnedTuple()
      return foundOn(tuple, await signIn(await signInChain(tuple), assertion))
    },
    async create(passkey: PasskeyCreation): Promise<FoundAccount> {
      const found = await signUp(deriveAddress, passkey)
      return foundOn(await pinnedTuple(), found)
    },
  }
}
