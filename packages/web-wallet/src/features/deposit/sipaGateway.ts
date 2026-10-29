import { getWebBroadcasterArtifact, getWebOxideToken } from "../../config/classArtifacts"
/**
 * The SIPA deposit rail for the browser — the realistic L1→L2 funding path
 * (oxide's Segregated Incoming Payment Addresses), composing the front-core
 * wiring (`setupSipaDiscovery` / `syncSipaDeposits`) over a browser PXE.
 * Discovery and sync ride front-core, while this file owns the address-derivation cache, the
 * sponsored broadcast batch, and the L1 transfer. Every address it derives is owed to the broadcast
 * ledger, which proves its broadcast until it lands. The
 * wallet, the `ContractService` and the `TokenService` are INJECTED per call
 * from the shared front-core contexts — the gateway never builds its own.
 *
 * Receiving: the recipient derives its own deposit address rather than asking the resolver for one.
 * `SipaSelfResolver` hashes it from a key only this wallet holds — no gateway, no CCIP read, no
 * CORS. The relayer still has to learn the address exists, which is what the SIPA broadcast does
 * with no user signature: the token sends this wallet a `SIPA` event and the `Broadcaster`
 * publishes the sweep's L1 operation. The calls are whitelisted members of a ClaimFPC batch like
 * every other
 * sponsored call — the FPC only pays, and eligibility is the entrypoint's subscription — so a
 * first-ever Receive folds the deferred subscription into that same tx. From there the rail is
 * unchanged — a sender does a plain ERC-20 transfer, the relayer sweeps into the portal, this
 * wallet discovers the event, reads the L1 `Sweep` for the claim inputs, and lazy-claims via
 * `TokenService.claimSweptDeposit` (the free `store_deposit` utility sim) — after which the
 * session's balances reflect the credit.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  getAddress,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  parseAbi,
  parseUnits,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { deriveMasterNullifierHidingSecretKey } from "@aztec-labs/stdlib/keys"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  assertSubsidySweepsSipa,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildDepositIntent,
  buildSipaSweepBroadcasts,
  OxideSipaIntent,
  predictAccountAddressLocally,
  deriveSelfSipaSecret,
  chainEpochDay,
  DEFAULT_CONTRACTS,
  claimFpcSponsoredFee,
  type ClaimSponsorContext,
  ContractService,
  fetchSipaEvents,
  migrationDirectCommitment,
  readSipaBroadcastTxHashes,
  readSipaHoldingsAtHead,
  type AlphaAuthProvider,
  type ObsidionAccount,
  type ObsidionWallet,
  selfSipaNonce,
  type SipaIntent,
  BroadcasterContract,
  SipaSelfResolver,
  type TokenService,
} from "@obsidion/sdk"
import {
  deploymentScanRange,
  readResolverOperatorRecords,
  deriveSelfSipaKey,
  deriveStealthKey,
  deriveBootstrapKey,
  selfSipaResolverKeys,
  sipaDeployArgCandidates,
  type SipaRecoverCandidate,
  BROADCAST_WAIT_MS,
  BroadcastDeferred,
  broadcastJob,
  broadcastJobs,
  WalletError,
  setupSipaDiscovery,
  syncSipaDeposits,
  ensureDirectMigrationDepositRecords,
  UpgradeActivity,
  upsertDepositL1WalletContact,
  WalletSyncCoordinator,
  type After,
  type BroadcastExecutor,
  type SipaDeposit,
  type SipaDeposits,
  type SipaDepositFields,
  loadRecords,
  type SipaDepositSyncDeps,
  type SipaDepositSyncResult,
  readResolverDeployments,
  ResolverPaymentWatcher,
  type ResolverDeployment,
  type ResolverDeploymentSource,
  sipaRowFundingTokens,
  sipaRows,
  type SipaRow,
} from "@obsidion/front-core"
import { getConfig, l1ChainFor } from "../../config/env"
import { isDesktopL1SubmitActive, submitViaDesktopBridge } from "../../platform/desktopBridge"
import {
  getDeploymentTable,
  getOxideTuple,
  l1PublicClient,
  requireTupleField,
} from "../../config/oxideTuple"
import { txAmountCap } from "../token/oxideToken"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { claimSponsorContext, noteSubscribed } from "../onboarding/claimSponsorship"
import { RegistrationPendingError } from "../onboarding/registrationRail"
import { registrationScheduleForSipa } from "../onboarding/webRegistration"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { balanceMovingNow } from "../backupPasskey/backupRotationStore"
import { AddressesPublishingError, addressesPublishing } from "./addressesPublishing"
import { getL1Clients } from "./l1Wallet"
import { InsufficientL1BalanceError, readL1DepositTokenBalance } from "./l1DepositTokenBalance"
import { loadDepositDisplayFacts, tokenMetadata } from "./loadDepositFacts"
import { l2TokenService } from "../token/l2TokenService"
import { readSipaDeployed } from "./sipaSweep"
import { getSipaSweepRoutes } from "./sipaSweepRoutes"
import { predictSipaCandidate } from "./sipaPredict"
import { session } from "../../platform/session"

/** A pool fill is a proof: it waits for the history read to head. */
const POOL_AFTER: After = {
  firstBalance: true,
  depositsReplayed: true,
  movesReplayed: true,
  historyAtHead: true,
}

/** How long one read of the resolver deployments serves the watcher. */
const RESOLVER_DEPLOYMENTS_TTL_MS = 15 * 60_000

/** The sandbox token's open mint (faucet convenience; a real sender already holds funds). */
const SANDBOX_MINT_ABI = parseAbi(["function mint(address to, uint256 amount)"])

/** Progress stages for a wallet-driven deposit. */
export type DepositStage =
  | "resolving"
  | "broadcasting"
  | "connecting"
  | "minting"
  | "sending"
  | "awaiting-browser"
  | "confirming"
  | "done"

/** Progress copy for each stage. Screens with their own wording override the keys they differ on. */
export const DEPOSIT_STAGE_LABEL: Record<DepositStage, string> = {
  "resolving": "Deriving your deposit address",
  "broadcasting": "Publishing it to the network",
  "connecting": "Connecting your wallet",
  "minting": "Minting test tokens",
  "sending": "Sending from your wallet",
  "awaiting-browser": "Approve the transfer in your browser",
  "confirming": "Waiting for Ethereum confirmation",
  "done": "Done",
}

export interface DepositAddress {
  /** The L1 SIPA address a sender funds. */
  address: Address
  /** The wallet's name, e.g. "alice.sandbox.oxide" — display only; nothing derives from it. */
  name: string
  /**
   * Settles once the address's broadcast, owed when it was handed out, landed. Absent when the
   * address is known published. Funds sent before it settles are not lost — they sit at the
   * counterfactual address until the relayer is told about it — but they are not swept either.
   * Throws `RegistrationPendingError` while no rail can pay for the broadcast, and the attempt's
   * error once one fails; the broadcast stays owed either way.
   */
  publish?: () => Promise<void>
  /** How `depositAddress` got it: a landed pool entry, a pool fill still proving, or a derivation. */
  source?: "pool" | "filling" | "derived"
}

/**
 * How many broadcast addresses the pool keeps ready. Each fill burns one sponsored-broadcast slot
 * of the daily quota.
 */
export const SIPA_POOL_TARGET = 1

const DAY_MS = 24 * 60 * 60_000

/**
 * Oldest a pooled address may be. The relayer drops a broadcast operation still waiting for funds
 * after its max pending age, so an older address would take funds nobody sweeps.
 */
export const SIPA_POOL_MAX_AGE_MS = 14 * DAY_MS

