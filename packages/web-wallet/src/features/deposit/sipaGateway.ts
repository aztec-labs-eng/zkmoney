/**
 * The SIPA deposit rail for the browser — the realistic L1→L2 funding path
 * (oxide's Segregated Incoming Payment Addresses), composing the front-core
 * wiring (`setupSipaDiscovery` / `syncSipaDeposits`) and the sdk `TokenService`
 * over a browser PXE. It is the web counterpart of mobile's `useSIPADepositFlow`
 * — the orchestration lives in front-core; this file only supplies the browser
 * collaborators.
 *
 * Receiving: the recipient derives its own deposit address rather than asking the resolver for one.
 * ECDH is symmetric, so `SipaSelfResolver` reproduces exactly what the resolver would have derived
 * from the user's registry stealth key and the resolver's — no gateway, no CCIP read, no CORS. The
 * relayer still has to learn the address exists, which is what the sponsored
 * `broadcast_sipa_with_proof` does: an in-browser proof of the derivation buys a SIPANote on L2
 * with no user signature and no fee. From there the rail is unchanged — a sender does a plain
 * ERC-20 transfer, the relayer sweeps into the portal, this wallet discovers the note, reads the L1
 * `Sweep` for the claim inputs, and lazy-claims via `TokenService.claimSweptDeposit` (the free
 * `store_unclaimed_deposit` utility sim) — after which `TokenService.getBalance` reflects it.
 */
import { NO_FROM } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import {
  createPublicClient,
  erc20Abi,
  formatUnits,
  http,
  parseAbi,
  parseUnits,
  type Address,
  type Hex,
} from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  buildSipaBroadcastPayload,
  epochDay,
  fetchSipaResolverRecords,
  getSipaBroadcasterArtifact,
  predictSIPA,
  readDepositFee,
  resolverSelectionPolicy,
  selectManifestSipaResolver,
  SipaSelfResolver,
  SIPABroadcasterContract,
  TokenService,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type SipaResolverRecord,
} from "@obsidion/sdk"
import {
  deriveStealthKey,
  loadOxideManifestTuple,
  setupSipaDiscovery,
  syncSipaDeposits,
  SIPADepositStore,
  type SIPADepositRecord,
  type SipaDepositSyncResult,
} from "@obsidion/front-core"
import claimFpcJson from "../../../../contracts/src/artifacts/target/claim_fpc/claim_fpc-ClaimFPC.json"
import { loadConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { resolveClaimFpcAddress } from "../../platform/contracts/claimFpc"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import { getL1Clients } from "./l1Wallet"
import { generateSipaResolutionProof } from "./sipaResolutionProver"

/** TestERC20 mint is minter-gated (sandbox faucet convenience; a real sender already holds funds). */
const TEST_ERC20_MINT_ABI = parseAbi(["function mint(address to, uint256 amount)"])

/** Progress stages for a wallet-driven deposit. */
export type DepositStage =
  | "resolving"
  | "proving"
  | "broadcasting"
  | "connecting"
  | "minting"
  | "sending"
  | "confirming"
  | "done"

export interface DepositAddress {
  /** The L1 SIPA address a sender funds. */
  address: Address
  /** The wallet's name, e.g. "alice.sandbox.oxide" — display only; nothing derives from it. */
  name: string
  /**
   * Settles when the L2 broadcast that makes this address sweepable has landed. Absent once the
   * address is known published. Funds sent before it settles are not lost — they sit at the
   * counterfactual address until the relayer is told about it — but they are not swept either.
   */
  published?: Promise<void>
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
}

function readCachedSipa(key: string): CachedSipa | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as CachedSipa
    return typeof parsed?.address === "string" && Number.isInteger(parsed.day) ? parsed : null
  } catch {
    return null
  }
}

function writeCachedSipa(key: string, entry: CachedSipa): void {
  localStorage.setItem(key, JSON.stringify(entry))
}

