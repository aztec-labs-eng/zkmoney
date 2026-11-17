// Accounts over the booted wallet: what sign-in reads the chain through, the account in the PXE,
// its token, the deposits it replays and what it pays.
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Features, HoldingWords } from "@obsidion/config-client"
import type { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"
import {
  boundRails,
  claimSipaDeposits,
  createBalanceStore,
  createCatchUp,
  createChainFacts,
  createChainReads,
  createMoveStore,
  createOxideL1Reader,
  createOxideTeeSignerSource,
  fleetSignerConnector,
  deploymentScanRange,
  deploymentScans,
  deriveBootstrapKey,
  derived,
  deriveStealthKey,
  fixed,
  keyedService,
  memoryStore,
  moveQuotes,
  openMoves,
  openSessionCore,
  openTeeSigner,
  resolveTagViaRegistry,
  savingsLine,
  scanSipaDeposits,
  setupSipaDiscovery,
  sipaRows,
  trackerRails,
  vaultSwapQuotes,
  vaultSwapTargets,
  withdrawalReads,
  within,
  type ChainReadsConfig,
  type Database,
  type MovesPage,
  type Prover,
  type QueryFactory,
  type ReadonlyStore,
  type Task,
} from "@obsidion/front-core"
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
import { defineChain, type Address, type PublicClient } from "viem"
import type { NativeSign } from "../platform/host"
import type { PasskeyAssertion } from "../protocol"
import type { FoundAccount, OpenedAccount } from "./engine"
import { openActivity } from "./activity"
import { mainFigure } from "./balance"
import { openContacts } from "./contacts"
import { accountMoves, openSavingsTasks, pagePlatform, tokenCoSigners } from "./moves"
import { openPayments, paylinkUrl } from "./payments"
import { openSavings } from "./savings"
import { signIn, type SignInChain, type SignedIn } from "./signIn"
import { passkeySigner } from "./signer"
import { NO_WITHDRAW_QUOTE, NO_WITHDRAW_SCREENER, withdrawFacts } from "./withdraw"
import { openWithdrawBurn } from "./withdrawBurn"
import { sponsoredFee } from "./withdrawFee"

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
  const { withdrawalExecutorAt, executorPortalAt } = withdrawalReads(() => l1, page.query)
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
  // The release search reads L1's logs. The page bridges out to no other chain.
  const withdrawalRails = keyedService(
    "withdrawalRails",
    { retry: "manual" },
    async (_args, _inputs, signal) =>
      trackerRails(l1Scans, await chain.oxideTuple.read(signal), undefined),
  )

  /** What names an account on Ethereum, for this rollup alone. */
  const signInChain = async (tuple: OxideEnvTuple): Promise<SignInChain> => {
    const { rollupVersion } = ctx
    const bindings = await readClaimFpcIdentityCatalog(wallet, contracts)
    return {
      deriveAddress: async (msk, passkeys) =>
        (await wallet.deriveAccountAddress(msk, passkeys)).toString(),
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
    }
  }

  /**
   * The account in the PXE, with its token. A fresh PXE holds neither the senders the account's
   * notes are tagged by nor the token's immutables, and reads a balance of zero without them.
   */
  const open = async (
    tuple: OxideEnvTuple,
    found: SignedIn,
    wake: (task: Task) => void,
  ): Promise<OpenedAccount> => {
    const key = Buffer.from(found.pubkeyHex, "hex")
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
    const provider = new WebAuthnAlphaAuthProvider(
      key.subarray(0, 32),
      key.subarray(32),
      passkeySigner(sign, key),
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
      ...(found.tag && { tag: found.tag }),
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
      platform: pagePlatform({ secret: found.msk, l1: l1Scans, recoveryAccount }),
    })
    const burnWithdrawal = openWithdrawBurn({
      network,
      token: main,
      account,
      prepare: async () => main.setTeeSigner(await connected()),
      fee: () => sponsoredFee(wallet.node, sponsor().ready()),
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
      // A refusing quote and screener: no review can be confirmed until the page quotes and screens.
      withdrawQuote: () => NO_WITHDRAW_QUOTE,
      withdrawScreener: NO_WITHDRAW_SCREENER,
      prompting: prompting.readonly,
      burnWithdrawal,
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
      const found = await signIn(await signInChain(tuple), assertion)
      const held = await wallet.pxe.getRegisteredAccounts()
      return {
        stale: held.some((other) => !same(other.address.toString(), found.address)),
        open: (wake) => open(tuple, found, wake),
      }
    },
  }
}