/**
 * The rollup and portal a pooled address was broadcast on. Only that deployment's relayer learns of
 * the address, so a pooled address or fill is served only while its deployment is pinned.
 */
export function sipaPoolDeployment(tuple: OxideEnvTuple): string {
  return `${tuple.rollupVersion}:${requireTupleField(tuple, "portal").toLowerCase()}`
}

/**
 * Whether `record` is in `account`'s pool for `tuple`: broadcast ahead of need on its deployment,
 * under its forwarding table, shown to nobody, and derived after `oldestDay`.
 */
export function inSipaPool(
  record: SipaDeposit,
  account: string,
  tuple: OxideEnvTuple,
  oldestDay: number,
): boolean {
  const table = record.origin?.protocol === "account" ? record.origin.forwardingTable : undefined
  return (
    record.broadcast?.kind === "pool" &&
    record.slot?.deployment === sipaPoolDeployment(tuple) &&
    record.slot.day > oldestDay &&
    record.recipientL2Address.toLowerCase() === account.toLowerCase() &&
    (!table || table.toLowerCase() === tuple.forwardingTable?.toLowerCase())
  )
}

/** Runs the broadcasts task now: something it owes changed. */
function wakeBroadcasts(): void {
  const { tasks, wake } = session()
  void wake(tasks.sipaBroadcasts)
}

/**
 * The next slot of `day` for `user`: past `floor`, what the chain shows broadcast, and past every
 * slot this device recorded, so a slot is never handed out twice.
 */
export function nextSipaSlot(
  records: readonly SipaDeposit[],
  user: string,
  day: number,
  floor: number,
): number {
  const top = selfSipaNonce(0)
  return records.reduce(
    (next, r) =>
      r.slot?.day === day && r.recipientL2Address.toLowerCase() === user.toLowerCase()
        ? Math.max(next, top - r.slot.nonce + 1)
        : next,
    floor,
  )
}

/** How many of today's slots are already broadcast: slot k is used when its salt is among `salts`. */
export function slotFloor(salts: ReadonlySet<string>, selfSipaKey: Fr, day: number): number {
  let used = 0
  while (salts.has(deriveSelfSipaSecret(selfSipaKey, day, selfSipaNonce(used)).toString())) used++
  return used
}

/** What a broadcast publishes for one address. */
export interface SipaPublishInputs {
  address: Address
  user: AztecAddress
  messageSecret: Fr
  intent: SipaIntent
  sipaArgs: SipaRecoverCandidate["args"]
}

/** Publish inputs read back from a record, with the CREATE2 origin they came from. */
export interface RecordedPublishInputs extends SipaPublishInputs {
  candidate: SipaRecoverCandidate
}

/**
 * The publish inputs an address's record holds, written when the address was derived. An address
 * derived under an earlier key no longer re-derives from `(day, nonce)`, but the user may already
 * have shared it, so it publishes from its record. Null when the record lacks its identity or its
 * intent does not hash to what the address commits to.
 */
export function publishInputsFromRecord(
  record: SipaDeposit | null | undefined,
): RecordedPublishInputs | null {
  if (!record?.origin || !record.messageSecret || !record.recipientHash) return null
  if (!record.recipientL2Address) return null
  const [candidate] = sipaDeployArgCandidates(record, [])
  if (!candidate) return null
  const intent = buildDepositIntent({
    implementation: candidate.args.implementation,
    recipientCommitment: record.recipientHash as Hex,
  })
  if (intent.intentHash.toLowerCase() !== candidate.args.intentHash.toLowerCase()) return null
  return {
    address: getAddress(record.sipaAddress),
    user: AztecAddress.fromStringUnsafe(record.recipientL2Address),
    messageSecret: Fr.fromHexString(record.messageSecret),
    intent,
    sipaArgs: candidate.args,
    candidate,
  }
}

/**
 * Why a send cannot be swept, or undefined when it can. Below the quoted fee nothing is left to
 * credit and the sweep itself hard-reverts, stranding the funds; above the cap the portal refuses
 * what it would take in. `amount` and `fee` must be in the same token's
 * units, which `decimals` and `symbol` name; `txAmountCap` is the row portal's, in `capDecimals`, the row token's.
 */
export function depositWindowError(
  amount: bigint,
  fee: bigint,
  decimals: number,
  symbol: string,
  txAmountCap: bigint,
  capDecimals: number,
): string | undefined {
  if (amount <= fee)
    return `Amount must exceed the deposit fee (${formatUnits(fee, decimals)} ${symbol})`
  const capDisplay = formatUnits(txAmountCap, capDecimals)
  if (amount - fee > parseUnits(capDisplay, decimals)) {
    return "This amount is over the network's maximum per deposit"
  }
  return undefined
}

export interface SipaDepositGateway {
  /**
   * A single-use deposit address for THIS wallet, never one shown before: a pooled entry whose
   * broadcast landed, else a pool fill still proving, else a fresh derivation, which needs an
   * unlocked session and owes the ledger a proof once published. Callers resolve once per view.
   * `publishingLimit` refuses a fresh derivation with `AddressesPublishingError`.
   */
  depositAddress(
    wallet: ObsidionWallet,
    contractService: ContractService,
    tag: string,
    opts?: { onStage?: (stage: DepositStage) => void; publishingLimit?: number },
  ): Promise<DepositAddress>
  /**
   * A pooled address published within `maxAgeMs`, handed out as `depositAddress` hands out a pooled
   * one, else null. Never derives, so never asks for the passkey; the pool refills behind it.
   */
  readyAddress(
    wallet: ObsidionWallet,
    contractService: ContractService,
    tag: string,
    maxAgeMs: number,
  ): Promise<{ address: Address; day: number } | null>
  /**
   * Full self-initiated deposit: transfer `amountDisplay` of the token from the connected L1 wallet
   * to `target` (optionally minting first on the sandbox faucet token), once that address's
   * broadcast is owed to the ledger, so the relayer sweeps it when it lands. `from` pins the sending account to the
   * app's selection. The deposit lands in the L2 balance automatically via the sync loop.
   */
  deposit(params: {
    target: DepositAddress
    amountDisplay: string
    from?: Hex
    /** Connected wallet's display name, stamped on the record for the detail sheet. */
    walletName?: string
    /** Symbol of the token the user sent (the record otherwise carries the bridged token's). */
    tokenSymbol?: string
    /** ERC-20 to transfer instead of the pinned bridge's token, and the row token its sweep settles in. */
    token?: { address: Address; decimals: number; settlesIn?: Address }
    mint?: boolean
    /** False: a payer funding someone else's address. Nothing is recorded on this device. */
    record?: boolean
    onStage?: (stage: DepositStage) => void
    /** Fires with the L1 hash once the wallet has broadcast the transfer, before confirmation. */
    onSubmitted?: (txHash: Hex) => void
    /** Desktop bridge only: receives the helper page's URL for display. */
    onBrowserSubmit?: (submitUrl: string) => void
    /**
     * The caller's last check, with the fee read for this send (display units of the manifest token). It runs right
     * before the wallet prompt, and on the desktop before the hand-off and again each time the helper page is about to
     * send. A throw stops the transfer.
     */
    preflight: (fresh: { feeDisplay: string }) => Promise<void>
    /**
     * Desktop only: runs when the helper is about to be approved to send, after the recheck passed in time, with the
     * desktop submission id. It must resolve once it has durably recorded that a send may follow, or reject so the send
     * is refused.
     */
    beforeApprove?: (submission: string) => Promise<void>
  }): Promise<{ txHash: Hex; address: Address; name: string }>
  /** Starts the L1 reads a sync pass opens with, which need no PXE. */
  warm(): Promise<void>
  /** Run discovery (once) + a claim sync pass. Returns null while locked. */
  sync(
    wallet: ObsidionWallet,
    tokenService: TokenService,
    opts?: { onProgress?: (done: number, total: number) => void },
  ): Promise<SipaDepositSyncResult | null>
  /** An observe-only pass: L1 reads and record writes, no PXE work. Returns null while locked. */
  observe(wallet: ObsidionWallet, recipient: string): Promise<SipaDepositSyncResult | null>
  /**
   * One full claims pass for `recipient`, another account of the session's MSK, queued after the
   * passes already on the chain. It adopts no legacy cursor and stays out of the session's
   * catch-up. `completed` is false while locked, on a throw, and when the pass fell short.
   */
  syncRecipient(
    wallet: ObsidionWallet,
    recipient: AztecAddress,
    tokenServiceFor: NonNullable<SipaDepositSyncDeps["tokenServiceFor"]>,
  ): Promise<{ completed: boolean; result?: SipaDepositSyncResult }>
  /**
   * Polls the addresses the resolver can hand out for this wallet's account and records a funded one
   * at once. `onFunded` runs after a tick recorded one.
   */
  resolverPayments(networkId: string, onFunded: () => void): Pick<ResolverPaymentWatcher, "tick">
  /** Token display metadata (read once off L1). */
  tokenMeta(): Promise<{ address: Address; symbol: string; decimals: number }>
  /** What the broadcast ledger runs for this wallet's deposit addresses. */
  slotExecutor(wallet: ObsidionWallet): BroadcastExecutor
  /** Txs from `fromBlock` on that broadcast one of `user`'s deposit addresses. */
  broadcastTxHashes(
    wallet: ObsidionWallet,
    user: AztecAddress,
    fromBlock: number,
  ): Promise<Set<string>>
}

