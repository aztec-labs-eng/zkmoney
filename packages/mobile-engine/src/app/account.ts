// Accounts over the booted wallet: what sign-in reads the chain through, the account in the PXE,
// its token, the deposits it replays and what it pays.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { CLAIM_FPC_FUNDING, type Network } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"
import {
  broadcasterArtifactOf,
  capacityRegistry,
  createBalanceStore,
  createCatchUp,
  createChainFacts,
  createSubscriptionChecks,
  createOxideL1Reader,
  createOxideTeeSignerSource,
  deploymentScans,
  fixed,
  fpcRefuels,
  keyedService,
  memoryStore,
  openSessionCore,
  openSipaDiscovery,
  openTeeSigner,
  paylinkVoucherAvailable,
  RAIL_REGISTERED,
  RAIL_VOUCHER,
  registeredRailSponsor,
  resolveTagViaRegistry,
  rollupScanFloor,
  slotGrids,
  within,
  type Database,
  type DepositFactsConfig,
  type OxideIdentityDeps,
  type Prover,
  type QueryFactory,
  type ReadonlyStore,
  type RegisteredRailDeps,
  type SipaPipelinePage,
} from "@obsidion/front-core"
import {
  claimSponsorRail,
  FpcRefuelService,
  PaylinkService,
  TokenService,
  WebAuthnAlphaAuthProvider,
  readClaimFpcIdentityCatalog,
  type createClassArtifactResolver,
  type FpcRefuelTarget,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { defineChain, type Address, type Hex, type PublicClient } from "viem"
import type { NativeSign } from "../platform/host"
import type { PasskeyAssertion } from "../protocol"
import type { AccountRuntime, FoundAccount, OpenedAccount } from "./engine"
import { openActivity } from "./activity"
import { mainFigure } from "./balance"
import { openContacts } from "./contacts"
import { openDepositReads } from "./deposit"
import { openPayments, paylinkUrl } from "./payments"
import { feePayerAccounts, ownAddresses } from "./feePayer"
import { signIn, type SignInChain, type SignedIn } from "./signIn"
import { openAccountSipa } from "./sipa"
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
    l1ChainId,
    now: page.now,
  })
  /** What the SIPA Tasks read: the chain's facts, the deployments' scans and the broadcaster's class. */
  const rail: SipaPipelinePage = {
    config: { l1ChainId, network },
    chain: {
      oxideTuple: chain.oxideTuple,
      deploymentTable: chain.deploymentTable,
      tokenMetadata: chain.tokenMetadata,
      txAmountCap: chain.txAmountCap,
      scans: deploymentScans(page.query, () => l1Scans, ctx.saved),
      broadcasterArtifact: broadcasterArtifactOf(ctx.resolveClassArtifact),
    },
    client: () => l1Scans,
  }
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
    credentialId: string,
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
    const db = ctx.saved.scoped(`obsidion.${recipient.toString()}.`)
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
        credentialId,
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
      sponsor: () => registeredSponsor(feeRail),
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
      ...(found.tag && { tag: found.tag }),
      networkId: wallet.networkId,
      linkOrigin: ctx.linkOrigin,
      now: page.now,
    })

    const processing = deposits.processing(core.sipaDeposits.view)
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
      deposits: core.sipaDeposits,
      processing: processing.states,
      coins: deposits.coins,
      operations,
      masterSecret: found.msk,
      ...(found.tag && { tag: found.tag }),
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
      deposits,
      processing,
      node: wallet.node,
      address: recipient.toString(),
      ...(found.tag && { tag: found.tag }),
      sipa: openAccountSipa({
        page: rail,
        wallet: walletService,
        discovery,
        account,
        msk: found.msk,
        token: main,
        tokenFor,
        query: page.query,
        store: core.sipaDeposits,
        db,
        milestones: core.milestones,
        catchUp,
        visible: page.visible,
        refreshBalance: activity.scan.refreshBalance,
        ...(found.tag && { tag: found.tag }),
        wake: runtime.wake,
        chain,
        contracts: contractService,
        operations,
        prover: page.prover,
        sponsor: () => registeredSponsor(feeRail),
        rail: { ...feeRail, tuple: async () => tuple, l1Client: () => l1Scans },
        subscriptionChecks: subscriptions,
        now: page.now,
      }),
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
        open: (runtime) => open(tuple, found, assertion.credentialId, runtime),
      }
    },
  }
}
