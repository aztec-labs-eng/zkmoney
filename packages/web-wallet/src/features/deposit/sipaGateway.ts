/**
 * The SIPA deposit rail for the browser — the realistic L1→L2 funding path
 * (oxide's Segregated Incoming Payment Addresses), composing the front-core
 * wiring (`setupSipaDiscovery` / `syncSipaDeposits`) and the sdk `TokenService`
 * over a browser PXE. It is the web counterpart of mobile's `useSIPADepositFlow`
 * — the orchestration lives in front-core; this file only supplies the browser
 * collaborators.
 *
 * Receiving: the recipient resolves their OWN `<tag>.<ensDomain>` to a fresh,
 * single-use L1 stealth address (a CCIP read). A sender does a plain ERC-20
 * transfer to it; oxide's resolver broadcasts an L2 note and the relayer sweeps
 * it into the portal. This wallet then discovers the note, reads the L1 `Sweep`
 * for the claim inputs, and lazy-claims via `TokenService.claimSweptDeposit`
 * (the free `store_unclaimed_deposit` utility sim) — after which
 * `TokenService.getBalance` reflects the credit.
 */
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
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  Network,
  getSipaBroadcasterArtifact,
  readDepositFee,
  resolveSipaAddress,
  SIPABroadcasterContract,
  TokenService,
  type ObsidionAccount,
  type ObsidionWallet,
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
import { loadConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import { getL1Clients } from "./l1Wallet"

/** The sandbox resolver gateway is baked on-chain as this host; the app reaches it same-origin. */
const SANDBOX_RESOLVER_ORIGIN = "http://localhost:5070"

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
): SipaDepositGateway {
  return new RealSipaDepositGateway(getWalletNow)
}

class RealSipaDepositGateway implements SipaDepositGateway {
  private readonly config = loadConfig()
  private readonly store = SIPADepositStore.get(new WebStorageAdapter())
  private readonly publicClient = createPublicClient({
    transport: http(this.config.l1RpcUrl),
    // Sandbox only: the SIPA resolve is a CCIP read whose gateway URL is baked
    // on-chain as localhost:5070. The browser reaches it same-origin through
    // the /svc/resolver vite proxy (avoids cross-origin/CORS), so rewrite the
    // host before viem's gateway fetch.
    ...(this.config.network === Network.SANDBOX
      ? {
          ccipRead: {
            request: (params) =>
              ccipRequest({ ...params, urls: params.urls.map(rewriteSandboxResolver) }),
          },
        }
      : {}),
  })
  private discoveryDone = false
  private tokenService?: TokenService
  private meta?: { symbol: string; decimals: number }
  private account?: ObsidionAccount
  private broadcaster?: SIPABroadcasterContract

  constructor(private readonly getWalletNow: () => ObsidionWallet | undefined) {}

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
    return loadOxideManifestTuple({
      manifestUrl: `${this.config.registryUrl}/oxide/sandbox.json`,
      version: this.config.oxideVersion,
      network: this.config.network,
    })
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

  async depositAddress(tag: string): Promise<DepositAddress> {
    const tuple = await this.oxideTuple()
    if (!tuple.registry || !tuple.ensDomain) {
      throw new Error(
        "oxide manifest lacks registry / ensDomain — cannot resolve a deposit address",
      )
    }
    const name = `${tag}.${tuple.ensDomain}`
    const address = await resolveSipaAddress(
      this.publicClient as never,
      tuple.registry as Address,
      name,
    )
    return { address, name }
  }

  async deposit(params: {
    tag: string
    amountDisplay: string
    mint?: boolean
    onStage?: (stage: DepositStage) => void
  }): Promise<{ txHash: Hex; address: Address; name: string }> {
    const onStage = params.onStage ?? (() => {})
    onStage("resolving")
    const [{ address, name }, meta, tuple] = await Promise.all([
      this.depositAddress(params.tag),
      this.tokenMeta(),
      this.oxideTuple(),
    ])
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

function rewriteSandboxResolver(url: string): string {
  return url.startsWith(SANDBOX_RESOLVER_ORIGIN)
    ? `${location.origin}/svc/resolver${url.slice(SANDBOX_RESOLVER_ORIGIN.length)}`
    : url
}

/** Format raw token units for display with the token's decimals. */
export function formatTokenAmount(raw: bigint, decimals: number): string {
  return formatUnits(raw, decimals)
}
