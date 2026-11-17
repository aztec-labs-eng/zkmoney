// Accounts over the booted wallet: what sign-in reads the chain through, the account in the PXE,
// its token, the deposits it replays and what it pays.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { CLAIM_FPC_FUNDING, type Network } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  loadOxideDeployment,
  oxideManifestDeployments,
  pinnedEntryPolicy,
  type OxideDeployment,
  type PinnedOxideDeployment,
} from "@obsidion/core/oxide"
import type { OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"
import {
  claimSipaDeposits,
  createBalanceStore,
  createCatchUp,
  createSubscriptionChecks,
  createOxideL1Reader,
  createOxideTeeSignerSource,
  deploymentScanRange,
  deploymentScans,
  deriveBootstrapKey,
  deriveStealthKey,
  fixed,
  fpcRefuels,
  keyedService,
  memoryStore,
  openSessionCore,
  openTeeSigner,
  paylinkVoucherAvailable,
  portalTokenImmutables,
  RAIL_REGISTERED,
  RAIL_VOUCHER,
  registeredRailSponsor,
  resolveTagViaRegistry,
  rollupScanFloor,
  scanSipaDeposits,
  setupSipaDiscovery,
  sipaRows,
  subscriptionKey,
  within,
  type Database,
  type OxideIdentityDeps,
  type Prover,
  type QueryFactory,
  type ReadonlyStore,
  type RegisteredRailDeps,
  type SipaRow,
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
  readDeploymentTable,
  sipaNullifierHidingKey,
  paylinkVoucherUses,
  UnknownRailError,
  type ClaimSponsorContext,
  type FpcRefuelTarget,
  type ObsidionAccount,
  type ObsidionWallet,
  type OxideTokenImmutables,
} from "@obsidion/sdk"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { defineChain, erc20Abi, type Address, type Hex, type PublicClient } from "viem"
import type { NativeSign } from "../platform/host"
import type { PasskeyAssertion } from "../protocol"
import type { FoundAccount, OpenedAccount } from "./engine"
import { openActivity } from "./activity"
import { mainFigure } from "./balance"
import { openContacts } from "./contacts"
import { openPayments, paylinkUrl } from "./payments"
import { feePayerAccounts, ownAddresses } from "./feePayer"
import { openLinkClaims } from "./linkClaim"
import { signIn, type SignInChain, type SignedIn } from "./signIn"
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

type PortalClient = ConstructorParameters<typeof OxidePortalContract>[0]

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
  const portalAt = (portal: string) =>
    new OxidePortalContract(l1 as unknown as PortalClient, portal as Address)

  const deployment = page.query<[], PinnedOxideDeployment>("deployment", {
    load: () => loadOxideDeployment({ ...ctx.oxide, network }),
  })
  /** The rows a deposit settles on, each token's symbol and decimals read off L1. */
  const rows = page.query<[], SipaRow[]>("depositRows", {
    load: async (signal) => {
      const table = await readDeploymentTable(l1, (await deployment().read(signal)).deployment)
      return sipaRows(table, l1ChainId, async (address) => {
        const [symbol, decimals] = await Promise.all([
          l1.readContract({ address, abi: erc20Abi, functionName: "symbol" }),
          l1.readContract({ address, abi: erc20Abi, functionName: "decimals" }),
        ])
        return { symbol, decimals }
      })
    },
  })
  const txAmountCap = page.query<[string], bigint>("txAmountCap", {
    load: (portal) => portalAt(portal).getTxAmountCap(),
  })
  const tokenImmutables = page.query<[string], OxideTokenImmutables>("tokenImmutables", {
    load: async (token, signal) => {
      const { bridges } = (await deployment().read(signal)).deployment
      const bridge = bridges.find((b) => same(b.l2Token, token))
      if (!bridge) throw new WalletError("config.invalid", `no bridge lists the token ${token}`)
      return portalTokenImmutables(portalAt(bridge.portal), bridge.tuple.l2TokenImmutables)
    },
  })
  TokenService.setImmutablesSource((token) => tokenImmutables(token.toString()).read())
  /** Every deployment the manifest lists, which bound the scans about the rollup. */
  // FND.2's chain facts (#4063) replace this read.
  const manifestDeployments = page.query<[], OxideDeployment[]>("manifestDeployments", {
    load: async () => {
      const { manifestUrl } = ctx.oxide
      const response = await fetch(manifestUrl)
      if (!response.ok)
        throw new WalletError("unknown", `oxide manifest HTTP ${response.status} (${manifestUrl})`)
      return oxideManifestDeployments(await response.json(), pinnedEntryPolicy({ network }))
    },
  })
  const subscriptions = createSubscriptionChecks(page.query)
  /** The page's ClaimFPC refuel check, at the network's threshold, as the web wallet's is. */
  const fpcRefuel = fixed(
    "fpcRefuel",
    new FpcRefuelService(wallet, wallet.node, l1Scans, {
      threshold: CLAIM_FPC_FUNDING[network].refuelBelow,
    }),
  )

  /** The profile's bridge, as the manifest loader completes it: mainnet's entry names no domain. */
  const pinnedTuple = async () => (await deployment().read()).pinned.tuple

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
        scanFloor: (rollupVersion) =>
          rollupScanFloor({ manifestDeployments: manifestDeployments() }, l1Scans, rollupVersion),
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
    const subscribed = (paid: ClaimSponsorContext) =>
      subscriptions.landed(subscriptionKey(account, paid.fpcAddress, paid.railId))
    const voucherRail = async () =>
      (await claimSponsorRail(wallet, contracts, RAIL_VOUCHER)).sponsor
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
      voucherRail,
      resolveTag,
      contacts: book,
      msk: found.msk,
      ...(found.tag && { tag: found.tag }),
      networkId: wallet.networkId,
      linkOrigin: ctx.linkOrigin,
      now: page.now,
    })
    const claims = openLinkClaims({
      wallet,
      account,
      tokenService: main,
      contractService: contracts,
      paylinks: () => paylinks().ready(),
      sponsor: () => registeredSponsor(rail),
      subscribed,
      // As the web wallet's `linkVoucher`.
      voucher: async (params) => {
        try {
          const sponsor = await voucherRail()
          const uses = await within(
            paylinkVoucherUses({ wallet, contractService: contracts, sponsor }, params),
            "voucher check",
            { ms: VOUCHER_CHECK_MS },
          )
          return uses > 0 ? sponsor : undefined
        } catch (e) {
          if (e instanceof UnknownRailError) return undefined
          throw new WalletError("paylink.voucherUnread", "the link's voucher was not read", {
            cause: e,
          })
        }
      },
      links: { paylinks: core.paylinks, operations, db },
      progress: page.prover.progress,
      network,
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
      ...claims,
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
      node: wallet.node,
      address: recipient.toString(),
      ...(found.tag && { tag: found.tag }),
      async replayDeposits(signal, reread) {
        const rail = { store, tuple, rows: await rows().read(signal), recipient, signal }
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
          txAmountCap: (row) => txAmountCap(row.portal).read(signal),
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
      const tuple = await pinnedTuple()
      const chain = await signInChain(tuple)
      const found = await signIn(chain, assertion)
      const own = await ownAddresses(found, chain.deriveAddress)
      const held = await wallet.pxe.getRegisteredAccounts()
      return {
        stale: held.some(
          (other) => !own.some((address) => same(other.address.toString(), address)),
        ),
        open: () => open(tuple, found, assertion.credentialId),
      }
    },
  }
}
