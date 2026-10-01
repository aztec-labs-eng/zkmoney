import { getWebBroadcasterArtifact, getWebOxideToken } from "../../config/classArtifacts"
import type { PotSaltIndex } from "../paylink/potDeposits"
/**
 * The SIPA deposit rail for the browser — the realistic L1→L2 funding path
 * (oxide's Segregated Incoming Payment Addresses), composing the front-core
 * wiring (`setupSipaDiscovery` / `syncSipaDeposits`) over a browser PXE.
 * Discovery and sync ride front-core, while this file owns the address-derivation cache, publish
 * deduplication, the sponsored broadcast batch, and the L1 transfer. The
 * wallet, the `ContractService` and the `TokenService` are INJECTED per call
 * from the shared front-core contexts — the gateway never builds its own.
 *
 * Receiving: the recipient derives its own deposit address rather than asking the resolver for one.
 * ECDH is symmetric, so `SipaSelfResolver` reproduces exactly what the resolver would have derived
 * from the user's registry stealth key and the resolver's — no gateway, no CCIP read, no CORS. The
 * relayer still has to learn the address exists, which is what the SIPA broadcast does with no
 * user signature: the token sends this wallet a `SIPA` event and the `Broadcaster` publishes the
 * sweep's L1 operation. The calls are whitelisted members of a ClaimFPC batch like every other
 * sponsored call — the FPC only pays, and eligibility is the entrypoint's subscription — so a
 * first-ever Receive folds the deferred subscription into that same tx. From there the rail is
 * unchanged — a sender does a plain ERC-20 transfer, the relayer sweeps into the portal, this
 * wallet discovers the event, reads the L1 `Sweep` for the claim inputs, and lazy-claims via
 * `TokenService.claimSweptDeposit` (the free `store_deposit` utility sim) — after which the shared
 * asset layer's balance reflects the credit.
 */
import { NO_FROM } from "@aztec/aztec.js/account"
import type { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxHash } from "@aztec/stdlib/tx"
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  parseAbi,
  parseUnits,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { DEFAULT_DECIMALS, quotedDepositFee } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildSipaSweepBroadcasts,
  predictAccountAddress,
  deriveSharedSecret,
  chainEpochDay,
  DEFAULT_CONTRACTS,
  claimFpcSponsoredFee,
  type ClaimSponsorContext,
  ContractService,
  fetchSipaEvents,
  readSipaBroadcastTxHashes,
  fetchSipaResolverOperators,
  type ObsidionAccount,
  type ObsidionWallet,
  readDepositFee,
  resolverSelectionPolicy,
  selectManifestResolverOperator,
  selfSipaNonce,
  type SelfResolvedSipa,
  BroadcasterContract,
  type SipaResolverOperatorRecord,
  SipaSelfResolver,
  type TokenService,
  TX_AMOUNT_CAP,
} from "@obsidion/sdk"
import {
  deploymentScanRange,
  depositSipaImplementation,
  deriveStealthKey,
  deriveBootstrapKey,
  isFailedSubmission,
  setupSipaDiscovery,
  syncSipaDeposits,
  SIPADepositStore,
  trackSubmission,
  upsertDepositL1WalletContact,
  WalletSyncCoordinator,
  bootPriority,
  type SIPADepositRecord,
  type SipaDepositSyncResult,
  type SipaFundingToken,
} from "@obsidion/front-core"
import { getConfig, l1ChainFor } from "../../config/env"
import { isDesktopL1SubmitActive, submitViaDesktopBridge } from "../../platform/desktopBridge"
import { getOxideTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { walletStorage } from "../../platform/storage/walletStorage"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { fpcFundingCut } from "../fees/fpcFundingCut"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { claimSponsorContext, noteSubscribed } from "../onboarding/claimSponsorship"
import { RegistrationPendingError } from "../onboarding/registrationRail"
import { registrationScheduleForSipa } from "../onboarding/webRegistration"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { trackBackgroundProve, userFlowActive } from "../provingGate"
import { getL1Clients } from "./l1Wallet"
import { InsufficientL1BalanceError, readL1DepositTokenBalance } from "./l1DepositTokenBalance"
import { sipaFundingTokens } from "./loadDepositFacts"

/** TestERC20 mint is minter-gated (sandbox faucet convenience; a real sender already holds funds). */
const TEST_ERC20_MINT_ABI = parseAbi(["function mint(address to, uint256 amount)"])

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
   * Proves and sends the L2 broadcast that makes this address sweepable; settles once it landed.
   * Absent when the address is known published. Runs once: later calls share the first run. Funds
   * sent before it settles are not lost — they sit at the counterfactual address until the relayer
   * is told about it — but they are not swept either. Throws `RegistrationPendingError` while no
   * rail can pay for the broadcast; the sync loop sends it once one can.
   */
  publish?: (opts?: SipaPublishOptions) => Promise<void>
}

interface PublishRun extends SipaPublishOptions {
  onStage?: (stage: DepositStage) => void
  /** A sponsor context the refill already built. */
  sponsor?: ClaimSponsorContext
}

export interface SipaPublishOptions {
  /** The user operation the caller runs this proof as. */
  operationId?: string
  /**
   * Stamp the broadcast's hash on the cached address at submit, so a reload skips a second
   * broadcast and the operation counts as sent. Leave unset while the caller has more to write.
   */
  saveHash?: boolean
}

/**
 * A derived address plus what it takes to publish it later. `(day, nonce)` regenerate the
 * resolution exactly, so nothing secret is persisted.
 */
interface CachedSipa {
  address: Address
  day: number
  nonce: number
  published: boolean
  /** The broadcast reached the node under this hash; the chain decides whether it landed. */
  broadcastTxHash?: string
}

// Every field is checked `nonce` is what regenerates the
// message secret, and a missing one makes the publish step derive a DIFFERENT address than the
// one already handed to the user.
function isCachedSipa(v: unknown): v is CachedSipa {
  const e = v as CachedSipa
  return (
    typeof e?.address === "string" &&
    Number.isInteger(e.day) &&
    Number.isInteger(e.nonce) &&
    typeof e.published === "boolean"
  )
}

/**
 * Exported for the cache tests: every branch below routes funds, and a mistake is only visible
 * once a sender has already paid an address nobody sweeps.
 */
export function readCachedSipa(key: string): CachedSipa | null {
  try {
    const raw = walletStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return isCachedSipa(parsed) ? parsed : null
  } catch {
    return null
  }
}

function isPublished(cacheKey: string, entry: CachedSipa): boolean {
  const current = readCachedSipa(cacheKey)
  return !!current?.published && current.day === entry.day && current.nonce === entry.nonce
}

/**
 * Only stamp the entry this publish actually broadcast. A slower publish finishing after a newer
 * derivation replaced it would otherwise mark the NEW address published without ever having told
 * the relayer about it. Resolves once the stamp is saved: an address whose stamp is lost would be
 * handed out again as unpublished, and two senders would share it.
 */
