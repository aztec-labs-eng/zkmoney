/**
 * The SIPA deposit rail for the browser — the realistic L1→L2 funding path
 * (oxide's Segregated Incoming Payment Addresses), composing the front-core
 * wiring (`setupSipaDiscovery` / `syncSipaDeposits`) over a browser PXE. It is
 * the web counterpart of mobile's `useSIPADepositFlow` — the orchestration
 * lives in front-core; this file only supplies the browser collaborators. The
 * wallet, the `ContractService` and the `TokenService` are INJECTED per call
 * from the shared front-core contexts — the gateway never builds its own.
 *
 * Receiving: the recipient derives its own deposit address rather than asking the resolver for one.
 * ECDH is symmetric, so `SipaSelfResolver` reproduces exactly what the resolver would have derived
 * from the user's registry stealth key and the resolver's — no gateway, no CCIP read, no CORS. The
 * relayer still has to learn the address exists, which is what the sponsored
 * `broadcast_sipa_with_proof` does: an in-browser proof of the derivation buys a SIPANote on L2
 * with no user signature and no fee. From there the rail is unchanged — a sender does a plain
 * ERC-20 transfer, the relayer sweeps into the portal, this wallet discovers the note, reads the L1
 * `Sweep` for the claim inputs, and lazy-claims via `TokenService.claimSweptDeposit` (the free
 * `store_unclaimed_deposit` utility sim) — after which the shared asset layer's balance reflects
 * the credit.
 */
import { NO_FROM } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import type { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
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
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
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
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type SipaResolverRecord,
  type TokenService,
} from "@obsidion/sdk"
import {
  deriveStealthKey,
  setupSipaDiscovery,
  syncSipaDeposits,
  SIPADepositStore,
  type SIPADepositRecord,
  type SipaDepositSyncResult,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { getOxideTuple, requireTupleField } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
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
    wallet: ObsidionWallet,
    contractService: ContractService,
    tag: string,
    opts?: { fresh?: boolean; onStage?: (stage: DepositStage) => void },
  ): Promise<DepositAddress>
  /**
   * Full self-initiated deposit: derive + broadcast a SIPA address, then transfer
   * `amountDisplay` of the token to it from the connected L1 wallet (optionally
   * minting first on the sandbox faucet token). `from` pins the sending account
   * to the app's selection. The deposit lands in the L2 balance automatically
   * via the sync loop once the relayer sweeps it.
   */
  deposit(
    wallet: ObsidionWallet,
    contractService: ContractService,
    params: {
      tag: string
      amountDisplay: string
      from?: Hex
      mint?: boolean
      onStage?: (stage: DepositStage) => void
    },
  ): Promise<{ txHash: Hex; address: Address; name: string }>
  /** Run discovery (once) + a claim sync pass. Returns null while locked. */
  sync(wallet: ObsidionWallet, tokenService: TokenService): Promise<SipaDepositSyncResult | null>
  /** Token display metadata (read once off L1). */
  tokenMeta(): Promise<{ symbol: string; decimals: number }>
  /** The current local deposit records (feed). */
  records(): SIPADepositRecord[]
  subscribe(listener: (records: SIPADepositRecord[]) => void): () => void
}

let singleton: RealSipaDepositGateway | undefined

/**
 * The process-wide gateway. A single instance so discovery, the PXE contract
 * registrations and the token metadata are cached once — per-mount instances
 * re-ran all of it on every Home↔Receive navigation.
 */
export function getSipaDepositGateway(): SipaDepositGateway {
  return (singleton ??= new RealSipaDepositGateway())
}

class RealSipaDepositGateway implements SipaDepositGateway {
  private readonly config = getConfig()
  private readonly store = SIPADepositStore.get(new WebStorageAdapter())
  private readonly publicClient = createPublicClient({ transport: http(this.config.l1RpcUrl) })

  // Caches bound to the wallet instance — a re-booted PXE gets fresh ones.
  private wallet?: ObsidionWallet
  private discoveryDone = false
  private account?: ObsidionAccount
  private broadcaster?: SIPABroadcasterContract
  // Wallet-independent caches (pure L1 reads).
  private meta?: { symbol: string; decimals: number }
  private resolverRecord?: SipaResolverRecord
  private readonly publishing = new Map<string, Promise<void>>()

