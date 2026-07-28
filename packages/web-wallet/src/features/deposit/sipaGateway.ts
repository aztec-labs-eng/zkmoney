/**
 * The SIPA deposit rail for the browser — the realistic L1→L2 funding path
 * (oxide's Segregated Incoming Payment Addresses), composing the front-core
 * wiring (`setupSipaDiscovery` / `syncSipaDeposits`) over a browser PXE. It is
 * the web counterpart of mobile's `useSIPADepositFlow` — the orchestration
 * lives in front-core; this file only supplies the browser collaborators. The
 * wallet and the `TokenService` are INJECTED per call from the shared
 * front-core contexts — the gateway never builds its own.
 *
 * Receiving: the recipient resolves their OWN `<tag>.<ensDomain>` to a fresh,
 * single-use L1 stealth address (a CCIP read). A sender does a plain ERC-20
 * transfer to it; oxide's resolver broadcasts an L2 note and the relayer sweeps
 * it into the portal. This wallet then discovers the note, reads the L1 `Sweep`
 * for the claim inputs, and lazy-claims via `TokenService.claimSweptDeposit`
 * (the free `store_unclaimed_deposit` utility sim) — after which the shared
 * asset layer's balance reflects the credit.
 */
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
import { ccipRequest } from "viem/utils"
import {
  getSipaBroadcasterArtifact,
  readDepositFee,
  resolveSipaAddress,
  SIPABroadcasterContract,
  type ObsidionAccount,
  type ObsidionWallet,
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

/** TestERC20 mint is minter-gated (sandbox faucet convenience; a real sender already holds funds). */
const TEST_ERC20_MINT_ABI = parseAbi(["function mint(address to, uint256 amount)"])

/** Progress stages for a wallet-driven deposit. */
export type DepositStage =
  | "resolving"
  | "connecting"
  | "minting"
  | "sending"
  | "confirming"
  | "done"

export interface DepositAddress {
  /** The single-use L1 SIPA address a sender funds. */
  address: Address
  /** The resolved name, e.g. "alice.sandbox.oxide". */
  name: string
}

export interface SipaDepositGateway {
  /** Resolve THIS wallet's fresh deposit address (CCIP; no unlock needed). */
  depositAddress(tag: string): Promise<DepositAddress>
  /**
   * Full self-initiated deposit: resolve a fresh SIPA address, then transfer
   * `amountDisplay` of the token to it from the connected L1 wallet (optionally
   * minting first on the sandbox faucet token). `from` pins the sending account
   * to the app's selection. Pure L1 — the deposit lands in the L2 balance via
   * the sync loop once the relayer sweeps it.
   */
  deposit(params: {
    tag: string
    amountDisplay: string
    from?: Hex
    mint?: boolean
    onStage?: (stage: DepositStage) => void
  }): Promise<{ txHash: Hex; address: Address; name: string }>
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
  private readonly publicClient = createPublicClient({
    transport: http(this.config.l1RpcUrl),
    // Sandbox only: the SIPA resolve is a CCIP read whose gateway URL is baked
    // on-chain (config.sipaResolverOrigin). The browser reaches it same-origin
    // through the /svc/resolver vite proxy (avoids cross-origin/CORS), so
    // rewrite the host before viem's gateway fetch.
    ...(this.config.sipaResolverOrigin
      ? {
          ccipRead: {
            request: (params) =>
              ccipRequest({ ...params, urls: params.urls.map((u) => this.rewriteResolver(u)) }),
          },
        }
      : {}),
  })

  // Caches bound to the wallet instance — a re-booted PXE gets fresh ones.
  private wallet?: ObsidionWallet
  private discoveryDone = false
  private account?: ObsidionAccount
  private broadcaster?: SIPABroadcasterContract
  private meta?: { symbol: string; decimals: number }

  private rewriteResolver(url: string): string {
    const origin = this.config.sipaResolverOrigin!
    return url.startsWith(origin)
      ? `${location.origin}/svc/resolver${url.slice(origin.length)}`
      : url
  }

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

  async depositAddress(tag: string): Promise<DepositAddress> {
    const tuple = await getOxideTuple(this.config)
    const registry = requireTupleField(tuple, "registry") as Address
    const ensDomain = requireTupleField(tuple, "ensDomain")
    const name = `${tag}.${ensDomain}`
    const address = await resolveSipaAddress(this.publicClient as never, registry, name)
    return { address, name }
  }

  async deposit(params: {
    tag: string
    amountDisplay: string
    from?: Hex
    mint?: boolean
    onStage?: (stage: DepositStage) => void
  }): Promise<{ txHash: Hex; address: Address; name: string }> {
    const onStage = params.onStage ?? (() => {})
    onStage("resolving")
    const [{ address, name }, meta, tuple] = await Promise.all([
      this.depositAddress(params.tag),
      this.tokenMeta(),
      getOxideTuple(this.config),
    ])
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

    if (!this.discoveryDone) {
      await setupSipaDiscovery({
        pxe: wallet.pxe as never,
        node: wallet.node as never,
        publicClient: this.publicClient as never,
        tuple,
        network: this.config.network,
      })
      this.discoveryDone = true
    }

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

/** Format raw token units for display with the token's decimals. */
export function formatTokenAmount(raw: bigint, decimals: number): string {
  return formatUnits(raw, decimals)
}