async function markPublished(cacheKey: string, entry: CachedSipa): Promise<void> {
  const current = readCachedSipa(cacheKey)
  if (current?.day === entry.day && current?.nonce === entry.nonce) {
    await saveCachedSipa(cacheKey, { ...entry, published: true, broadcastTxHash: undefined })
  }
}

/** Where a broadcast already sent stands. Only `dropped` calls for a second one. */
export type BroadcastState = "included" | "pending" | "dropped"

/** A pot whose escrow receives deposits by address. */
export interface PotDepositTarget {
  escrow: AztecAddress
  /** The announcing member's stealth secret for this pot (`potMemberStealthSecret`). */
  stealthSecret: Fr
  fragment: string
  /** The announcing member's roster slot. */
  memberIndex: number
}

/** What an address is derived for: the recipient, the stealth scalar behind its shared secret, and the record it keeps. */
interface SipaTarget {
  recipient: AztecAddress
  stealthScalar: bigint
  recoveryAccount: Address
  record?: Pick<SIPADepositRecord, "intent" | "potFragment" | "potMember">
}

/** An unreachable node reads as `pending`: nothing is repeated, and nothing is marked, on a guess. */
export async function broadcastState(
  wallet: Pick<ObsidionWallet, "node">,
  txHash: string,
): Promise<BroadcastState> {
  try {
    const receipt = await wallet.node.getTxReceipt(TxHash.fromString(txHash))
    if (isFailedSubmission(receipt)) return "dropped"
    return receipt.blockNumber !== undefined ? "included" : "pending"
  } catch {
    return "pending"
  }
}

interface BroadcastWait {
  intervalMs: number
  timeoutMs: number
  sleep?: (ms: number) => Promise<void>
}

/** How long a `publish` waits on a broadcast an earlier page sent before giving up. */
const BROADCAST_WAIT: BroadcastWait = { intervalMs: 5_000, timeoutMs: 5 * 60_000 }

/**
 * An address's `publish`, run once however often it is called. One another view has published
 * since sends nothing. One whose earlier broadcast is `pending` waits for the chain: included, it
 * is marked published; dropped, it is sent again.
 */
export function makePublish(deps: {
  published: () => boolean
  send: (opts?: SipaPublishOptions) => Promise<void>
  pending?: { state: () => Promise<BroadcastState>; markPublished: () => void | Promise<void> }
  wait?: BroadcastWait
}): (opts?: SipaPublishOptions) => Promise<void> {
  let run: Promise<void> | undefined
  const {
    intervalMs,
    timeoutMs,
    sleep = (ms: number) => new Promise((r) => setTimeout(r, ms)),
  } = deps.wait ?? BROADCAST_WAIT
  const awaitPending = async (
    pending: NonNullable<typeof deps.pending>,
    opts?: SipaPublishOptions,
  ) => {
    for (let waited = 0; ; waited += intervalMs) {
      const state = await pending.state()
      if (state === "included") return pending.markPublished()
      if (state === "dropped") return deps.send(opts)
      if (waited >= timeoutMs) throw new Error("The address is still being published. Try again.")
      await sleep(intervalMs)
    }
  }
  const once = async (opts?: SipaPublishOptions) => {
    if (deps.published()) return
    if (deps.pending) return awaitPending(deps.pending, opts)
    return deps.send(opts)
  }
  return (opts) => (run ??= once(opts))
}

export function writeCachedSipa(key: string, entry: CachedSipa): void {
  walletStorage.setItem(key, JSON.stringify(entry))
}

/** A slot about to be handed out: saved first, so a later sync can still find and broadcast it. */
export function saveCachedSipa(key: string, entry: CachedSipa): Promise<void> {
  return walletStorage.commitItem(key, JSON.stringify(entry))
}

/** Identifies one derivation, so a publish can never be shared with the address that replaced it. */
export function publishKey(cacheKey: string, entry: CachedSipa): string {
  return `${cacheKey}:${entry.day}:${entry.nonce}`
}

/**
 * How many broadcast addresses the pool keeps ready. A landed broadcast never expires — its L1
 * operation is on-chain and the relayer watches it with no listen timeout — so pooled entries are
 * good until popped. Each fill burns one sponsored-broadcast slot of the daily quota.
 */
export const SIPA_POOL_TARGET = 1

const poolStorageKey = (cacheKey: string) => `${cacheKey}.pool`

/**
 * The pool of never-handed-out addresses, scoped by the same cache key as the single slot — a
 * deployment roll or account change orphans the whole batch at once. POOL MEMBERSHIP MEANS
 * BROADCAST: an entry is appended only after its broadcast tx mined, and the read drops anything
 * else, so every pooled address is sweepable the moment it is shown. Malformed entries are dropped
 * rather than failing the read: losing a pooled entry costs a proof, not funds.
 */
export function readSipaPool(cacheKey: string): CachedSipa[] {
  try {
    const raw = walletStorage.getItem(poolStorageKey(cacheKey))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((e) => isCachedSipa(e) && e.published) : []
  } catch {
    return []
  }
}

function writeSipaPool(cacheKey: string, entries: CachedSipa[]): void {
  walletStorage.setItem(poolStorageKey(cacheKey), JSON.stringify(entries))
}

/**
 * Pop the oldest entry into the slot, as one transaction: the pool loses it as the slot gains it,
 * so it is never handed out twice and never lost between the two. Resolves once saved: an address
 * whose move failed must not be shown.
 */
export async function takeFromSipaPool(cacheKey: string): Promise<CachedSipa | null> {
  const [pick, ...rest] = readSipaPool(cacheKey)
  if (!pick) return null
  await walletStorage.commitTransaction([
    [poolStorageKey(cacheKey), JSON.stringify(rest)],
    [cacheKey, JSON.stringify(pick)],
  ])
  return pick
}

/** Callers append only entries whose broadcast has landed (`published: true`). */
export function appendToSipaPool(cacheKey: string, entry: CachedSipa): void {
  writeSipaPool(cacheKey, [...readSipaPool(cacheKey), entry])
}

/**
 * Every slot under `prefix` (one per tag) whose address was handed out but never broadcast. The
 * broadcast is the account's, not the tag's, so a slot left behind by a name lost after the
 * hand-out still belongs here. Pool keys carry a `.pool` suffix and are not slots.
 */
export function readUnpublishedSlots(prefix: string): Array<{ key: string; entry: CachedSipa }> {
  const slots: Array<{ key: string; entry: CachedSipa }> = []
  for (const key of walletStorage.keys()) {
    if (!key.startsWith(prefix) || key.slice(prefix.length).includes(".")) continue
    const entry = readCachedSipa(key)
    if (entry && !entry.published) slots.push({ key, entry })
  }
  return slots
}

/**
 * The next self-resolution nonce for this account today. Slots are handed out in order; the local
 * counter covers what this device derived, `floor` is what the chain already shows broadcast today
 * (another device, or this one before its storage was cleared), and the higher of the two wins. One
 * key per scope, reset when the day rolls. Scope is the account, not the view: every view derives
 * from the same stealth key, so they share one nonce space.
 */