  private bind(wallet: ObsidionWallet): void {
    if (this.wallet === wallet) return
    this.wallet = wallet
    this.discoveryDone = false
    this.account = undefined
    this.broadcaster = undefined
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

  async tokenMeta(): Promise<{ symbol: string; decimals: number }> {
    if (this.meta) return this.meta
    const tuple = await getOxideTuple(this.config)
    const token = requireTupleField(tuple, "token") as Address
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
    const records = await fetchSipaResolverRecords(
      this.publicClient as never,
      requireTupleField(tuple, "registry") as Address,
    )
    this.resolverRecord = selectManifestSipaResolver(records, {
      pool: requireTupleField(tuple, "pool"),
      depositFeeStore: requireTupleField(tuple, "depositFeeStore"),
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
    wallet: ObsidionWallet,
    contractService: ContractService,
    tag: string,
    opts?: { fresh?: boolean; onStage?: (stage: DepositStage) => void },
  ): Promise<DepositAddress> {
    this.bind(wallet)
    const tuple = await getOxideTuple(this.config)
    const name = tuple.ensDomain ? `${tag}.${tuple.ensDomain}` : tag

    // Cached rather than re-derived per view because the address stays fundable forever once
    // broadcast and a fresh one costs another proof — the tradeoff is linkage, every sender paying
    // this wallet hits the same address until `fresh` is asked for.
    const cacheKey = `webwallet.sipa.address.${tag}`
    const cached = readCachedSipa(cacheKey)
    // A published address needs nothing further — return it without touching the session keys.
    if (!opts?.fresh && cached?.published) return { address: cached.address, name }

    const day = await this.chainEpochDay(wallet)

    // An unpublished address can be published later, but ONLY on the day it was derived: the
    // message secret is a function of (day, nonce) and the FPC rejects a proof whose day isn't the
    // anchor day. A leftover from an earlier day can therefore never become sweepable, so it must
    // not be handed out again — derive a new one instead.
    if (!opts?.fresh && cached && cached.day === day) {
      return {
        address: cached.address,
        name,
        published: this.publish(wallet, contractService, tuple, cached, cacheKey, opts?.onStage),
      }
    }

    const keys = await this.unlockedKeys(wallet)
    if (!keys) throw new Error("no account for this session — enter with your passkey first")

    opts?.onStage?.("resolving")
    const { address, nonce } = await this.deriveSipa(wallet, tuple, keys, day)
    const entry: CachedSipa = { address, day, nonce, published: false }
    writeCachedSipa(cacheKey, entry)
    // The address is fully determined by the derivation — the proof and broadcast only tell the
    // relayer it exists — so hand it back now and publish behind it. Funding an unpublished SIPA
    // is safe: it sits at the counterfactual address until the broadcast lands and the sweep runs.
    return {
      address,
      name,
      published: this.publish(wallet, contractService, tuple, entry, cacheKey, opts?.onStage),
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
    nonce?: number,
  ) {
    await this.ensureDiscovery(wallet, tuple)
    const resolver = await this.getResolverRecord(tuple)
    const stealth = deriveStealthKey(keys.msk)
    const selfResolver = new SipaSelfResolver(stealth.scalar, resolver.stealthPublicKey)
    const user = keys.account.getAddress()
    const resolution = selfResolver.resolve(user, day, nonce)
    const address = await predictSIPA(
      this.publicClient as never,
      requireTupleField(tuple, "registry") as Address,
      resolution.recipientHash.toString() as Hex,
      resolution.recoveryAddress.toString() as Address,
      BigInt(requireTupleField(tuple, "rollupVersion")),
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
    contractService: ContractService,
    tuple: OxideEnvTuple,
    entry: CachedSipa,
    cacheKey: string,
    onStage?: (stage: DepositStage) => void,
  ): Promise<void> {
    const inflight = this.publishing.get(cacheKey)
    if (inflight) return inflight
    const run = this.runPublish(wallet, contractService, tuple, entry, cacheKey, onStage).finally(
      () => this.publishing.delete(cacheKey),
    )
    this.publishing.set(cacheKey, run)
    return run
  }

  private async runPublish(
    wallet: ObsidionWallet,
    contractService: ContractService,
    tuple: OxideEnvTuple,
    entry: CachedSipa,
    cacheKey: string,
    onStage?: (stage: DepositStage) => void,
  ): Promise<void> {
    const keys = await this.unlockedKeys(wallet)
    if (!keys) throw new Error("no account for this session — enter with your passkey first")
    await this.broadcastSipa(wallet, contractService, tuple, keys, entry, onStage)
    writeCachedSipa(cacheKey, { ...entry, published: true })
  }

  /**
   * Prove a derived resolution and sponsor the L2 broadcast that tells the relayer the address
   * exists. Re-derives from the cached `(day, nonce)` — deterministic, and an ECDH is free next
   * to the proof.
   */
  private async broadcastSipa(
    wallet: ObsidionWallet,
    contractService: ContractService,
    tuple: OxideEnvTuple,
    keys: { account: ObsidionAccount; msk: Fr },
    entry: CachedSipa,
    onStage?: (stage: DepositStage) => void,
  ): Promise<void> {
    const { day } = entry
    const { resolution, resolver, selfResolver, stealth, user } = await this.deriveSipa(
      wallet,
      tuple,
      keys,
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
    const fpcAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.claimFpc)
    if (!fpcAddress) {
      throw new Error(
        "ClaimFPC has no address for this network — deploy it with " +
          "`pnpm run:deploy -n <network> --includes claimFpc`",
      )
    }
    const broadcaster = AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2SipaBroadcaster"))
    const broadcastIndex = currentBroadcastIndex(user.toString(), day)
    const payload = await buildSipaBroadcastPayload({
      fpcAddress,
      fpcArtifact: await contractService.getArtifactForContract(DEFAULT_CONTRACTS.claimFpc),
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

  async deposit(
    wallet: ObsidionWallet,
    contractService: ContractService,
    params: {
      tag: string
      amountDisplay: string
      from?: Hex
      mint?: boolean
      onStage?: (stage: DepositStage) => void
    },
  ): Promise<{ txHash: Hex; address: Address; name: string }> {
    const onStage = params.onStage ?? (() => {})
    const [{ address, name, published }, meta, tuple] = await Promise.all([
      this.depositAddress(wallet, contractService, params.tag, { onStage }),
      this.tokenMeta(),
      getOxideTuple(this.config),
    ])
    // Unlike a displayed address — which is safe to hand out early, since an unswept SIPA just
    // waits — this path is about to MOVE money, so it waits for the broadcast to land rather than
    // funding an address the relayer might never hear about.
    if (published) await published
    const token = requireTupleField(tuple, "token") as Address
    const depositFeeStore = requireTupleField(tuple, "depositFeeStore") as Address
    const amount = parseUnits(params.amountDisplay, meta.decimals)

    // A SIPA funded at or below the protocol deposit fee can never be swept
    // (`Pool.tippedDeposit` hard-reverts) and the funds strand — block it here.
    const fee = await readDepositFee(this.publicClient as never, depositFeeStore, token)
    if (amount <= fee) {
      throw new Error(
        `Amount must exceed the deposit fee (${formatUnits(fee, meta.decimals)} ${meta.symbol})`,
      )
    }

    onStage("connecting")
    const { walletClient, publicClient, account, chain } = await getL1Clients(
      this.config.l1ChainId,
      this.config.l1RpcUrl,
      params.from,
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
    return { txHash, address, name }
  }

  async sync(
    wallet: ObsidionWallet,
    tokenService: TokenService,
  ): Promise<SipaDepositSyncResult | null> {
    this.bind(wallet)
    // Discovery needs no key, but the claim path derives the stealth key and
    // simulates from the account — both need an unlocked session.
    const keys = await this.unlockedKeys(wallet)
    if (!keys) return null
    const tuple = await getOxideTuple(this.config)

    await this.ensureDiscovery(wallet, tuple)

    const meta = await this.tokenMeta()
    // Cached: `.at()` re-registers the contract in the PXE, so rebuilding it
    // every sync tick spams "Added contract SIPABroadcaster".
    this.broadcaster ??= SIPABroadcasterContract.at(
      AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2SipaBroadcaster")),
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
      recipient: keys.account.getAddress(),
      stealthPublicKey: deriveStealthKey(keys.msk).publicKey,
      token: {
        address: requireTupleField(tuple, "token") as Address,
        symbol: meta.symbol,
        decimals: meta.decimals,
      },
      l1ChainId: this.config.l1ChainId,
    })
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