let singleton: RealSipaDepositGateway | undefined

/** Test-only: the next `getSipaDepositGateway` builds a fresh gateway. */
export function resetSipaDepositGatewayForTests(): void {
  singleton = undefined
}

/**
 * The process-wide gateway: one instance so discovery, the PXE contract
 * registrations and the token metadata are resolved once per session. It
 * reads and writes the open session's deposit records.
 */
export function getSipaDepositGateway(): SipaDepositGateway {
  return (singleton ??= new RealSipaDepositGateway())
}

class RealSipaDepositGateway implements SipaDepositGateway {
  private readonly config = getConfig()
  private get store() {
    return session().sipaDeposits
  }
  private readonly publicClient = l1PublicClient(this.config)

  // Caches bound to the wallet instance — a re-booted PXE gets fresh ones.
  private wallet?: ObsidionWallet
  private discoveryDone = false
  private account?: ObsidionAccount
  /** The signer `account` was built with: a session with another signer rebuilds it. */
  private accountSigner?: AlphaAuthProvider
  private broadcasters = new Map<string, BroadcasterContract>()
  // Wallet-independent caches (pure L1 reads).
  private meta?: { address: Address; symbol: string; decimals: number }
  /** Funding hashes whose record event discovery has not created yet. Drained by `sync`. */
  private readonly pendingFundingTx = new Map<string, FundingStamp>()

  private bind(wallet: ObsidionWallet): void {
    if (this.wallet === wallet) return
    this.wallet = wallet
    this.discoveryDone = false
    this.account = undefined
    this.broadcasters.clear()
  }

  /**
   * The unlocked account + MSK (re-derived from the session keys), or null
   * while locked. The account is cached: `createObsidionAccount` re-derives it
   * each call, which the 12s sync loop would otherwise repeat every tick. A session with another
   * signer rebuilds it, so the account handed back is the session's.
   */
  private async unlockedKeys(
    wallet: ObsidionWallet,
  ): Promise<{ account: ObsidionAccount; msk: Fr } | null> {
    const keys = await getAuthService().sessionKeys()
    if (!keys) return null
    if (!this.account || this.accountSigner !== keys.authProvider) {
      this.account = await wallet.createObsidionAccount(keys.secretKey, keys.authProvider)
      this.accountSigner = keys.authProvider
    }
    return { account: this.account, msk: keys.secretKey }
  }

  async tokenMeta(): Promise<{ address: Address; symbol: string; decimals: number }> {
    if (this.meta) return this.meta
    const tuple = await getOxideTuple(this.config)
    const token = requireTupleField(tuple, "token") as Address
    const [decimals, symbol] = await Promise.all([
      this.publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
      this.publicClient.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
    ])
    this.meta = { address: token, symbol, decimals }
    return this.meta
  }

  /** The pinned table's rows the sync claims through, each token's metadata read off L1. */
  private async rows(): Promise<SipaRow[]> {
    const table = await getDeploymentTable(this.config)
    return sipaRows(table, this.config.l1ChainId, (token) => tokenMetadata(this.config, token))
  }

  /**
   * Register the broadcaster contract + resolver and sponsor senders in this PXE. Required before
   * BROADCASTING, not just before syncing: the tagging pass needs the address preimages to derive
   * tags, and without them the event this wallet just sent itself is one it cannot discover
   * ("Skipping sender-derived tag retrieval … unknown address preimage").
   */
  private async ensureDiscovery(wallet: ObsidionWallet, tuple: OxideEnvTuple): Promise<void> {
    if (this.discoveryDone) return
    const { address: sponsorFpc } = await ContractService.getInstance().getContractRecord(
      DEFAULT_CONTRACTS.claimFpc,
    )
    await setupSipaDiscovery({
      artifactFor: (address) => getWebBroadcasterArtifact(wallet, address),
      pxe: wallet.pxe as never,
      node: wallet.node as never,
      publicClient: this.publicClient,
      tuple,
      network: this.config.network,
      sponsorFpc,
    })
    this.discoveryDone = true
  }

  /**
   * The records alone would let a fresh device re-derive a slot another device already broadcast
   * today, so the floor is read off the chain, from the salts this wallet's own `SIPA` events carry.
   * Pure derivation per slot, no L1 read. A broadcast still in flight elsewhere is invisible here —
   * a duplicate broadcast of the same address, never lost funds.
   */
  private async nextNonce(
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    keys: { account: ObsidionAccount; msk: Fr },
    day: number,
  ): Promise<number> {
    await this.ensureDiscovery(wallet, tuple)
    const user = keys.account.getAddress()
    const events = await fetchSipaEvents(
      wallet,
      AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2Token")),
      user,
    )
    const salts = new Set(events.map((event) => event.sharedSecretSalt.toString()))
    const used = slotFloor(salts, deriveSelfSipaKey(keys.msk), day)
    console.debug(`[sipaGateway] slot floor ${used} from ${events.length} events`)
    const records = await loadRecords(this.store.view)
    return selfSipaNonce(nextSipaSlot(records, user.toString(), day, used))
  }

  /** Derivations run one at a time: each reads the slots the one before it saved. */
  private deriving: Promise<unknown> = Promise.resolve()

  /**
   * Derives the account's next address and saves it with its slot and its owed broadcast, in one
   * write: from then on it is never handed out again, and its broadcast lands whatever the page does.
   */
  private deriveSlot(
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    keys: { account: ObsidionAccount; msk: Fr },
    owed: { kind: "deposit"; shownAt: number } | { kind: "pool"; deployment: string },
  ): Promise<Address> {
    const run = this.deriving.then(async () => {
      const day = await chainEpochDay(wallet)
      const nonce = await this.nextNonce(wallet, tuple, keys, day)
      const { address, fields } = await this.deriveSipa(wallet, tuple, keys, day, nonce)
      const slot = { day, nonce, ...(owed.kind === "pool" ? { deployment: owed.deployment } : {}) }
      const owes = owed.kind === "pool" ? { kind: owed.kind } : owed
      await this.store.applyAll([
        [address, { type: "derived", fields: { ...fields, slot } }],
        [
          address,
          {
            type: "broadcastOwed",
            address,
            owed: { ...owes, source: { type: "slot" } },
            at: Date.now(),
          },
        ],
      ])
      wakeBroadcasts()
      return getAddress(address)
    })
    this.deriving = run.catch(() => undefined)
    return run
  }