export async function nextSelfSipaNonce(scope: string, day: number, floor = 0): Promise<number> {
  const key = `${scope}.slot`
  let slot = floor
  try {
    const stored = JSON.parse(walletStorage.getItem(key) ?? "null")
    if (stored?.day === day && Number.isInteger(stored.next)) slot = Math.max(slot, stored.next)
  } catch {
    // corrupt entry: the chain-derived floor still applies
  }
  // Saved before the nonce is used, so a reload never hands the same slot out again.
  await walletStorage.commitItem(key, JSON.stringify({ day, next: slot + 1 }))
  return selfSipaNonce(slot)
}

export function selfSipaScope(network: string, account: string): string {
  return `webwallet.sipa.${network}.${account}`
}

export type SipaCacheDecision = "republish" | "derive"

/**
 * Each address is handed out once: a published entry has been shown to someone, so the next view
 * derives a new one rather than linking a second sender to the first.
 *
 * `republish` is the one case worth keeping an entry for — an address whose broadcast never
 * landed. Abandoning it would strand anything already sent to it, so the next view finishes
 * publishing it instead; `(day, nonce)` regenerate the derivation exactly, whatever day it is now.
 */
export function decideSipaCache(cached: CachedSipa | null, fresh: boolean): SipaCacheDecision {
  if (fresh || !cached || cached.published) return "derive"
  return "republish"
}

/**
 * Why a send cannot be swept, or undefined when it can. Below the quoted fee nothing is left to
 * credit and the sweep itself hard-reverts, stranding the funds; above the cap the portal refuses
 * what it would take in. `amount` and `fee` must be in the same token's
 * units, which `decimals` and `symbol` name.
 */
export function depositWindowError(
  amount: bigint,
  fee: bigint,
  decimals: number,
  symbol: string,
): string | undefined {
  if (amount <= fee)
    return `Amount must exceed the deposit fee (${formatUnits(fee, decimals)} ${symbol})`
  const capDisplay = formatUnits(TX_AMOUNT_CAP, DEFAULT_DECIMALS)
  if (amount - fee > parseUnits(capDisplay, decimals)) {
    return "This amount is over the network's maximum per deposit"
  }
  return undefined
}

export interface SipaDepositGateway {
  /**
   * A single-use deposit address for THIS wallet. Pops a pooled pre-broadcast entry when one is
   * ready (no proof). An empty pool derives and publishes — that path needs an unlocked session
   * and costs a proof plus one sponsored-broadcast slot. `fresh` skips finishing an unpublished
   * slot and still prefers the pool. Callers resolve once per view rather than per render. A
   * proof runs only when the caller calls `publish`, inside its own operation.
   */
  depositAddress(
    wallet: ObsidionWallet,
    contractService: ContractService,
    tag: string,
    opts?: { fresh?: boolean; onStage?: (stage: DepositStage) => void },
  ): Promise<DepositAddress>
  /**
   * A pooled, already-broadcast address, or null when the pool holds none. Never proves, never
   * prompts a passkey, so screens may call it on open without a click. Popping consumes the entry.
   */
  pooledDepositAddress(
    wallet: ObsidionWallet,
    contractService: ContractService,
    tag: string,
  ): Promise<DepositAddress | null>
  /**
   * Whether the address handed out for `tag` has had its broadcast land — the deferred slot the
   * sync loop finishes in the background. A screen holding a deferred address polls this to
   * re-enable wallet funding in place, without re-deriving. Address-matched, so a replacement
   * derivation never reads as this one published.
   */
  addressPublished(tag: string, address: Address): Promise<boolean>
  /**
   * Full self-initiated deposit: transfer `amountDisplay` of the token from the connected L1 wallet
   * to `target` (optionally minting first on the sandbox faucet token), waiting for that address's
   * broadcast to land first so the relayer will sweep it. `from` pins the sending account to the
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
    /** ERC-20 to transfer instead of the manifest token (mainnet USDC/USDT, swapped by the sweep). */
    token?: { address: Address; decimals: number }
    mint?: boolean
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
  /** Run discovery (once) + a claim sync pass. Returns null while locked. */
  sync(
    wallet: ObsidionWallet,
    tokenService: TokenService,
    opts?: { onProgress?: (done: number, total: number) => void },
  ): Promise<SipaDepositSyncResult | null>
  /** Token display metadata (read once off L1). */
  tokenMeta(): Promise<{ address: Address; symbol: string; decimals: number }>
  /** The quoted deposit fee in display units of the manifest token (e.g. "0.5"). */
  depositFee(): Promise<string>
  /** The current local deposit records (feed). */
  records(): SIPADepositRecord[]
  subscribe(listener: (records: SIPADepositRecord[]) => void): () => void
  /** The nonce for this wallet's next self-resolution on `day`; see `nextSelfSipaNonce`. */
  nextSelfNonce(wallet: ObsidionWallet, day: number): Promise<number>
  /**
   * A fresh deposit address for a pot, with the escrow as the L2 recipient. The pot's stealth key
   * derives from the link's escrow secret, so every holder of the link derives the same addresses
   * and reads the same used slots off the escrow's `SIPA` events; the announcing member's own L1
   * account is the recovery account. Announced at once under this member's sponsorship; `published`
   * settles when the broadcast lands. Never pooled or cached: each request is a new slot.
   */
  potDepositAddress(
    wallet: ObsidionWallet,
    contractService: ContractService,
    pot: PotDepositTarget,
    opts?: { onStage?: (stage: DepositStage) => void; operationId?: string },
  ): Promise<{ address: Address; published: Promise<void> }>
  /**
   * Publish a SIPA the caller already self-resolved (intra-rollup migrate). Same ClaimFPC-sponsored
   * broadcast as Receive; re-derives from `(day, nonce)` and refuses if the address moved.
   * `operationId` tags its proving events with the caller's operation.
   */
  broadcastResolvedSipa(
    wallet: ObsidionWallet,
    contractService: ContractService,
    sipa: SelfResolvedSipa,
    operationId?: string,
  ): Promise<void>
  /** Txs from `fromBlock` on that broadcast one of `user`'s deposit addresses. */
  broadcastTxHashes(
    wallet: ObsidionWallet,
    user: AztecAddress,
    fromBlock: number,
  ): Promise<Set<string>>
}

let singleton: RealSipaDepositGateway | undefined

/**
 * The process-wide gateway: one instance so discovery, the PXE contract
 * registrations and the token metadata are resolved once per session. Creation
 * kicks the store's hydration so `records()` serves the last-known state
 * (subscribers get the post-load list-changed emit) instead of waiting for a
 * sync pass.
 */
export function getSipaDepositGateway(): SipaDepositGateway {
  if (!singleton) {
    singleton = new RealSipaDepositGateway()
    void singleton.hydrate()
  }
  return singleton
}