export interface SipaDepositGateway {
  /**
   * THIS wallet's deposit address, self-derived and broadcast on L2 so the relayer will sweep it.
   * Needs an unlocked session (the derivation uses the stealth key) and costs a proof, so the
   * result is cached; `fresh` mints a new one at the price of another proof.
   */
  depositAddress(
    tag: string,
    opts?: { fresh?: boolean; onStage?: (stage: DepositStage) => void },
  ): Promise<DepositAddress>
  /**
   * Full self-initiated deposit: derive + broadcast a SIPA address, then transfer
   * `amountDisplay` of the token to it from the connected L1 wallet (optionally
   * minting first on the sandbox faucet token). The deposit lands in the L2
   * balance automatically via the sync loop.
   */
  deposit(params: {
    tag: string
    amountDisplay: string
    mint?: boolean
    onStage?: (stage: DepositStage) => void
  }): Promise<{ txHash: Hex; address: Address; name: string }>
  /** Run discovery (once) + a claim sync pass. Returns null while locked. */
  sync(): Promise<SipaDepositSyncResult | null>
  /** Spendable balance (private notes + claimed-but-unspent deposits), raw units. */
  balance(): Promise<bigint>
  /** Token display metadata (read once off L1). */
  tokenMeta(): Promise<{ symbol: string; decimals: number }>
  /** The current local deposit records (feed). */
  records(): SIPADepositRecord[]
  subscribe(listener: (records: SIPADepositRecord[]) => void): () => void
}

export function createSipaDepositGateway(
  getWalletNow: () => ObsidionWallet | undefined,
  getContractServiceNow: () => ContractService | undefined,
): SipaDepositGateway {
  return new RealSipaDepositGateway(getWalletNow, getContractServiceNow)
}

class RealSipaDepositGateway implements SipaDepositGateway {
  private readonly config = loadConfig()
  private readonly store = SIPADepositStore.get(new WebStorageAdapter())
  private readonly publicClient = createPublicClient({ transport: http(this.config.l1RpcUrl) })
  private discoveryDone = false
  private tokenService?: TokenService
  private meta?: { symbol: string; decimals: number }
  private account?: ObsidionAccount
  private broadcaster?: SIPABroadcasterContract
  private resolverRecord?: SipaResolverRecord
  private readonly publishing = new Map<string, Promise<void>>()

  constructor(
    private readonly getWalletNow: () => ObsidionWallet | undefined,
    private readonly getContractServiceNow: () => ContractService | undefined,
  ) {}