  // Cached: `.at()` re-registers the contract in the PXE, so rebuilding it every call spams
  // "Added contract Broadcaster".
  private async broadcasterFor(
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
  ): Promise<BroadcasterContract> {
    const address = requireTupleField(tuple, "l2Broadcaster")
    const key = address.toLowerCase()
    let broadcaster = this.broadcasters.get(key)
    if (!broadcaster) {
      broadcaster = BroadcasterContract.at(
        AztecAddress.fromStringUnsafe(address),
        await getWebBroadcasterArtifact(wallet, address),
        wallet as never,
      )
      this.broadcasters.set(key, broadcaster)
    }
    return broadcaster
  }

  async depositAddress(
    wallet: ObsidionWallet,
    _contractService: ContractService,
    tag: string,
    opts?: {
      onStage?: (stage: DepositStage) => void
      /** Shown, unfunded addresses still publishing above which no fresh one is derived. */
      publishingLimit?: number
    },
  ): Promise<DepositAddress> {
    this.bind(wallet)
    const tuple = await getOxideTuple(this.config)
    const name = tuple.ensDomain ? `${tag}.${tuple.ensDomain}` : tag
    const publish = (address: Address) => () => this.publish(address, opts?.onStage)

    // Each view gets an address nobody was shown, so senders paying this wallet cannot be linked to
    // each other by a shared deposit address. A pooled one was broadcast in the background, so it
    // is as unlinkable as a fresh derivation and needs no proof; a pool fill still proving is the
    // proof this view waits on.
    const pooled = await this.handOutPooled(tuple, SIPA_POOL_MAX_AGE_MS, true)
    if (pooled) {
      void this.refillPool(wallet, tuple)
      const address = getAddress(pooled.sipaAddress)
      return pooled.broadcast?.state === "landed"
        ? { address, name, source: "pool" }
        : { address, name, publish: publish(address), source: "filling" }
    }

    if (
      opts?.publishingLimit !== undefined &&
      addressesPublishing(this.broadcasts()) >= opts.publishingLimit
    )
      throw new AddressesPublishingError()

    const keys = await this.unlockedKeys(wallet)
    if (!keys) throw new Error("no account for this session — enter with your passkey first")

    opts?.onStage?.("resolving")
    // The address is fully determined by the derivation — the proof and broadcast only tell the
    // relayer it exists — so it is handed back now and its broadcast lands behind it. Funds sent
    // before that sit at the counterfactual address (not lost) but are not swept until it lands.
    const address = await this.deriveSlot(wallet, tuple, keys, {
      kind: "deposit",
      shownAt: Date.now(),
    })
    return { address, name, publish: publish(address), source: "derived" }
  }

  async readyAddress(
    wallet: ObsidionWallet,
    _contractService: ContractService,
    _tag: string,
    maxAgeMs: number,
  ): Promise<{ address: Address; day: number } | null> {
    this.bind(wallet)
    const tuple = await getOxideTuple(this.config)
    const pooled = await this.handOutPooled(tuple, maxAgeMs, false)
    void this.refillPool(wallet, tuple, maxAgeMs)
    return pooled?.slot ? { address: getAddress(pooled.sipaAddress), day: pooled.slot.day } : null
  }

  /**
   * Hands out the account's oldest pooled address, landed ones first, else a fill still proving when
   * `filling`: one write takes it out of the pool and makes its broadcast the user's.
   */
  private async handOutPooled(tuple: OxideEnvTuple, maxAgeMs: number, filling: boolean) {
    const account = loadWalletIdentity()?.address
    if (!account) return undefined
    const oldestDay = (Date.now() - maxAgeMs) / DAY_MS
    const proving = (r: SipaDeposit) => (r.broadcast?.state === "landed" ? 0 : 1)
    const pool = (await loadRecords(this.store.view))
      .filter((r) => inSipaPool(r, account, tuple, oldestDay) && (filling || !proving(r)))
      .sort((a, b) => proving(a) - proving(b) || a.broadcast!.createdAt - b.broadcast!.createdAt)
    return this.store.handOut(
      pool.map((r) => r.sipaAddress),
      Date.now(),
    )
  }

  private refilling = false
  private refillBlockedUntil = 0

  /**
   * Keep SIPA_POOL_TARGET broadcast addresses ready so a Receive or paylink hands one out without
   * proving. The refill only derives and owes: the broadcasts task proves it, after anything the
   * user is waiting on, and the landed broadcast is the pool's. Pool membership still means
   * broadcast.
   */
  private async refillPool(
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    /** Pooled addresses older than this do not count toward the target. */
    maxAgeMs: number = SIPA_POOL_MAX_AGE_MS,
  ): Promise<void> {
    if (this.refilling || Date.now() < this.refillBlockedUntil) return
    this.refilling = true
    try {
      const keys = await this.unlockedKeys(wallet)
      if (!keys) return
      const oldestDay = (Date.now() - maxAgeMs) / DAY_MS
      const account = keys.account.getAddress().toString()
      const pooled = (await loadRecords(this.store.view)).filter((r) =>
        inSipaPool(r, account, tuple, oldestDay),
      ).length
      if (pooled >= SIPA_POOL_TARGET) return
      await this.deriveSlot(wallet, tuple, keys, {
        kind: "pool",
        deployment: sipaPoolDeployment(tuple),
      })
    } catch (err) {
      // ponytail: flat 5-min cooldown; the sync loop retries after it. No backoff ladder.
      console.warn("[sipaGateway] SIPA pool refill failed", err)
      this.refillBlockedUntil = Date.now() + 5 * 60_000
    } finally {
      this.refilling = false
    }
  }

  /** The broadcasts this wallet owes, and those landed. */
  private broadcasts() {
    return broadcastJobs(this.store.view.get().records)
  }

  private job(address: string) {
    return broadcastJob(this.store.view.get().records, address)
  }

  /** Owes a landed broadcast again from L2 block `sinceBlock`; false when it is not landed. */
  private async republish(sipa: Address, sinceBlock: number): Promise<boolean> {
    const at = Date.now()
    const reopened = await this.store.apply(sipa, { type: "broadcastRepublish", sinceBlock, at })
    wakeBroadcasts()
    return !!reopened
  }