class RealSipaDepositGateway implements SipaDepositGateway {
  private readonly config = getConfig()
  private readonly store = SIPADepositStore.get(webStorage)
  private readonly publicClient = l1PublicClient(this.config)

  // Caches bound to the wallet instance — a re-booted PXE gets fresh ones.
  private wallet?: ObsidionWallet
  private discoveryDone = false
  private account?: ObsidionAccount
  private broadcasters = new Map<string, BroadcasterContract>()
  private readonly potSaltIndexes = new Map<string, PotSaltIndex>()
  // Wallet-independent caches (pure L1 reads).
  private meta?: { address: Address; symbol: string; decimals: number }
  private resolverRecord?: SipaResolverOperatorRecord
  private readonly publishing = new Map<string, Promise<void>>()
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
   * while locked. The account is cached — `createObsidionAccount` re-registers
   * it in the PXE each call, so the 12s sync loop would otherwise spam
   * `registerUserAccount`.
   */
  private async unlockedKeys(
    wallet: ObsidionWallet,
  ): Promise<{ account: ObsidionAccount; msk: Fr } | null> {
    const auth = getAuthService()
    const msk = await auth.getSecretKey()
    const authProvider = await auth.getAuthProvider()
    if (!msk || !authProvider) return null
    this.account ??= await wallet.createObsidionAccount(msk, authProvider)
    return { account: this.account, msk }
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

  /** This portal's deposit implementation — the one every address this gateway hands out clones,
   *  and whose `depositFee()` their sweep pays. */
  private async depositImplementation(tuple: OxideEnvTuple): Promise<Address> {
    return depositSipaImplementation(
      this.publicClient,
      requireTupleField(tuple, "sipaFactory") as Address,
      requireTupleField(tuple, "portal") as Address,
    )
  }

  async depositFee(): Promise<string> {
    const [meta, tuple] = await Promise.all([this.tokenMeta(), getOxideTuple(this.config)])
    return formatUnits(await this.quotedFee(tuple), meta.decimals)
  }

  /** Both halves of what a deposit costs: the sweep fee and the portal's cut. */
  private async quotedFee(tuple: OxideEnvTuple): Promise<bigint> {
    const [fee, cut] = await Promise.all([
      this.depositImplementation(tuple).then((implementation) =>
        readDepositFee(this.publicClient, implementation),
      ),
      fpcFundingCut(this.publicClient, requireTupleField(tuple, "portal") as Address),
    ])
    return quotedDepositFee(fee, cut)
  }

  /**
   * The resolver record whose stealth key the ClaimFPC config pins. Selected with the shared
   * anti-squatter policy, so this agrees with the deploy — derive against a different resolver and
   * every proof fails the config check.
   */
  private async getResolverRecord(tuple: OxideEnvTuple): Promise<SipaResolverOperatorRecord> {
    if (this.resolverRecord) return this.resolverRecord
    const records = await fetchSipaResolverOperators(
      this.publicClient,
      requireTupleField(tuple, "accountMetadataRegistry") as Address,
      await deploymentScanRange(this.publicClient, tuple),
    )
    this.resolverRecord = selectManifestResolverOperator(records, {
      portal: requireTupleField(tuple, "portal"),
      resolverGatewayUrl: tuple.resolverGatewayUrl,
      ...resolverSelectionPolicy(this.config.network),
    })
    return this.resolverRecord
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
   * Scoped to the deployment AND the account: the portal rolls with every redeploy, and the same
   * @tag can be re-claimed by a different account. A hit from either would hand out an address this
   * wallet cannot sweep. Deliberately outside `WEB_STORAGE_PREFIX` — a published address cost a
   * proof and survives a front-core state reset, so `WebStorageAdapter.clear()` must not take it.
   */
  private addressCacheKey(tuple: OxideEnvTuple, tag: string): string {
    return `${this.addressCachePrefix(tuple)}${tag}`
  }

  /** What every tag's slot for this account on this deployment starts with. */
  private addressCachePrefix(tuple: OxideEnvTuple): string {
    const account = loadWalletIdentity()?.address ?? "unknown"
    const portal = requireTupleField(tuple, "portal")
    return `webwallet.sipa.address.${this.config.network}.${portal}.${account}.`
  }

  async nextSelfNonce(wallet: ObsidionWallet, day: number): Promise<number> {
    const keys = await this.unlockedKeys(wallet)
    if (!keys) throw new Error("no account for this session — enter with your passkey first")
    return this.nextNonce(wallet, await getOxideTuple(this.config), keys, day)
  }

  /**
   * The local counter alone would let a fresh device re-derive a slot another device already
   * broadcast today, so the floor is read off the chain: this wallet's own `SIPA` events carry the
   * shared secret, and slot k is used when its secret is among them. Pure derivation per slot,
   * no L1 read. A broadcast still in flight elsewhere is invisible here — a duplicate broadcast of
   * the same address, never lost funds.
   */
  private async nextNonce(
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    keys: { account: ObsidionAccount; msk: Fr },
    day: number,
  ): Promise<number> {
    return this.nextNonceFor(wallet, tuple, await this.accountTarget(tuple, keys), day)
  }

  private async nextNonceFor(
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    target: SipaTarget,
    day: number,
  ): Promise<number> {
    await this.ensureDiscovery(wallet, tuple)
    const user = target.recipient
    const events = await fetchSipaEvents(
      wallet,
      AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2Token")),
      user,
    )
    const salts = new Set(events.map((event) => event.sharedSecretSalt.toString()))
    const resolver = await this.getResolverRecord(tuple)
    let used = 0
    while (
      salts.has(
        deriveSharedSecret(
          resolver.resolverPublicKey,
          target.stealthScalar,
          day,
          selfSipaNonce(used),
        ).toString(),
      )
    ) {
      used++
    }
    console.debug(`[sipaGateway] slot floor ${used} from ${events.length} events`)
    return nextSelfSipaNonce(selfSipaScope(this.config.network, user.toString()), day, used)
  }

  async potDepositAddress(
    wallet: ObsidionWallet,
    contractService: ContractService,
    pot: PotDepositTarget,
    opts: { onStage?: (stage: DepositStage) => void; operationId?: string } = {},
  ): Promise<{ address: Address; published: Promise<void> }> {
    this.bind(wallet)
    const keys = await this.unlockedKeys(wallet)
    if (!keys) throw new Error("no account for this session — enter with your passkey first")
    const tuple = await getOxideTuple(this.config)
    const target = await this.potTarget(tuple, keys, pot)
    const day = await chainEpochDay(wallet)
    const nonce = await this.nextNonceFor(wallet, tuple, target, day)
    const { address } = await this.deriveSipaFor(wallet, tuple, target, day, nonce)
    const entry: CachedSipa = { address, day, nonce, published: false }
    // A background proof like every other broadcast: a user flow starting meanwhile waits it out.
    const published = trackBackgroundProve(() =>
      this.broadcastFor(wallet, contractService, tuple, keys, target, entry, opts),
    )
    return { address, published }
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
    contractService: ContractService,
    tag: string,
    opts?: { fresh?: boolean; onStage?: (stage: DepositStage) => void },
  ): Promise<DepositAddress> {
    this.bind(wallet)
    const tuple = await getOxideTuple(this.config)
    const name = tuple.ensDomain ? `${tag}.${tuple.ensDomain}` : tag

    // A view gets its own address, so senders paying this wallet cannot be linked to each other by
    // a shared deposit address. The cache exists only to finish an unpublished derivation, never to
    // hand the same address out twice.
    const cacheKey = this.addressCacheKey(tuple, tag)
    const cached = readCachedSipa(cacheKey)

    // The sync loop tops the pool up; a refill started here would only meet the caller's gate.
    const publisher = (entry: CachedSipa, pendingHash?: string) =>
      makePublish({
        published: () => isPublished(cacheKey, entry),
        send: (publishOpts) =>
          this.publish(wallet, contractService, tuple, entry, cacheKey, {
            ...publishOpts,
            onStage: opts?.onStage,
          }),
        pending: pendingHash
          ? {
              state: () => broadcastState(wallet, pendingHash),
              markPublished: () => markPublished(cacheKey, entry),
            }
          : undefined,
      })

    const result = await (async (): Promise<DepositAddress> => {
      if (cached && decideSipaCache(cached, opts?.fresh ?? false) === "republish") {
        // A broadcast an earlier page sent needs no second one unless the chain turned it down.
        // Included, it is published; still pending, `publish` waits for the chain to decide.
        const sent = cached.broadcastTxHash
        const state = sent ? await broadcastState(wallet, sent) : "dropped"
        if (state === "included") {
          await markPublished(cacheKey, cached)
          return { address: cached.address, name }
        }
        return {
          address: cached.address,
          name,
          publish: publisher(cached, state === "pending" ? sent : undefined),
        }
      }

      // Pool entries were broadcast in the background and never shown to anyone, so popping one is
      // as unlinkable as a fresh derivation and instantly sweepable — no proof. It becomes the
      // slot entry so the handed-out-once bookkeeping is shared with the derive path.
      const pooled = await takeFromSipaPool(cacheKey)
      if (pooled) {
        await this.rearmDepositRecord(pooled.address)
        return { address: pooled.address, name }
      }

      const keys = await this.unlockedKeys(wallet)
      if (!keys) throw new Error("no account for this session — enter with your passkey first")

      opts?.onStage?.("resolving")
      const day = await chainEpochDay(wallet)
      const { address, nonce } = await this.deriveSipa(
        wallet,
        tuple,
        keys,
        day,
        await this.nextNonce(wallet, tuple, keys, day),
      )
      const entry: CachedSipa = { address, day, nonce, published: false }
      await saveCachedSipa(cacheKey, entry)
      // The address is fully determined by the derivation — the proof and broadcast only tell the
      // relayer it exists — so hand it back now and publish behind it. Funds sent before that
      // lands sit at the counterfactual address (not lost) but are not swept until the relayer is
      // told. Callers that show or fund the address publish it first.
      return { address, name, publish: publisher(entry) }
    })()

    return result
  }

  async pooledDepositAddress(
    wallet: ObsidionWallet,
    contractService: ContractService,
    tag: string,
  ): Promise<DepositAddress | null> {
    this.bind(wallet)
    const tuple = await getOxideTuple(this.config)
    const cacheKey = this.addressCacheKey(tuple, tag)
    const entry = await takeFromSipaPool(cacheKey)
    if (!entry) return null
    await this.rearmDepositRecord(entry.address)
    void this.refillPool(wallet, contractService, tuple, cacheKey)
    return { address: entry.address, name: tuple.ensDomain ? `${tag}.${tuple.ensDomain}` : tag }
  }

  async addressPublished(tag: string, address: Address): Promise<boolean> {
    const cached = readCachedSipa(this.addressCacheKey(await getOxideTuple(this.config), tag))
    return !!cached?.published && cached.address.toLowerCase() === address.toLowerCase()
  }

  /**
   * Put a just-handed-out address back on the deposit scanner's per-tick lane and stamp the feed
   * time as hand-out. The record was created when the background broadcast was discovered, so
   * `startTime` is the fill moment (the activity row would sort as if it were old) and, if it sat
   * in the pool past the 10-minute fresh window, it has already dropped onto the 5-minute slow
   * lane. Only the hidden unfunded shape is touched — a record with any evidence of funds is the
   * scanner's.
   */
  private async rearmDepositRecord(address: Address): Promise<void> {
    try {
      await this.store.load()
      const record = this.store.get(address)
      if (!record || record.phase !== "broadcast" || Number(record.amount) !== 0) return
      await this.store.upsert(record.sipaAddress, {
        phase: record.phase,
        reorgEpoch: record.reorgEpoch,
        startTime: Date.now(),
        lastScanAt: 0,
      })
    } catch (err) {
      console.warn("[sipaGateway] could not rearm the deposit record", err)
    }
  }

  /**
   * Ask the chain about every slot whose broadcast an earlier page sent (the hash is stamped at
   * submit): included, the slot is marked. Resolves true while any is still pending.
   */
  private async settleSentSlots(
    wallet: ObsidionWallet,
    slots: Array<{ key: string; entry: CachedSipa }>,
  ): Promise<boolean> {
    let pending = false
    for (const { key, entry } of slots) {
      if (!entry.broadcastTxHash) continue
      const state = await broadcastState(wallet, entry.broadcastTxHash)
      if (state === "included") markPublished(key, entry)
      if (state === "pending") pending = true
    }
    return pending
  }

  /**
   * Broadcast a slot the screen handed out before the sponsored rail admitted the account, or one
   * whose earlier broadcast the chain dropped.
   */
  private async finishSlot(
    wallet: ObsidionWallet,
    contractService: ContractService,
    tuple: OxideEnvTuple,
    slot: { key: string; entry: CachedSipa },
    sponsorFor: () => Promise<ClaimSponsorContext>,
  ): Promise<void> {
    const { key, entry } = slot
    // Resolve the sponsor first — awaiting it yields, and a user send/withdraw that grabbed the
    // single-flight prover meanwhile makes this publish THROW, not wait. Recheck here, atomic with
    // the publish below, and leave the slot for a later tick when busy.
    const sponsor = await sponsorFor()
    if (this.publishing.size > 0 || userFlowActive()) return
    await this.publish(wallet, contractService, tuple, entry, key, {
      sponsor,
      operationId: `deposit_slot_${crypto.randomUUID()}`,
      saveHash: true,
    })
  }

  private refilling = false
  private refillBlockedUntil = 0

  /**
   * Keep SIPA_POOL_TARGET broadcast addresses ready so a Receive or paylink hands one out without
   * proving. An entry is appended only AFTER its broadcast tx mined (the sponsored send resolves
   * on the L2 receipt) — pool membership means broadcast. A fill interrupted mid-proof loses at
   * most one never-shown derivation: nothing can strand, the worst case is an orphan broadcast the
   * relayer watches for an address nobody funds. Serial on purpose — one in-browser proof at a
   * time — and it yields to any user-initiated publish AND to user tx flows (`userFlowActive`):
   * local proving is single-flight, so a refill proof in the wrong place makes a user's
   * send/withdraw THROW, not just wait.
   */
  private async refillPool(
    wallet: ObsidionWallet,
    contractService: ContractService,
    tuple: OxideEnvTuple,
    cacheKey: string,
  ): Promise<void> {
    if (this.refilling || Date.now() < this.refillBlockedUntil) return
    this.refilling = true
    try {
      const keys = await this.unlockedKeys(wallet)
      if (!keys) return
      // The sponsor leg first: a registration the rollup has not imported yet throws here, before
      // a slot is taken for an address that could not be broadcast. Built per broadcast, since a
      // first subscribe consumes the gate witness it carries.
      const sponsorFor = () =>
        claimSponsorContext({ wallet, account: keys.account, contractService }, RAIL_REGISTERED)
      const prefix = this.addressCachePrefix(tuple)
      // Every sponsored tx spends the account's one SubscriptionNote, and the PXE cannot see a
      // pending spend: any broadcast sent while one is pending is a nullifier conflict.
      if (await this.settleSentSlots(wallet, readUnpublishedSlots(prefix))) return
      // An address shown while the registration was still landing went out unbroadcast; the
      // relayer learns of it here, ahead of any pool fill.
      for (const slot of readUnpublishedSlots(prefix)) {
        if (this.publishing.size > 0 || userFlowActive()) return
        try {
          await this.finishSlot(wallet, contractService, tuple, slot, sponsorFor)
        } catch (err) {
          if (err instanceof RegistrationPendingError) return
          // One slot that cannot be broadcast must not hold the others, or the pool, behind it.
          console.warn("[sipaGateway] could not finish the slot", slot.key, err)
        }
      }
      while (this.publishing.size === 0 && !userFlowActive()) {
        if (readSipaPool(cacheKey).length >= SIPA_POOL_TARGET) return
        const sponsor = await sponsorFor()
        const day = await chainEpochDay(wallet)
        const { address, nonce } = await this.deriveSipa(
          wallet,
          tuple,
          keys,
          day,
          await this.nextNonce(wallet, tuple, keys, day),
        )
        const entry: CachedSipa = { address, day, nonce, published: false }
        // Same synchronous block as the publish below — a user flow starting during the derive
        // above bails here, before a proof is committed to.
        if (userFlowActive()) return
        await this.publish(wallet, contractService, tuple, entry, cacheKey, { sponsor })
        appendToSipaPool(cacheKey, { ...entry, published: true })
      }
    } catch (err) {
      // A registration message the rollup has not imported yet is the one error that resolves on
      // its own. Cooling down would make a freshly registered wallet sit out the whole window
      // before its first broadcast, so the next sync tick retries instead.
      if (err instanceof RegistrationPendingError) return
      // ponytail: flat 5-min cooldown; the sync loop retries after it. No backoff ladder.
      console.warn("[sipaGateway] SIPA pool refill failed", err)
      this.refillBlockedUntil = Date.now() + 5 * 60_000
    } finally {
      this.refilling = false
    }
  }

  /**
   * Everything the address depends on: the stealth ECDH against the resolver's registry key, and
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
    return this.deriveSipaFor(wallet, tuple, await this.accountTarget(tuple, keys), day, nonce)
  }

  /** This wallet's own account as a deposit target: its stealth key and its L1 account for recovery. */
  private async accountTarget(
    tuple: OxideEnvTuple,
    keys: { account: ObsidionAccount; msk: Fr },
  ): Promise<SipaTarget> {
    return {
      recipient: keys.account.getAddress(),
      stealthScalar: deriveStealthKey(keys.msk).scalar,
      recoveryAccount: await predictAccountAddress(
        this.publicClient,
        requireTupleField(tuple, "accountFactory") as Address,
        deriveBootstrapKey(keys.msk).address,
      ),
    }
  }

  /** A pot escrow as a deposit target; recovery stays with the announcing member. */
  private async potTarget(
    tuple: OxideEnvTuple,
    keys: { account: ObsidionAccount; msk: Fr },
    pot: PotDepositTarget,
  ): Promise<SipaTarget> {
    const { recoveryAccount } = await this.accountTarget(tuple, keys)
    return {
      recipient: pot.escrow,
      stealthScalar: deriveStealthKey(pot.stealthSecret).scalar,
      recoveryAccount,
      record: { intent: "pot", potFragment: pot.fragment, potMember: pot.memberIndex },
    }
  }

  private async deriveSipaFor(
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    target: SipaTarget,
    day: number,
    nonce: number,
  ) {
    await this.ensureDiscovery(wallet, tuple)
    const resolver = await this.getResolverRecord(tuple)
    const selfResolver = new SipaSelfResolver(target.stealthScalar, resolver.resolverPublicKey)
    const user = target.recipient
    const {
      sipaAddress: address,
      sipaArgs,
      intent,
      resolution,
    } = await selfResolver.resolveAddress({
      protocol: tuple.sipaRecoveryProtocol ?? "legacy-eoa",
      user,
      recoveryAccount: target.recoveryAccount,
      day,
      nonce,
      publicClient: this.publicClient,
      sipaFactory: requireTupleField(tuple, "sipaFactory") as Address,
      portal: requireTupleField(tuple, "portal") as Address,
      rollupVersion: BigInt(requireTupleField(tuple, "rollupVersion")),
    })
    await this.store.load()
    const existing = this.store.get(address)
    const meta = await this.tokenMeta()
    await this.store.upsert(
      address,
      {
        phase: existing?.phase ?? "resolved",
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
      },
      {
        recipientL2Address: user.toString(),
        messageSecret: resolution.messageSecret.toString(),
        recipientHash: resolution.recipientHash.toString(),
        recoveryAddress: "",
        l1ChainId: this.config.l1ChainId,
        tokenAddress: meta.address,
        amount: "0",
        tokenSymbol: meta.symbol,
        startTime: Date.now(),
        ...target.record,
      },
    )
    return {
      address,
      nonce: resolution.nonce,
      resolution,
      resolver,
      selfResolver,
      user,
      intent,
      implementation: sipaArgs.implementation,
      sipaArgs,
    }
  }

  /**
   * Sponsor the L2 broadcast that makes the address sweepable. Runs
   * behind the returned address; in-flight publishes are deduplicated so the screen remounting
   * mid-proof doesn't start a second one (and burn a second daily slot).
   *
   * Keyed by the ENTRY rather than the cache key: a `fresh` derivation must never adopt the publish
   * of the address it replaced, or the screen hands out one address while another is broadcast.
   */
  private publish(
    wallet: ObsidionWallet,
    contractService: ContractService,
    tuple: OxideEnvTuple,
    entry: CachedSipa,
    cacheKey: string,
    opts: PublishRun = {},
  ): Promise<void> {
    const key = publishKey(cacheKey, entry)
    const inflight = this.publishing.get(key)
    if (inflight) return inflight
    // Every publish — user-facing or refill — registers as a background proof so a send/withdraw
    // starting mid-broadcast waits it out instead of dying on the proving single-flight. So it must
    // never enter `runOperation` itself: that gate would wait on this very proof.
    const run = trackBackgroundProve(() =>
      this.runPublish(wallet, contractService, tuple, entry, cacheKey, opts).finally(() =>
        this.publishing.delete(key),
      ),
    )
    this.publishing.set(key, run)
    return run
  }

  private async runPublish(
    wallet: ObsidionWallet,
    contractService: ContractService,
    tuple: OxideEnvTuple,
    entry: CachedSipa,
    cacheKey: string,
    opts: PublishRun,
  ): Promise<void> {
    const keys = await this.unlockedKeys(wallet)
    if (!keys) throw new Error("no account for this session — enter with your passkey first")
    const { operationId } = opts
    const submission =
      operationId && opts.saveHash
        ? trackSubmission(operationId, (txHash) =>
            writeCachedSipa(cacheKey, { ...entry, broadcastTxHash: txHash }),
          )
        : undefined
    try {
      await this.broadcastSipa(wallet, contractService, tuple, keys, entry, {
        onStage: opts.onStage,
        sponsor: opts.sponsor,
        operationId,
      })
    } finally {
      await submission?.stop()
    }
    await markPublished(cacheKey, entry)
  }

  /**
   * Sponsor the L2 broadcast that tells the relayer the address exists, folding the deferred
   * first-tx subscription in when one is pending. Re-derives from the cached `(day, nonce)` rather
   * than being handed the first derivation's result: the second derivation is INDEPENDENT, which
   * is what makes the equality check below a real check rather than a tautology.
   */
  private async broadcastSipa(
    wallet: ObsidionWallet,
    contractService: ContractService,
    tuple: OxideEnvTuple,
    keys: { account: ObsidionAccount; msk: Fr },
    entry: CachedSipa,
    opts: {
      onStage?: (stage: DepositStage) => void
      sponsor?: ClaimSponsorContext
      operationId?: string
    } = {},
  ): Promise<void> {
    const target = await this.accountTarget(tuple, keys)
    await this.broadcastFor(wallet, contractService, tuple, keys, target, entry, opts)
  }

  /**
   * Re-derive `entry` for `target` and announce it. The second derivation is INDEPENDENT of the one
   * that handed the address out, which is what makes the equality check a real check.
   */
  private async broadcastFor(
    wallet: ObsidionWallet,
    contractService: ContractService,
    tuple: OxideEnvTuple,
    keys: { account: ObsidionAccount; msk: Fr },
    target: SipaTarget,
    entry: CachedSipa,
    opts: {
      onStage?: (stage: DepositStage) => void
      sponsor?: ClaimSponsorContext
      operationId?: string
    } = {},
  ): Promise<void> {
    const { onStage, sponsor: prebuiltSponsor, operationId } = opts
    const { day } = entry
    const { address, resolution, user, intent, sipaArgs } = await this.deriveSipaFor(
      wallet,
      tuple,
      target,
      day,
      entry.nonce,
    )
    // The user already holds `entry.address` and may have shared it. Broadcasting anything else
    // strands whatever they were sent, so refuse rather than publish the wrong one.
    if (address.toLowerCase() !== entry.address.toLowerCase()) {
      throw new Error("derived deposit address changed — refusing to broadcast a different one")
    }
    // The sponsorship is this member's whatever the recipient is.
    const member = keys.account.getAddress()

    // The sponsor leg first: a registration the rollup has not imported yet throws here, before
    // anything slow.
    const sponsor =
      prebuiltSponsor ??
      (await claimSponsorContext(
        { wallet, account: keys.account, contractService },
        RAIL_REGISTERED,
      ))
    const { fpcAddress, fpcArtifact, railId, policy, subscribe } = sponsor

    onStage?.("broadcasting")
    const token = await getWebOxideToken(
      wallet,
      contractService,
      requireTupleField(tuple, "l2Token"),
    )
    const broadcaster = await this.broadcasterFor(wallet, tuple)
    const interactions = buildSipaSweepBroadcasts(token, broadcaster, {
      recipient: user,
      sharedSecretSalt: resolution.messageSecret,
      resweepable: sipaArgs.resweepable,
      intentHash: intent.intentHash,
      sipa: address,
      sipaFactory: requireTupleField(tuple, "sipaFactory") as Address,
      deployArgs: sipaArgs,
      intentData: intent.intentData,
      proofs: intent.proofs,
      operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
      depositSubsidy: requireTupleField(tuple, "depositSubsidy") as Address,
      chainId: BigInt(this.config.l1ChainId),
      tokens: sipaFundingTokens(
        this.config.network,
        requireTupleField(tuple, "token") as Address,
      ).map((token) => token.address),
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
      user: member,
      innerCalls: broadcastCalls,
      // The broadcast matches by address or the `ByAny` entry — no class witness.
      classWitnesses: [],
    }
    const payload = subscribe
      ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
      : await buildClaimSponsorPayload(common)

    // NO_FROM: the entrypoint's subscription is the eligibility — no user signature at all. The
    // `SIPA` event is sent to the recipient, whose keys this PXE holds, so it discovers what it
    // just broadcast.
    await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: member,
      additionalScopes: user.equals(member) ? [member] : [member, user],
      fee: claimFpcSponsoredFee(policy, common.innerCalls),
      operationId,
    })
    if (subscribe) noteSubscribed(keys.account, fpcAddress, railId)
    maybeRefuelFpc({ wallet, contractService, fpc: { address: fpcAddress, artifact: fpcArtifact } })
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

  async broadcastResolvedSipa(
    wallet: ObsidionWallet,
    contractService: ContractService,
    sipa: SelfResolvedSipa,
    operationId?: string,
  ): Promise<void> {
    this.bind(wallet)
    const tuple = await getOxideTuple(this.config)
    const keys = await this.unlockedKeys(wallet)
    if (!keys) throw new Error("no account for this session — enter with your passkey first")
    await this.broadcastSipa(
      wallet,
      contractService,
      tuple,
      keys,
      {
        address: sipa.sipaAddress,
        day: sipa.resolution.day,
        nonce: sipa.resolution.nonce,
        published: false,
      },
      { operationId },
    )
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

    const fee = await this.quotedFee(tuple)
    // Fee is quoted in the manifest token; every picker token is a dollar stable, so compare 1:1.
    const feeDisplay = formatUnits(fee, meta.decimals)
    const outside = depositWindowError(
      amount,
      parseUnits(feeDisplay, decimals),
      decimals,
      params.tokenSymbol ?? meta.symbol,
    )
    if (outside) throw new Error(outside)

    // Form gate should have stopped a known shortfall. Re-check before waiting on publish / mint so
    // an overspend never burns a long prove-and-broadcast wait then a reportable modal.
    if (params.from && !params.mint) {
      const balance = await readL1DepositTokenBalance(params.from, token)
      if (balance.raw < amount) throw new InsufficientL1BalanceError(balance)
    }

    // Unlike a displayed address — which is safe to hand out early, since an unswept SIPA just
    // waits — this path is about to MOVE money, so it funds only an address whose broadcast landed.
    if (publish) throw new Error("Publish this deposit address before funding it")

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
        abi: TEST_ERC20_MINT_ABI,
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

    const meta = await this.tokenMeta()
    const token = {
      address: requireTupleField(tuple, "token") as Address,
      symbol: meta.symbol,
      decimals: meta.decimals,
    }

    const result = await syncSipaDeposits({
      publicClient: this.publicClient,
      node: wallet.node as never,
      wallet,
      tokenService,
      refreshBalance: () => WalletSyncCoordinator.refreshBalance(),
      onProgress: opts.onProgress,
      store: this.store,
      tuple,
      recipient: keys.account.getAddress(),
      stealthPublicKey: deriveStealthKey(keys.msk).publicKey,
      recoveryAccount: await predictAccountAddress(
        this.publicClient,
        requireTupleField(tuple, "accountFactory") as Address,
        deriveBootstrapKey(keys.msk).address,
      ),
      token,
      fundingTokens: sipaFundingTokens(this.config.network, token),
      l1ChainId: this.config.l1ChainId,
      registrationScheduleFor: registrationScheduleForSipa,
      onFundingWalletDetected: upsertDepositL1WalletContact,
    })
    // This pass is what creates the records the funding hashes were waiting on.
    await drainFundingTxStash(this.store, this.pendingFundingTx)
    await this.syncPots(wallet, tokenService, tuple, keys, token)

    // The sync loop is the pool's heartbeat: fills it before the first Receive of a session and
    // retries failed fills. No-ops while full, locked, or pre-claim (no handle yet). A fill is a
    // proof, so it waits for the boot balance.
    const tag = loadWalletIdentity()?.handle
    if (tag) {
      void bootPriority
        .whenBalanceSettled()
        .then(() =>
          this.refillPool(
            wallet,
            ContractService.getInstance(),
            tuple,
            this.addressCacheKey(tuple, tag),
          ),
        )
    }
    return result
  }

  /**
   * The same claim pass for every pot this browser holds, with the escrow as recipient, once per
   * member whose addresses carry an announcement: a swept deposit to one of them is parked for the
   * escrow, and the record it leaves names the member. The modules that know pots import this
   * gateway, so they are loaded here on demand.
   */
  private async syncPots(
    wallet: ObsidionWallet,
    tokenService: TokenService,
    tuple: OxideEnvTuple,
    keys: { account: ObsidionAccount; msk: Fr },
    token: SipaFundingToken,
  ): Promise<void> {
    const [
      { knownPotContexts },
      { decodeSplitFragment },
      { accountLocalStorage },
      { PotSaltIndex, potMemberStealthSecret },
    ] = await Promise.all([
      import("../paylink/potRoster"),
      import("../paylink/splitLink"),
      import("../../platform/storage/accountLocalStorage"),
      import("../paylink/potDeposits"),
    ])
    const recoveryAccount = (await this.accountTarget(tuple, keys)).recoveryAccount
    const l2Token = AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2Token"))
    const resolver = await this.getResolverRecord(tuple)
    const today = await chainEpochDay(wallet)
    for (const pot of await knownPotContexts(accountLocalStorage)) {
      try {
        const { secret, members = [] } = decodeSplitFragment(pot.fragment)
        const escrow = AztecAddress.fromStringUnsafe(pot.potAddress)
        const salts = new Set(
          (await fetchSipaEvents(wallet, l2Token, escrow)).map((e) =>
            e.sharedSecretSalt.toString().toLowerCase(),
          ),
        )
        if (salts.size === 0) continue
        const keysByMember = members.map((m) => deriveStealthKey(potMemberStealthSecret(secret, m)))
        let index = this.potSaltIndexes.get(pot.potAddress)
        if (!index) {
          index = new PotSaltIndex(
            resolver.resolverPublicKey,
            keysByMember.map((k) => k.scalar),
          )
          this.potSaltIndexes.set(pot.potAddress, index)
        }
        const owners = index.index(salts, today)
        const active = new Set(owners.values())
        for (const member of active) {
          await syncSipaDeposits({
            publicClient: this.publicClient,
            node: wallet.node as never,
            wallet,
            tokenService,
            refreshBalance: () => WalletSyncCoordinator.refreshBalance(),
            store: this.store,
            tuple,
            recipient: escrow,
            stealthPublicKey: keysByMember[member]!.publicKey,
            recoveryAccount,
            eventFilter: (e) => owners.get(e.sharedSecretSalt.toString().toLowerCase()) === member,
            recordDefaults: { intent: "pot", potFragment: pot.fragment, potMember: member },
            token,
            fundingTokens: sipaFundingTokens(this.config.network, token),
            l1ChainId: this.config.l1ChainId,
            registrationScheduleFor: registrationScheduleForSipa,
          })
        }
      } catch (err) {
        console.warn(`[sipaGateway] pot deposit sync failed for ${pot.potAddress}`, err)
      }
    }
  }

  hydrate(): Promise<void> {
    return this.store.load()
  }

  records(): SIPADepositRecord[] {
    return this.store.list()
  }

  subscribe(listener: (records: SIPADepositRecord[]) => void): () => void {
    return this.store.onListChanged(listener)
  }
}

/** A mined-but-reverted transfer funded nothing; it must never be stamped as a deposit. */
async function confirmed(publicClient: PublicClient, hash: Hex): Promise<void> {
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  if (receipt.status !== "success") throw new Error(`Funding transfer ${hash} reverted`)
}

type FundingTxStore = Pick<SIPADepositStore, "load" | "get" | "upsert">

/** What the self-initiated funding path knows about the transfer it just made. */
export type FundingStamp = Pick<
  SIPADepositRecord,
  "fundingTxHash" | "walletName" | "walletAddress"
> &
  Partial<Pick<SIPADepositRecord, "tokenSymbol">> & {
    fundingTxHash: Hex
  }

/**
 * Stamp the transfer onto the deposit it funded, carrying the record's own phase and reorg epoch so
 * the patch neither moves the record nor is fenced as a stale forward write. Keyed off the record's
 * own address so its stored casing survives. False when event discovery has not created it yet.
 */
async function patchFundingTx(
  store: FundingTxStore,
  sipa: Address,
  stamp: FundingStamp,
): Promise<boolean> {
  await store.load()
  const record = store.get(sipa)
  if (!record) return false
  // Upsert spreads the patch over the record, so an undefined field here would blank a stored one.
  const defined = Object.fromEntries(Object.entries(stamp).filter(([, v]) => v !== undefined))
  await store.upsert(record.sipaAddress, {
    ...defined,
    phase: record.phase,
    reorgEpoch: record.reorgEpoch,
  })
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
