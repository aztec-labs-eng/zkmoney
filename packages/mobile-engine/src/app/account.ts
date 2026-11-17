// Accounts over the booted wallet: what sign-in reads the chain through, the account of a new
// passkey, the account in the PXE, its token, the deposits it replays, what it pays and the tag it
// claims.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Pace } from "@obsidion/core/cadence"
import type { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"
import {
  chainPricing,
  claimSipaDeposits,
  createCatchUp,
  createChainFacts,
  createIdentity,
  createNameClaims,
  createOxideL1Reader,
  createOxideTeeSignerSource,
  createRegistrations,
  createTurn,
  deploymentScanRange,
  derived,
  deploymentScans,
  deriveBootstrapKey,
  deriveStealthKey,
  fetchSignupResolverRecord,
  keyedService,
  memoryStore,
  openSessionCore,
  openTeeSigner,
  oxideEnvFromTuple,
  resolveOxideAccountFactory,
  resolveTagViaRegistry,
  scanSipaDeposits,
  setupSipaDiscovery,
  sipaRows,
  within,
  type AccountServiceConfig,
  type Database,
  type Prover,
  type QueryFactory,
  type RegistrationAsks,
  type RegistrationEnvRead,
} from "@obsidion/front-core"
import type { PasskeyCreation } from "@obsidion/passkey-web"
import {
  DEFAULT_CONTRACTS,
  PaylinkService,
  TokenService,
  WebAuthnAlphaAuthProvider,
  predictAccountAddressLocally,
  readClaimFpcIdentityCatalog,
  sipaNullifierHidingKey,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { defineChain, type Address, type Hex, type PublicClient } from "viem"
import type { NativeSign } from "../platform/host"
import type { PasskeyAssertion } from "../protocol"
import type { FoundAccount, OpenedAccount } from "./engine"
import { openActivity } from "./activity"
import { openClaims, reportShortAsk } from "./claim"
import { openContacts } from "./contacts"
import { openPayments, paylinkUrl } from "./payments"
import { openRegistration } from "./registration"
import { nameAccount, signIn, signUp, type SignInChain, type SignedIn } from "./signIn"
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

  /** What names an account on Ethereum, for this rollup alone. */
  const signInChain = async (tuple: OxideEnvTuple): Promise<SignInChain> => {
    const { rollupVersion } = ctx
    const bindings = await readClaimFpcIdentityCatalog(wallet, contracts)
    return {
      deriveAddress,
      identity: {
        reader: createOxideL1Reader(l1),
        registry: required(tuple, "registry") as Address,
        rollupVersion,
        catalog: bindings.map((binding) => ({
          fpcAddress: binding.fpcAddress,
          accountFactory: binding.accountFactory as Address,
          namePortal: binding.namePortal as Address,
          rollupVersion,
        })),
      },
      ensDomain: required(tuple, "ensDomain"),
      accountService: ctx.accountService,
    }
  }

  /**
   * The account in the PXE, with its token. A fresh PXE holds neither the senders the account's
   * notes are tagged by nor the token's immutables, and reads a balance of zero without them.
   */
  const open = async (tuple: OxideEnvTuple, found: SignedIn): Promise<OpenedAccount> => {
    const key = Buffer.from(found.pubkeyHex, "hex")
    const provider = new WebAuthnAlphaAuthProvider(
      key.subarray(0, 32),
      key.subarray(32),
      passkeySigner(page.sign, key),
      found.passkeys,
    )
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
    const core = openSessionCore({
      db,
      now: page.now,
      sinceLoad: page.sinceLoad,
      // Not the scan's: its boot sync would hold the activity's catch-up for minutes.
      catchUp: createCatchUp(),
      account: true,
    })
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
    const identity = createIdentity({ db, legacy: ctx.saved, opened: () => recipient.toString() })
    /** The account's name: the passkey's, or the one a registration on this page settled. */
    const name = derived([identity], (named) => named.value?.handle ?? found.tag)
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
    const sponsor = keyedService<[], AztecAddress>("sponsorFpc", { retry: "manual" }, async () => {
      await contracts.registerContractWithName(DEFAULT_CONTRACTS.sponsorFPC)
      const address = await contracts.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
      if (!address) throw new WalletError("config.invalid", "the profile names no SponsorFPC")
      return address
    })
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
      sponsor: () => sponsor().ready(),
      paylinks: () => paylinks().ready(),
      pace: wallet.pace,
      resolveTag,
      contacts: book,
      msk: found.msk,
      // Read at each use: a registration that settles on this page names the account.
      get tag() {
        return name.get()
      },
      network,
      networkId: wallet.networkId,
      linkOrigin: ctx.linkOrigin,
      now: page.now,
    })

    const activity = openActivity({
      db,
      now: page.now,
      transfers: core.transfers,
      links: core.paylinks,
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

    return {
      ...payments,
      activity,
      contacts,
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
      registration: openRegistration({
        database: ctx.saved,
        prefix,
        address: recipient.toString(),
        registrations,
        sipaDeposits: store,
        nameClaims,
        identity,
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
      }),
      node: wallet.node,
      address: recipient.toString(),
      name,
      ...(found.reserved && { reserved: found.reserved }),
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
        })
        if (!scanned.complete || !claimed.complete) return "short"
        return claimed.pendingSettlement > 0 ? "settling" : "stored"
      },
      balance: async () => ({ atomic: await main.getBalance(account), symbol, decimals }),
    }
  }

  /** `found`, which the PXE must not hold beside another account. */
  const foundOn = async (tuple: OxideEnvTuple, found: SignedIn): Promise<FoundAccount> => {
    const held = await wallet.pxe.getRegisteredAccounts()
    const stale = held.some((other) => !same(other.address.toString(), found.address))
    const foundAs = (found: SignedIn): FoundAccount => ({
      stale,
      ...(found.unnamed && { withTag: (tag: string) => foundAs(nameAccount(found, tag)) }),
      open: () => open(tuple, found),
    })
    return foundAs(found)
  }

  return {
    /** The deployment's facts, which the page reads once for every account and the sign-up. */
    chain,
    async find(assertion: PasskeyAssertion, earlier?: PasskeyAssertion): Promise<FoundAccount> {
      const tuple = await pinnedTuple()
      return foundOn(tuple, await signIn(await signInChain(tuple), assertion, earlier))
    },
    async create(passkey: PasskeyCreation): Promise<FoundAccount> {
      const found = await signUp(deriveAddress, passkey)
      return foundOn(await pinnedTuple(), found)
    },
  }
}