  /**
   * Everything the address depends on: the salt hashed from this wallet's self-SIPA key, and
   * the Registry's CREATE2 prediction over the resulting recipient hash. Deterministic in
   * `(day, nonce)`, so the publish step re-derives rather than threading state through.
   */
  private async deriveSipa(
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    keys: { account: ObsidionAccount; msk: Fr },
    day: number,
    nonce: number,
  ) {
    await this.ensureDiscovery(wallet, tuple)
    const selfResolver = new SipaSelfResolver(selfSipaResolverKeys(keys.msk))
    const user = keys.account.getAddress()
    const {
      sipaAddress: address,
      sipaArgs,
      intent,
      resolution,
    } = await selfResolver.resolveAddress({
      protocol: tuple.sipaRecoveryProtocol ?? "legacy-eoa",
      user,
      recoveryAccount: predictAccountAddressLocally(
        requireTupleField(tuple, "accountFactory") as Address,
        deriveBootstrapKey(keys.msk).address,
      ),
      day,
      nonce,
      publicClient: this.publicClient,
      sipaFactory: requireTupleField(tuple, "sipaFactory") as Address,
      forwardingTable: requireTupleField(tuple, "forwardingTable") as Address,
      rollupVersion: BigInt(requireTupleField(tuple, "rollupVersion")),
    })
    const meta = await this.tokenMeta()
    const fields: SipaDepositFields = {
      sipaAddress: address,
      phase: "resolved",
      origin:
        "recoveryAddress" in sipaArgs
          ? {
              protocol: "legacy-eoa",
              sipaFactory: requireTupleField(tuple, "sipaFactory") as Address,
              ...sipaArgs,
              rollupVersion: sipaArgs.rollupVersion.toString(),
            }
          : {
              protocol: "account",
              sipaFactory: requireTupleField(tuple, "sipaFactory") as Address,
              ...sipaArgs,
              rollupVersion: sipaArgs.rollupVersion.toString(),
              recoveryAccount: resolution.recoveryAccount.toString() as Address,
              accountFactory: requireTupleField(tuple, "accountFactory") as Address,
            },
      recipientL2Address: user.toString(),
      messageSecret: resolution.messageSecret.toString(),
      recipientHash: resolution.recipientHash.toString(),
      recoveryAddress: "",
      l1ChainId: this.config.l1ChainId,
      networkId: wallet.networkId,
      tokenAddress: meta.address,
      amount: "0",
      tokenSymbol: meta.symbol,
      startTime: Date.now(),
    }
    return {
      address,
      fields,
      nonce: resolution.nonce,
      resolution,
      selfResolver,
      user,
      intent,
      implementation: sipaArgs.implementation,
      sipaArgs,
    }
  }

  /** Why the ledger last deferred an address: no rail can pay for it until the name lands. */
  private readonly registrationPending = new Map<string, RegistrationPendingError>()

  /**
   * Settles once the address's broadcast landed. The proof is the broadcasts task's: it runs one at
   * a time, after anything owed before it, and survives a reload.
   */
  private async publish(address: Address, onStage?: (stage: DepositStage) => void) {
    if (this.job(address)?.state === "landed") return
    onStage?.("broadcasting")
    await this.waitForBroadcast(address)
  }

  /**
   * Settles once the address's broadcast landed. Rejects with the registration's wait while no
   * rail can pay for it, and with the attempt's error once one fails.
   */
  private waitForBroadcast(address: Address): Promise<void> {
    const { view } = this.store
    const key = address.toLowerCase()
    return new Promise((resolve, reject) => {
      let failures: number | undefined
      let done = false
      const check = () => {
        if (done || !view.get().loaded) return
        const job = this.job(key)
        const pending = this.registrationPending.get(key)
        failures ??= job?.failures ?? 0
        const settle = (fn: () => void) => {
          done = true
          off()
          fn()
        }
        if (!job) return settle(() => reject(new WalletError("deposit.addressUnpublished")))
        if (job.state === "landed") return settle(resolve)
        if (job.state !== "queued") return
        if (pending) return settle(() => reject(pending))
        if (job.failures > failures)
          return settle(() =>
            reject(new WalletError(job.failure?.code ?? "deposit.broadcastFailed")),
          )
      }
      const off = view.subscribe(check)
      check()
    })
  }

  /**
   * Whether the address's broadcast mined: its record's recipient, else the session's account, holds
   * the `SIPA` event its salt names, from `sinceBlock` on when the address is being published again.
   */
  private async broadcastLanded(
    wallet: ObsidionWallet,
    address: string,
    sinceBlock?: number,
  ): Promise<boolean> {
    const record = await this.store.get(address)
    const salt = record?.messageSecret
    const keys = await this.unlockedKeys(wallet)
    if (!salt || !keys) return false
    const tuple = await getOxideTuple(this.config)
    await this.ensureDiscovery(wallet, tuple)
    const events = await fetchSipaEvents(
      wallet,
      AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2Token")),
      record?.recipientL2Address
        ? AztecAddress.fromStringUnsafe(record.recipientL2Address)
        : keys.account.getAddress(),
      sinceBlock === undefined ? undefined : { fromBlock: BlockNumber(sinceBlock) },
    )
    const wanted = salt.toLowerCase()
    return events.some((event) => event.sharedSecretSalt.toString().toLowerCase() === wanted)
  }

  /** What the broadcast ledger runs for a derived deposit address. */
  slotExecutor(wallet: ObsidionWallet): BroadcastExecutor {
    return {
      landed: (job) => this.broadcastLanded(wallet, job.address, job.republishSince),
      send: async (job, attempt) => {
        const slot = (await this.store.get(job.address))?.slot
        if (job.source.type !== "slot" || !slot)
          throw new WalletError("deposit.addressRetired", "not a deposit address")
        this.bind(wallet)
        const keys = await this.unlockedKeys(wallet)
        if (!keys) throw new BroadcastDeferred(Date.now() + BROADCAST_WAIT_MS, "unlock")
        // The broadcast pays with the note a backup passkey's balance move spends.
        if (await balanceMovingNow(keys.account.getAddress().toString()))
          throw new BroadcastDeferred(Date.now() + BROADCAST_WAIT_MS, "balanceMove")
        const tuple = await getOxideTuple(this.config)
        const contractService = ContractService.getInstance()
        let sponsor: ClaimSponsorContext
        try {
          sponsor = await claimSponsorContext(
            { wallet, account: keys.account, contractService },
            RAIL_REGISTERED,
          )
        } catch (err) {
          if (!(err instanceof RegistrationPendingError)) throw err
          this.registrationPending.set(job.address, err)
          throw new BroadcastDeferred(Date.now() + BROADCAST_WAIT_MS, "registration")
        }
        this.registrationPending.delete(job.address)
        // Registered on the pinned deployment's rollup: a fill of the previous one is never served.
        if (job.kind === "pool" && slot.deployment !== sipaPoolDeployment(tuple))
          throw new WalletError("deposit.addressRetired", "pool fill of a retired deployment")
        const entry = { address: getAddress(job.address), day: slot.day, nonce: slot.nonce }
        return this.broadcastSipa(wallet, contractService, tuple, keys, entry, {
          sponsor,
          operationId: attempt.operationId,
          onTxHash: attempt.onTxHash,
        })
      },
      onLanded: (job) => void this.registrationPending.delete(job.address),
    }
  }

  /**
   * What an address that no longer re-derives still publishes: its record, provided the record's
   * args deploy exactly that address under this deployment's factory. An address of another factory
   * is not this deployment's to publish; its record stays for recovery.
   */
  private async recordedPublishInputs(
    address: Address,
    tuple: OxideEnvTuple,
  ): Promise<SipaPublishInputs | null> {
    const recorded = publishInputsFromRecord((await this.store.get(address)) ?? null)
    if (!recorded) return null
    const factory = requireTupleField(tuple, "sipaFactory") as Address
    if (recorded.candidate.sipaFactory.toLowerCase() !== factory.toLowerCase()) return null
    const predicted = await predictSipaCandidate(this.publicClient, recorded.candidate)
    return predicted.toLowerCase() === address.toLowerCase() ? recorded : null
  }