  private async getWallet(timeoutMs = 60_000): Promise<ObsidionWallet> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const wallet = this.getWalletNow()
      if (wallet) return wallet
      await new Promise((r) => setTimeout(r, 500))
    }
    throw new Error("PXE did not become ready in time")
  }

  private oxideTuple(): Promise<OxideEnvTuple> {
    return loadOxideManifestTuple({ ...this.config.oxideProfile, network: this.config.network })
  }

  /**
   * The unlocked account (re-derived from the session keys), or null when
   * locked. Cached — `createObsidionAccount` re-registers the account in the
   * PXE each call, so the 12s sync/balance loop would otherwise spam
   * `registerUserAccount`.
   */
  private async activeAccount(wallet: ObsidionWallet): Promise<ObsidionAccount | null> {
    if (this.account) return this.account
    const auth = getAuthService()
    const msk = await auth.getSecretKey()
    const authProvider = await auth.getAuthProvider()
    if (!msk || !authProvider) return null
    this.account = await wallet.createObsidionAccount(msk, authProvider)
    return this.account
  }

  /**
   * The sdk `TokenService` bound to the oxide L2 token (== the assertedToken):
   * `create` registers the contract in this PXE, and it owns the claim
   * (`claimSweptDeposit`) and balance (`getBalance`) calls — the same service
   * mobile injects via `useAssetContext`.
   */
  private async getTokenService(
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    account: ObsidionAccount,
  ): Promise<TokenService> {
    if (this.tokenService) return this.tokenService
    if (!tuple.l2Token) throw new Error("oxide manifest lacks l2Token")
    this.tokenService = await TokenService.create(
      wallet,
      account,
      AztecAddress.fromStringUnsafe(tuple.l2Token),
    )
    return this.tokenService
  }

  async tokenMeta(): Promise<{ symbol: string; decimals: number }> {
    if (this.meta) return this.meta
    const tuple = await this.oxideTuple()
    const token = tuple.token as Address
    const [decimals, symbol] = await Promise.all([
      this.publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
      this.publicClient.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
    ])
    this.meta = { symbol, decimals }
    return this.meta
  }

  /**
   * The resolver record whose stealth key the ClaimFPC config pins. Selected with the shared
   * anti-squatter policy, so this agrees with the deploy — derive against a different resolver and
   * every proof fails the config check.
   */
  private async getResolverRecord(tuple: OxideEnvTuple): Promise<SipaResolverRecord> {
    if (this.resolverRecord) return this.resolverRecord
    if (!tuple.registry || !tuple.pool || !tuple.depositFeeStore) {
      throw new Error("oxide manifest lacks registry / pool / depositFeeStore — cannot self-resolve")
    }
    const records = await fetchSipaResolverRecords(
      this.publicClient as never,
      tuple.registry as Address,
    )
    this.resolverRecord = selectManifestSipaResolver(records, {
      pool: tuple.pool,
      depositFeeStore: tuple.depositFeeStore,
      resolverGatewayUrl: tuple.resolverGatewayUrl,
      ...resolverSelectionPolicy(this.config.network),
    })
    return this.resolverRecord
  }

  /**
   * Register the broadcaster contract + resolver sender in this PXE. Required before BROADCASTING,
   * not just before syncing: the tagging pass needs the address preimages to derive tags, and
   * without them the note this wallet just minted for itself is one it cannot discover
   * ("Skipping sender-derived tag retrieval … unknown address preimage").
   */
  private async ensureDiscovery(wallet: ObsidionWallet, tuple: OxideEnvTuple): Promise<void> {
    if (this.discoveryDone) return
    await setupSipaDiscovery({
      pxe: wallet.pxe as never,
      node: wallet.node as never,
      publicClient: this.publicClient as never,
      tuple,
      network: this.config.network,
    })
    this.discoveryDone = true
  }

  /** The L2 anchor day the FPC checks freshness against — chain time, never the browser clock. */
  private async chainEpochDay(wallet: ObsidionWallet): Promise<number> {
    const block = await wallet.node.getBlock("latest" as never)
    if (!block) throw new Error("no L2 block — is the node running?")
    return epochDay(block.header.globalVariables.timestamp)
  }

  async depositAddress(
    tag: string,
    opts?: { fresh?: boolean; onStage?: (stage: DepositStage) => void },
  ): Promise<DepositAddress> {
    const tuple = await this.oxideTuple()
    const name = tuple.ensDomain ? `${tag}.${tuple.ensDomain}` : tag

    // Keyed by tag, not by account address: the tag is readable while the session is locked, so a
    // revisit after a page load serves the cached address without a passkey prompt. Cached rather
    // than re-derived per view because the address stays fundable forever once broadcast and a
    // fresh one costs another proof — the tradeoff is linkage, every sender paying this wallet
    // hits the same address until `fresh` is asked for.
    const cacheKey = `webwallet.sipa.address.${tag}`
    const cached = readCachedSipa(cacheKey)
    // A published address needs nothing further — return it without touching the wallet, so a
    // revisit after a page load costs no passkey prompt.
    if (!opts?.fresh && cached?.published) return { address: cached.address, name }

    const wallet = await this.getWallet()
    const day = await this.chainEpochDay(wallet)

    // An unpublished address can be published later, but ONLY on the day it was derived: the
    // message secret is a function of (day, nonce) and the FPC rejects a proof whose day isn't the
    // anchor day. A leftover from an earlier day can therefore never become sweepable, so it must
    // not be handed out again — derive a new one instead.
    if (!opts?.fresh && cached && cached.day === day) {
      return { address: cached.address, name, published: this.publish(wallet, tuple, cached, cacheKey, opts?.onStage) }
    }

    // The MSK lives in memory only, so any page load leaves the session locked and the stealth
    // derivation below has nothing to work from. Deriving an address is user-initiated, so paying
    // one passkey assertion here is fine — the 12s sync loop must never do this, which is why it
    // still no-ops on a locked session instead.
    await getAuthService().unlock()
    const account = await this.activeAccount(wallet)
    if (!account) throw new Error("no account for this session — enter with your passkey first")

    opts?.onStage?.("resolving")
    const { address, nonce } = await this.deriveSipa(wallet, tuple, account, day)
    const entry: CachedSipa = { address, day, nonce, published: false }
    writeCachedSipa(cacheKey, entry)
    // The address is fully determined by the derivation — the proof and broadcast only tell the
    // relayer it exists — so hand it back now and publish behind it. Funding an unpublished SIPA
    // is safe: it sits at the counterfactual address until the broadcast lands and the sweep runs.
    return { address, name, published: this.publish(wallet, tuple, entry, cacheKey, opts?.onStage) }
  }

  /**
   * Everything the address depends on: the stealth ECDH against the resolver's registry key, and
   * the Registry's CREATE2 prediction over the resulting recipient hash. Deterministic in
   * `(day, nonce)`, so the publish step re-derives rather than threading state through.
   */
  private async deriveSipa(
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    account: ObsidionAccount,
    day: number,
    nonce?: number,
  ) {
    await this.ensureDiscovery(wallet, tuple)
    const resolver = await this.getResolverRecord(tuple)
    const msk = (await getAuthService().getSecretKey())!
    const stealth = deriveStealthKey(msk)
    const selfResolver = new SipaSelfResolver(stealth.scalar, resolver.stealthPublicKey)
    const user = account.getAddress()
    const resolution = selfResolver.resolve(user, day, nonce)
    const address = await predictSIPA(
      this.publicClient as never,
      tuple.registry as Address,
      resolution.recipientHash.toString() as Hex,
      resolution.recoveryAddress.toString() as Address,
      BigInt(tuple.rollupVersion),
      resolver.depositPool,
      resolver.depositFeeStore,
    )
    return { address, nonce: resolution.nonce, resolution, resolver, selfResolver, stealth, user }
  }

  /**
   * Prove the resolution and sponsor the L2 broadcast that makes the address sweepable. Runs
   * behind the returned address; in-flight publishes are deduplicated per cache key so the screen
   * remounting mid-proof doesn't start a second one (and burn a second daily slot).
   */
  private publish(
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    entry: CachedSipa,
    cacheKey: string,
    onStage?: (stage: DepositStage) => void,
  ): Promise<void> {
    const inflight = this.publishing.get(cacheKey)
    if (inflight) return inflight
    const run = this.runPublish(wallet, tuple, entry, cacheKey, onStage).finally(() =>
      this.publishing.delete(cacheKey),
    )
    this.publishing.set(cacheKey, run)
    return run
  }

  private async runPublish(
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    entry: CachedSipa,
    cacheKey: string,
    onStage?: (stage: DepositStage) => void,
  ): Promise<void> {
    // Resuming an unpublished address after a reload needs the stealth key again, and an
    // unpublished address is unusable — so finish the job rather than leaving it stranded. No-op
    // when the fresh-derive path above already unlocked.
    await getAuthService().unlock()
    const account = await this.activeAccount(wallet)
    if (!account) throw new Error("no account for this session — enter with your passkey first")
    await this.broadcastSipa(wallet, tuple, account, entry, onStage)
    writeCachedSipa(cacheKey, { ...entry, published: true })
  }

  /**
   * Prove a derived resolution and sponsor the L2 broadcast that tells the relayer the address
   * exists. Re-derives from the cached `(day, nonce)` — deterministic, and an ECDH is free next
   * to the proof.
   */
  private async broadcastSipa(
    wallet: ObsidionWallet,
    tuple: OxideEnvTuple,
    account: ObsidionAccount,
    entry: CachedSipa,
    onStage?: (stage: DepositStage) => void,
  ): Promise<void> {
    const contractService = this.getContractServiceNow()
    if (!contractService) throw new Error("contract service not ready")
    if (!tuple.l2SipaBroadcaster) throw new Error("oxide manifest lacks l2SipaBroadcaster")

    const { day } = entry
    const { resolution, resolver, selfResolver, stealth, user } = await this.deriveSipa(
      wallet,
      tuple,
      account,
      day,
      entry.nonce,
    )

    onStage?.("proving")
    const { proof, vkey } = await generateSipaResolutionProof({
      day,
      nonce: resolution.nonce,
      userPrivateKey: stealth.scalar,
      userPublicKey: selfResolver.userPublicKey,
      resolverPublicKey: resolver.stealthPublicKey,
      userL2Address: user,
    })

    onStage?.("broadcasting")
    const fpcAddress = await resolveClaimFpcAddress(contractService)
    const broadcaster = AztecAddress.fromStringUnsafe(tuple.l2SipaBroadcaster)
    const broadcastIndex = currentBroadcastIndex(user.toString(), day)
    const payload = await buildSipaBroadcastPayload({
      fpcAddress,
      fpcArtifact: loadContractArtifact(claimFpcJson as unknown as NoirCompiledContract),
      user,
      messageSecret: resolution.messageSecret,
      recoveryAddress: resolution.recoveryAddress,
      depositPool: EthAddress.fromString(resolver.depositPool),
      depositFeeStore: EthAddress.fromString(resolver.depositFeeStore),
      userPubKey: selfResolver.userPubKeyLimbs(),
      day,
      broadcastIndex,
      proof,
      vkey,
    })
    // NO_FROM: eligibility is the proof, so the tx carries no account call and no signature. The
    // note is self-tagged so this PXE discovers what it just minted.
    try {
      await wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: user,
        additionalScopes: [fpcAddress, user, broadcaster],
      })
    } catch (e) {
      // A duplicate-nullifier rejection means the slot WAS spent (by a tx we lost track of), so
      // step past it; every other failure leaves it unspent and the retry reuses it.
      if (/existing nullifier/i.test(String(e))) {
        consumeBroadcastIndex(user.toString(), day, broadcastIndex)
      }
      throw e
    }
    consumeBroadcastIndex(user.toString(), day, broadcastIndex)
  }

  async deposit(params: {
    tag: string
    amountDisplay: string
    mint?: boolean
    onStage?: (stage: DepositStage) => void
  }): Promise<{ txHash: Hex; address: Address; name: string }> {
    const onStage = params.onStage ?? (() => {})
    const [{ address, name, published }, meta, tuple] = await Promise.all([
      this.depositAddress(params.tag, { onStage }),
      this.tokenMeta(),
      this.oxideTuple(),
    ])
    // Unlike a displayed address — which is safe to hand out early, since an unswept SIPA just
    // waits — this path is about to MOVE money, so it waits for the broadcast to land rather than
    // funding an address the relayer might never hear about.
    if (published) await published
    const token = tuple.token as Address
    const amount = parseUnits(params.amountDisplay, meta.decimals)

    // A SIPA funded at or below the protocol deposit fee can never be swept
    // (`Pool.tippedDeposit` hard-reverts) and the funds strand — block it here.
    const fee = await readDepositFee(
      this.publicClient as never,
      tuple.depositFeeStore as Address,
      token,
    )
    if (amount <= fee) {
      throw new Error(
        `Amount must exceed the deposit fee (${formatUnits(fee, meta.decimals)} ${meta.symbol})`,
      )
    }

    onStage("connecting")
    const chainId = await this.publicClient.getChainId()
    const { walletClient, publicClient, account, chain } = await getL1Clients(
      chainId,
      this.config.l1RpcUrl,
    )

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
      await publicClient.waitForTransactionReceipt({ hash: mintHash })
    }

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
    await publicClient.waitForTransactionReceipt({ hash: txHash })
    onStage("done")

    // Nudge discovery/claim so the credit surfaces promptly (best-effort; the
    // Home loop also polls, and the relayer still needs L2 blocks to sweep).
    this.sync().catch(() => {})
    return { txHash, address, name }
  }

  async sync(): Promise<SipaDepositSyncResult | null> {
    const wallet = await this.getWallet()
    // Discovery needs no key, but the claim path derives the stealth key and
    // simulates from the account — both need an unlocked session.
    const account = await this.activeAccount(wallet)
    if (!account) return null
    const msk = (await getAuthService().getSecretKey())!
    const tuple = await this.oxideTuple()

    await this.ensureDiscovery(wallet, tuple)

    const tokenService = await this.getTokenService(wallet, tuple, account)
    const meta = await this.tokenMeta()
    // Cached: `.at()` re-registers the contract in the PXE, so rebuilding it
    // every sync tick spams "Added contract SIPABroadcaster".
    this.broadcaster ??= SIPABroadcasterContract.at(
      AztecAddress.fromStringUnsafe(tuple.l2SipaBroadcaster!),
      getSipaBroadcasterArtifact(),
      wallet as never,
    )

    return syncSipaDeposits({
      publicClient: this.publicClient as never,
      node: wallet.node as never,
      broadcaster: this.broadcaster as never,
      tokenService,
      store: this.store,
      tuple,
      recipient: account.getAddress(),
      stealthPublicKey: deriveStealthKey(msk).publicKey,
      token: { address: tuple.token as Address, symbol: meta.symbol, decimals: meta.decimals },
      l1ChainId: await this.publicClient.getChainId(),
    })
  }

  async balance(): Promise<bigint> {
    const wallet = await this.getWallet()
    const account = await this.activeAccount(wallet)
    if (!account) return 0n
    const tuple = await this.oxideTuple()
    const tokenService = await this.getTokenService(wallet, tuple, account)
    return tokenService.getBalance(account)
  }

  records(): SIPADepositRecord[] {
    return this.store.list()
  }

  subscribe(listener: (records: SIPADepositRecord[]) => void): () => void {
    return this.store.onListChanged(listener)
  }
}

/**
 * The per-(user, day) broadcast slot the FPC nullifies on. It must survive reloads, but it is only
 * spent by a tx that LANDS — a broadcast that reverts in simulation never emitted the nullifier, so
 * burning the slot anyway would let a handful of failed attempts exhaust the daily cap and lock
 * receiving until UTC midnight.
 */
function broadcastIndexKey(user: string, day: number): string {
  return `webwallet.sipa.broadcastIndex.${user}.${day}`
}

function currentBroadcastIndex(user: string, day: number): number {
  return Number(localStorage.getItem(broadcastIndexKey(user, day)) ?? "0")
}

function consumeBroadcastIndex(user: string, day: number, index: number): void {
  localStorage.setItem(broadcastIndexKey(user, day), String(index + 1))
}

/** Format raw token units for display with the token's decimals. */
export function formatTokenAmount(raw: bigint, decimals: number): string {
  return formatUnits(raw, decimals)
}