  /**
   * Sponsor the L2 broadcast that tells the relayer the address exists, folding the deferred
   * first-tx subscription in when one is pending. Re-derives from the cached `(day, nonce)` rather
   * than being handed the first derivation's result: the second derivation is INDEPENDENT, which
   * is what makes the equality check below a real check rather than a tautology. An address that
   * no longer re-derives publishes from its record instead; nothing else is published under it.
   */
  private async broadcastSipa(
    wallet: ObsidionWallet,
    contractService: ContractService,
    tuple: OxideEnvTuple,
    keys: { account: ObsidionAccount; msk: Fr },
    entry: { address: Address; day: number; nonce: number },
    opts: {
      onStage?: (stage: DepositStage) => void
      sponsor?: ClaimSponsorContext
      operationId?: string
      onTxHash?: (txHash: string) => Promise<void>
    } = {},
  ): Promise<string> {
    const { onStage, sponsor: prebuiltSponsor, operationId, onTxHash } = opts
    const derived = await this.deriveSipa(wallet, tuple, keys, entry.day, entry.nonce)
    // The user already holds `entry.address` and may have shared it. Broadcasting anything else
    // strands whatever they were sent.
    const inputs: SipaPublishInputs | null =
      derived.address.toLowerCase() === entry.address.toLowerCase()
        ? { ...derived, messageSecret: derived.resolution.messageSecret }
        : await this.recordedPublishInputs(entry.address, tuple)
    if (!inputs) throw new WalletError("deposit.addressRetired", "the address no longer derives")
    const { address, user, messageSecret, intent, sipaArgs } = inputs
    const [deployed, routes] = await Promise.all([
      readSipaDeployed(this.publicClient, address),
      getSipaSweepRoutes(
        this.config,
        tuple,
        sipaArgs,
        "deposit",
        requireTupleField(tuple, "token"),
      ),
    ])
    if (!deployed && !("recoveryAddress" in sipaArgs)) {
      await assertSubsidySweepsSipa(this.publicClient, {
        routes,
        sipaFactory: requireTupleField(tuple, "sipaFactory") as Address,
        intent: OxideSipaIntent.Deposit,
        deployArgs: sipaArgs,
        intentData: intent.intentData,
        sipa: address,
      })
    }

    // The sponsor leg first: a registration the rollup has not imported yet throws here, before
    // anything slow.
    const sponsor =
      prebuiltSponsor ??
      (await claimSponsorContext(
        { wallet, account: keys.account, contractService },
        RAIL_REGISTERED,
      ))
    const { fpcAddress, fpcArtifact, railId, policy, subscribe } = sponsor
    // The payer's note pays; the event is still sent to, and read as, this account.
    const payer = sponsor.payer ?? user
    const scopes = sponsor.payer ? [payer, user] : [user]

    onStage?.("broadcasting")
    // The event rides the pinned bridge's token, where this wallet reads its own SIPA events.
    const token = await getWebOxideToken(
      wallet,
      contractService,
      requireTupleField(tuple, "l2Token"),
    )
    const broadcaster = await this.broadcasterFor(wallet, tuple)
    const interactions = buildSipaSweepBroadcasts(token, broadcaster, {
      recipient: user,
      sharedSecretSalt: messageSecret,
      resweepable: sipaArgs.resweepable,
      intentHash: intent.intentHash,
      sipa: address,
      deployed,
      sipaFactory: requireTupleField(tuple, "sipaFactory") as Address,
      intent: OxideSipaIntent.Deposit,
      deployArgs: sipaArgs,
      intentData: intent.intentData,
      proofs: intent.proofs,
      operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
      chainId: BigInt(this.config.l1ChainId),
      routes,
    })
    const broadcastCalls = (await Promise.all(interactions.map((call) => call.request()))).flatMap(
      (payload) => payload.calls,
    )

    // A first-ever broadcast folds the deferred subscription into this very tx. Later ones ride
    // `sponsor`, which spends one SubscriptionNote use.
    const common = {
      fpcAddress,
      fpcArtifact,
      railId,
      policy,
      user: payer,
      innerCalls: broadcastCalls,
      // The broadcast matches by address or the `ByAny` entry — no class witness.
      classWitnesses: [],
    }
    const payload = subscribe
      ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
      : await buildClaimSponsorPayload(common)

    // NO_FROM: the entrypoint's subscription is the eligibility — no user signature at all. The
    // `SIPA` event is sent to this account, so this PXE discovers what it just broadcast.
    // Resolves once mined.
    const { receipt } = await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: scopes,
      fee: claimFpcSponsoredFee(policy, common.innerCalls),
      operationId,
      ...(onTxHash ? { onTxHash } : {}),
    })
    const txHash = receipt.txHash.toString()
    if (subscribe) noteSubscribed(keys.account, fpcAddress, railId)
    maybeRefuelFpc({ wallet, contractService, fpc: { address: fpcAddress, artifact: fpcArtifact } })
    return txHash
  }

  async broadcastTxHashes(
    wallet: ObsidionWallet,
    user: AztecAddress,
    fromBlock: number,
  ): Promise<Set<string>> {
    const tuple = await getOxideTuple(this.config)
    await this.ensureDiscovery(wallet, tuple)
    const token = AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2Token"))
    return readSipaBroadcastTxHashes(wallet, token, user, fromBlock)
  }

  async deposit(
    params: Parameters<SipaDepositGateway["deposit"]>[0],
  ): Promise<{ txHash: Hex; address: Address; name: string }> {
    const onStage = params.onStage ?? (() => {})
    // Funds the address the caller is already showing. Deriving one here would send to an address
    // the user never saw — and, since each derivation is single-use, burn a second proof.
    const { address, name, publish } = params.target
    const [meta, tuple] = await Promise.all([this.tokenMeta(), getOxideTuple(this.config)])
    const token = params.token?.address ?? (requireTupleField(tuple, "token") as Address)
    const decimals = params.token?.decimals ?? meta.decimals
    const amount = parseUnits(params.amountDisplay, decimals)

    // The fee and the cap are the row the token settles on, in the row token's units; every picker token is a dollar
    // stable, so compare 1:1.
    const {
      fee: feeDisplay,
      txAmountCap: cap,
      token: rowToken,
    } = await loadDepositDisplayFacts(
      params.token?.settlesIn ? { settlesIn: params.token.settlesIn } : undefined,
    )
    const outside = depositWindowError(
      amount,
      parseUnits(feeDisplay, decimals),
      decimals,
      params.tokenSymbol ?? meta.symbol,
      cap,
      (await tokenMetadata(this.config, rowToken)).decimals,
    )
    if (outside) throw new Error(outside)

    // Form gate should have stopped a known shortfall. Re-check before waiting on publish / mint so
    // an overspend never burns a long prove-and-broadcast wait then a reportable modal.
    if (params.from && !params.mint) {
      const balance = await readL1DepositTokenBalance(params.from, token)
      if (balance.raw < amount) throw new InsufficientL1BalanceError(balance)
    }

    if (publish) void publish().catch(() => {})

    // Desktop launcher: no injected wallet exists in the dedicated Chrome profile, so the prepared
    // transfer is handed to a helper page in the user's DEFAULT browser (where their wallet lives)
    // and we wait for the reported hash. Receipt-watching runs over our own RPC client.
    if (isDesktopL1SubmitActive()) {
      if (params.mint) {
        throw new Error(
          "Minting test tokens isn't available through the browser bridge — use a browser with an injected wallet",
        )
      }
      await params.preflight({ feeDisplay })
      onStage("awaiting-browser")
      const txHash = await submitViaDesktopBridge({
        onHelperOpened: params.onBrowserSubmit,
        // The helper page can stay open for minutes, so capacity is read again when it is about to send.
        recheck: () => params.preflight({ feeDisplay }),
        beforeApprove: params.beforeApprove,
        tx: {
          to: token,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "transfer",
            args: [address, amount],
          }),
          chainId: this.config.l1ChainId,
        },
        display: {
          title: "Fund your zk.money deposit",
          lines: [
            ["Amount", `${params.amountDisplay} ${params.tokenSymbol ?? meta.symbol}`],
            ["Deposit address", address],
            ["Token contract", token],
            ["Network", l1ChainFor(this.config.l1ChainId).name],
            [
              "Network capacity",
              "Checked again when you click send. A check doesn't reserve capacity, so processing can still wait.",
            ],
          ],
        },
      })
      onStage("confirming")
      params.onSubmitted?.(txHash)
      await confirmed(this.publicClient, txHash)
      if (params.record !== false)
        await this.stampFunding(address, {
          fundingTxHash: txHash,
          walletName: params.walletName,
          tokenSymbol: params.tokenSymbol,
        })
      onStage("done")
      return { txHash, address, name }
    }

    onStage("connecting")
    const { walletClient, account, chain } = await getL1Clients(this.config.l1ChainId, params.from)

    if (params.mint) {
      onStage("minting")
      const mintHash = await walletClient.writeContract({
        address: token,
        abi: SANDBOX_MINT_ABI,
        functionName: "mint",
        args: [account, amount],
        account,
        chain,
      })
      await this.publicClient.waitForTransactionReceipt({ hash: mintHash })
    }

    // Last stop before the wallet prompt — account may have moved since the form ceiling was read.
    const balance = await readL1DepositTokenBalance(account, token)
    if (balance.raw < amount) throw new InsufficientL1BalanceError(balance)
    await params.preflight({ feeDisplay })

    onStage("sending")
    const txHash = await walletClient.writeContract({
      address: token,
      abi: erc20Abi,
      functionName: "transfer",
      args: [address, amount],
      account,
      chain,
    })
    onStage("confirming")
    params.onSubmitted?.(txHash)
    await confirmed(this.publicClient, txHash)
    if (params.record !== false)
      await this.stampFunding(address, {
        fundingTxHash: txHash,
        walletName: params.walletName,
        walletAddress: account,
        tokenSymbol: params.tokenSymbol,
      })
    onStage("done")
    return { txHash, address, name }
  }

  /**
   * The transfer is already confirmed on L1 by the time this runs, so a failed local write costs a
   * display row and nothing more. Reporting it as a failed deposit would be a lie.
   */
  private async stampFunding(address: Address, stamp: FundingStamp): Promise<void> {
    try {
      await stampFundingTx(this.store, this.pendingFundingTx, address, stamp)
    } catch (err) {
      console.warn("[sipaGateway] could not record the funding transaction locally", err)
    }
    // Funds wait on its broadcast now: it goes first among what is owed.
    wakeBroadcasts()
  }

  /** They run while the first balance is read, and the pass finds them cached. */
  async warm(): Promise<void> {
    const tuple = await getOxideTuple(this.config)
    await Promise.all([
      this.tokenMeta(),
      deploymentScanRange(this.publicClient, tuple),
      // The discovery setup the first pass waits on selects from these.
      readResolverOperatorRecords(
        this.publicClient,
        requireTupleField(tuple, "accountMetadataRegistry") as Address,
        tuple,
      ),
    ])
  }

  /**
   * An observe-only pass over `recipient`'s SIPAs: L1 reads and record writes, no PXE work and no
   * account built. Null while locked.
   */
  async observe(wallet: ObsidionWallet, recipient: string): Promise<SipaDepositSyncResult | null> {
    const msk = await getAuthService().getSecretKey()
    if (!msk) return null
    const tuple = await getOxideTuple(this.config)
    const rows = await this.syncRows(wallet.networkId, tuple)
    return this.serial(async () =>
      syncSipaDeposits({
        ...this.syncDeps(wallet, tuple, rows, msk, AztecAddress.fromStringUnsafe(recipient)),
        observeOnly: true,
      }),
    )
  }

  // Passes write the same records and cursor, so one runs at a time.
  private passes: Promise<unknown> = Promise.resolve()
  private serial<T>(pass: () => Promise<T>): Promise<T> {
    const next = this.passes.then(pass, pass)
    this.passes = next.catch(() => {})
    return next
  }

  /** The rows a pass claims through. Every sweep recorded before rows was claimed through the pinned bridge. */
  private async syncRows(networkId: string, tuple: OxideEnvTuple): Promise<SipaRow[]> {
    const [meta, rows] = await Promise.all([this.tokenMeta(), this.rows()])
    await this.store.stampSweepRows(networkId, {
      portal: requireTupleField(tuple, "portal") as Address,
      l2Token: requireTupleField(tuple, "l2Token"),
      token: meta,
    })
    return rows
  }

  /**
   * Gives each upgrade batch the migration executor deposits straight into a portal, with no SIPA, a
   * deposit record, so the pass that follows reads its deposit with every other SIPA's and claims it.
   * Reads no chain. A failure is logged and the next pass tries again.
   */
  private async discoverDirectDeposits(
    networkId: string,
    tuple: OxideEnvTuple,
    rows: SipaRow[],
    keys: { account: ObsidionAccount; msk: Fr },
  ): Promise<void> {
    try {
      const recipient = keys.account.getAddress()
      const selfResolver = new SipaSelfResolver(selfSipaResolverKeys(keys.msk))
      const recoveryAccount = predictAccountAddressLocally(
        requireTupleField(tuple, "accountFactory") as Address,
        deriveBootstrapKey(keys.msk).address,
      )
      await ensureDirectMigrationDepositRecords({
        store: this.store,
        // Only this account's runs: a run's key ends in its account (`webMetadataMigrationKey`).
        batches: async () =>
          (
            await UpgradeActivity.get(webStorage).directBatches()
          ).filter((batch) =>
            batch.run.toLowerCase().endsWith(`/${recipient.toString().toLowerCase()}`),
          ),
        rows,
        // `webMetadataMigrationKey` saves the run's destination portal as its second segment.
        destinationPortal: (batch) => batch.run.split("/")[1] as Address | undefined,
        recipient: recipient.toString(),
        l1ChainId: this.config.l1ChainId,
        networkId,
        secret: (direct) =>
          migrationDirectCommitment(
            { selfResolver, recipient, recoveryAccount },
            direct.day,
            direct.nonce,
          ),
      })
    } catch (err) {
      console.warn("[sipaGateway] direct migration deposit records failed:", err)
    }
  }

  /** What every pass shares, full or observe-only. */
  private syncDeps(
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    rows: SipaRow[],
    msk: Fr,
    recipient: AztecAddress,
  ) {
    return {
      publicClient: this.publicClient,
      node: wallet.node as never,
      wallet,
      store: this.store,
      db: session().db,
      tuple,
      recipient,
      stealthPublicKey: deriveStealthKey(msk).publicKey,
      masterNullifierHidingKey: deriveMasterNullifierHidingSecretKey(msk),
      recoveryAccount: predictAccountAddressLocally(
        requireTupleField(tuple, "accountFactory") as Address,
        deriveBootstrapKey(msk).address,
      ),
      rows,
      l1ChainId: this.config.l1ChainId,
      networkId: wallet.networkId,
      registrationScheduleFor: registrationScheduleForSipa,
      onFundingWalletDetected: upsertDepositL1WalletContact,
      onSweptAddressFunded: async (sipa: Address) => {
        const since = Number(await wallet.node.getBlockNumber())
        if (!(await this.republish(sipa, since)))
          console.warn(
            `[sipaGateway] ${sipa} has no landed broadcast to repeat; stuck exits remain`,
          )
      },
      // Only this wallet's own broadcasts can be repeated; a resolver-published address cannot.
      onSweepOverdue: async (sipa: Address) =>
        this.republish(sipa, Number(await wallet.node.getBlockNumber())),
      // The account has no on-chain creation block, and no deposit to it predates the deployment.
      historyStartBlock: async (head: bigint) =>
        (await deploymentScanRange(this.publicClient, tuple, head)).fromBlock,
      txAmountCap: (row: SipaRow) => txAmountCap(this.publicClient, row.portal),
    }
  }

  async sync(
    wallet: ObsidionWallet,
    tokenService: TokenService,
    opts: { onProgress?: (done: number, total: number) => void } = {},
  ): Promise<SipaDepositSyncResult | null> {
    this.bind(wallet)
    // Discovery needs no key, but the claim path derives the stealth key and
    // simulates from the account — both need an unlocked session.
    const keys = await this.unlockedKeys(wallet)
    if (!keys) return null
    const tuple = await getOxideTuple(this.config)

    await this.ensureDiscovery(wallet, tuple)

    const rows = await this.syncRows(wallet.networkId, tuple)
    const pinnedL2Token = requireTupleField(tuple, "l2Token").toLowerCase()

    const result = await this.serial(async () => {
      await this.discoverDirectDeposits(wallet.networkId, tuple, rows, keys)
      return syncSipaDeposits({
        ...this.syncDeps(wallet, tuple, rows, keys.msk, keys.account.getAddress()),
        tokenServiceFor: (l2Token) =>
          l2Token.toLowerCase() === pinnedL2Token
            ? Promise.resolve(tokenService)
            : l2TokenService(wallet, keys.account, l2Token),
        refreshBalance: () => WalletSyncCoordinator.refreshBalance(),
        onProgress: opts.onProgress,
      })
    })
    // This pass is what creates the records the funding hashes were waiting on.
    await drainFundingTxStash(this.store, this.pendingFundingTx)

    // The sync loop is the pool's heartbeat: fills it before the first Receive of a session and
    // retries failed fills. No-ops while full, locked, or pre-claim (no handle yet).
    if (loadWalletIdentity()?.handle) {
      void session()
        .milestones.after(POOL_AFTER)
        .then(async (over) => {
          if (over) await this.refillPool(wallet, tuple)
        })
    }
    return result
  }

  async syncRecipient(
    wallet: ObsidionWallet,
    recipient: AztecAddress,
    tokenServiceFor: NonNullable<SipaDepositSyncDeps["tokenServiceFor"]>,
  ): Promise<{ completed: boolean; result?: SipaDepositSyncResult }> {
    try {
      this.bind(wallet)
      const keys = await this.unlockedKeys(wallet)
      if (!keys) return { completed: false }
      const tuple = await getOxideTuple(this.config)
      await this.ensureDiscovery(wallet, tuple)
      const rows = await this.syncRows(wallet.networkId, tuple)
      const result = await this.serial(async () =>
        syncSipaDeposits({
          ...this.syncDeps(wallet, tuple, rows, keys.msk, recipient),
          skipCatchUp: true,
          tokenServiceFor,
        }),
      )
      return { completed: result.complete, result }
    } catch (err) {
      console.warn(`[sipaGateway] claims pass for ${recipient} failed`, err)
      return { completed: false }
    }
  }

  resolverPayments(networkId: string, onFunded: () => void): ResolverPaymentWatcher {
    let cached: { at: number; deployments: Promise<ResolverDeployment[]> } | undefined
    const deployments = () => {
      if (!cached || Date.now() - cached.at > RESOLVER_DEPLOYMENTS_TTL_MS) {
        const pending = this.resolverDeployments()
        cached = { at: Date.now(), deployments: pending }
        pending.catch(() => {
          if (cached?.deployments === pending) cached = undefined
        })
      }
      return cached.deployments
    }
    return new ResolverPaymentWatcher({
      deployments,
      keys: async () => {
        const keys = await resolverPaymentKeys()
        return (
          keys && { stealthScalar: deriveStealthKey(keys.msk).scalar, recipient: keys.recipient }
        )
      },
      readHoldings: (holdings) => readSipaHoldingsAtHead(this.publicClient, holdings),
      store: this.store,
      l1ChainId: this.config.l1ChainId,
      networkId,
      onFunded,
    })
  }

  /**
   * The pinned deployment with every token its SIPAs take: an address commits to the table, and the
   * sync pass claims each sweep on the row it settled on.
   */
  private async resolverDeployments(): Promise<ResolverDeployment[]> {
    const keys = await resolverPaymentKeys()
    if (!keys) throw new Error("locked")
    const [tuple, meta, rows] = await Promise.all([
      getOxideTuple(this.config),
      this.tokenMeta(),
      this.rows(),
    ])
    const sources: ResolverDeploymentSource[] = [
      {
        tuple,
        tokens: [
          meta,
          ...sipaRowFundingTokens(rows).filter(
            (t) => t.address.toLowerCase() !== meta.address.toLowerCase(),
          ),
        ],
      },
    ]
    return readResolverDeployments({
      publicClient: this.publicClient,
      sources,
      recoveryAccount: predictAccountAddressLocally(
        requireTupleField(tuple, "accountFactory") as Address,
        deriveBootstrapKey(keys.msk).address,
      ),
      recipient: keys.recipient,
      stealthPublicKey: deriveStealthKey(keys.msk).publicKey,
    })
  }
}

/**
 * The master secret and the entered account's L2 address, or null while locked. Read without the
 * PXE account, so polling never waits on or adds to PXE work.
 */
async function resolverPaymentKeys(): Promise<{ msk: Fr; recipient: AztecAddress } | null> {
  const msk = await getAuthService().getSecretKey()
  const address = loadWalletIdentity()?.address
  return msk && address ? { msk, recipient: AztecAddress.fromStringUnsafe(address) } : null
}

/** A mined-but-reverted transfer funded nothing; it must never be stamped as a deposit. */
async function confirmed(publicClient: PublicClient, hash: Hex): Promise<void> {
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  if (receipt.status !== "success") throw new Error(`Funding transfer ${hash} reverted`)
}

type FundingTxStore = Pick<SipaDeposits, "get" | "apply">

/** What the self-initiated funding path knows about the transfer it just made. */
export type FundingStamp = Pick<SipaDeposit, "fundingTxHash" | "walletName" | "walletAddress"> &
  Partial<Pick<SipaDeposit, "tokenSymbol">> & {
    fundingTxHash: Hex
  }

/** Stamp the transfer onto the deposit it funded. False when event discovery has not created it yet. */
async function patchFundingTx(
  store: FundingTxStore,
  sipa: Address,
  stamp: FundingStamp,
): Promise<boolean> {
  if (!(await store.get(sipa))) return false
  await store.apply(sipa, { type: "fundingSent", fields: stamp })
  return true
}

/**
 * Record the confirmed L1 transfer on the deposit it funded. Only the self-initiated path knows the
 * hash — a third-party sender's is invisible — and only the sync loop's event discovery may CREATE
 * a record, since the event fields recovery needs are not in hand here. The funding receipt usually
 * beats that discovery by several seconds, so an unmatched hash waits in `pending` for the next
 * sync to drain. The stash is in memory only: an app close before that tick costs a display row.
 *
 * Exported with `drainFundingTxStash` for the race test — the stamp and the record's creation are
 * concurrent, and losing to it is the common case, not the edge one.
 */
export async function stampFundingTx(
  store: FundingTxStore,
  pending: Map<string, FundingStamp>,
  sipa: Address,
  stamp: FundingStamp,
): Promise<void> {
  if (!(await patchFundingTx(store, sipa, stamp))) {
    pending.set(sipa.toLowerCase(), stamp)
  }
}

/** Land every stashed hash whose record now exists, leaving the rest for a later pass. */
export async function drainFundingTxStash(
  store: FundingTxStore,
  pending: Map<string, FundingStamp>,
): Promise<void> {
  for (const [sipa, stamp] of [...pending]) {
    if (await patchFundingTx(store, sipa as Address, stamp)) pending.delete(sipa)
  }
}
