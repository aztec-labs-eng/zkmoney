import type {
  CashClient,
  CashEstimate,
  CashLeg,
  CashOrder,
  CashPlatformCapability,
} from "@zkp2p/cash"
import {
  createPublicClient,
  createWalletClient,
  http,
  nonceManager,
  parseAbi,
  type Address,
  type PrivateKeyAccount,
  type PublicClient,
  type WalletClient,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { base, mainnet } from "viem/chains"
import { secp256k1 } from "@noble/curves/secp256k1"
import { PEER_CASH_KEY_LABEL } from "@obsidion/core/constants"
import { toFailure, type Failure } from "../../../engine/errors"
import type { PeerCashOut, PeerCashOuts } from "../../../engine/peerCashOuts"
import { bytes32, deriveScalar, type FieldLike } from "../../../oxide/oxideAccountKeys"

export type PeerCashOrder = CashOrder
export type PeerCashEstimate = CashEstimate
export type PeerCashPlatform = CashPlatformCapability

/** USDC on Ethereum: what a withdrawal delivers to fund a cash-out. */
const ETHEREUM_USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"

/** Peer's recommended least cash-out, and the least the wallet moves on to the next step. */
export const PEER_CASH_MIN_USDC = 1_000_000n

/** The Base gas a cash-out's bridge buys from its USDC, in USD with six decimals. */
const BASE_GAS_TOPUP_USD = "200000"

/** The reads a cash-out's step needs, on either chain. */
type ChainReads = Pick<PublicClient, "getTransactionCount" | "readContract">

const ERC20 = parseAbi(["function balanceOf(address) view returns (uint256)"])

/** The Base account that makes cash-out `index`. Only the master secret derives it. */
export function derivePeerCashAccount(masterSecret: FieldLike, index: number): PrivateKeyAccount {
  const label = `${PEER_CASH_KEY_LABEL}:${index}`
  // A step can send two transactions in a row; without the manager the second reuses the nonce.
  return privateKeyToAccount(bytes32(deriveScalar(masterSecret, label, secp256k1.CURVE.n)), {
    nonceManager,
  })
}

/** The platforms a cash-out can pay to. An identity attestation needs Peer's browser extension. */
export function peerCashPlatforms(
  platforms: readonly CashPlatformCapability[],
): CashPlatformCapability[] {
  return platforms.filter((p) => !p.requiresIdentityAttestation)
}

/** Who buyers pay, and in what. */
export type PeerCashSale = Pick<PeerCashOut, "platform" | "currency" | "payee">

/** Where one cash-out account's funds are. */
export interface PeerCashChain {
  ethereumUsdc: bigint
  ethereumWei: bigint
  baseUsdc: bigint
  /** A transaction the account sent, on either chain, is not mined yet. */
  inFlight: boolean
  /** The account's Peer order, once Peer's indexer has it. */
  depositId?: string
}

export type PeerCashStep =
  | { kind: "wait" }
  | { kind: "bridge"; amount: bigint }
  | { kind: "list"; amount: bigint }
  | { kind: "listed"; depositId: string }

/**
 * The next step for a cash-out's account, from where its funds are. Nothing is sent while a
 * transaction is unmined, so a send whose outcome is unknown is never repeated.
 */
export function peerCashStep(chain: PeerCashChain): PeerCashStep {
  if (chain.depositId) return { kind: "listed", depositId: chain.depositId }
  if (chain.inFlight) return { kind: "wait" }
  if (chain.baseUsdc >= PEER_CASH_MIN_USDC) return { kind: "list", amount: chain.baseUsdc }
  if (chain.ethereumUsdc >= PEER_CASH_MIN_USDC && chain.ethereumWei > 0n)
    return { kind: "bridge", amount: chain.ethereumUsdc }
  return { kind: "wait" }
}

const PAYEE_CODES = [
  "PAYEE_REGISTRATION_FAILED",
  "PAYEE_VERIFICATION_REQUIRED",
  "UNSUPPORTED_PLATFORM",
  "UNSUPPORTED_PLATFORM_CURRENCY",
]

/** The SDK's `CashError`, told by its shape: its guard lives in the SDK's large entry. */
function cashErrorCode(e: unknown): string | undefined {
  if (!(e instanceof Error) || !("remediation" in e) || !("code" in e)) return undefined
  return typeof e.code === "string" ? e.code : undefined
}

/** A Peer Cash failure as a wallet code; Peer's code stays in the detail. */
export function peerCashFailure(e: unknown): Failure {
  const code = cashErrorCode(e)
  if (code === undefined) return toFailure(e, "peerCash.failed")
  const detail = `${code}: ${(e as Error).message}`
  if (PAYEE_CODES.includes(code)) return { code: "peerCash.payeeRejected", detail }
  if (code === "AMOUNT_BELOW_MINIMUM") return { code: "peerCash.belowMinimum", detail }
  if (code === "ACTIVE_INTENT_BLOCKS_WITHDRAWAL")
    return { code: "peerCash.withdrawBlocked", detail }
  return { code: "peerCash.failed", detail }
}

export interface PeerCash {
  client: CashClient
  readChain(address: Address): Promise<PeerCashChain>
  /** Registers the payee with Peer and checks the sale. Moves no funds. */
  checkSale(sale: PeerCashSale, amount: bigint): Promise<void>
  /**
   * Moves `amount` of the account's Ethereum USDC to Base USDC at the same address. Relay also
   * delivers Base ETH, paid from the USDC, for the deposit and a later withdrawal.
   */
  bridgeToBase(account: PrivateKeyAccount, amount: bigint): Promise<{ requestId?: string }>
  /** Deposits `amount` of the account's Base USDC as a Peer order; resolves to its id. */
  list(account: PrivateKeyAccount, sale: PeerCashSale, amount: bigint): Promise<string>
  /** Returns an order's unsold USDC to the account on Base. */
  withdraw(account: PrivateKeyAccount, depositId: string): Promise<void>
}

/**
 * Peer Cash on production Base. The SDK is large, so it loads only here. Base reads and sends go
 * through the public Base RPC.
 */
export async function openPeerCash({
  ethereumRpcUrl,
}: {
  ethereumRpcUrl: string
}): Promise<PeerCash> {
  const [cash, relaySdk] = await Promise.all([
    import("@zkp2p/cash"),
    import("@relayprotocol/relay-sdk"),
  ])
  const relay = relaySdk.createClient({ baseApiUrl: relaySdk.MAINNET_RELAY_API })
  // In a browser the SDK names the page's host as the source, and Relay refuses a named source
  // that has no API key.
  relay.source = undefined
  const client = cash.createCashClient({ environment: "production", relay: { client: relay } })
  const reads = {
    ethereum: createPublicClient({ chain: mainnet, transport: http(ethereumRpcUrl) }),
    base: createPublicClient({ chain: base, transport: http() }),
  }
  const signer = (account: PrivateKeyAccount, ethereum: boolean): WalletClient =>
    ethereum
      ? createWalletClient({ account, chain: mainnet, transport: http(ethereumRpcUrl) })
      : createWalletClient({ account, chain: base, transport: http() })
  const receive = (sale: PeerCashSale) => ({
    platform: sale.platform,
    currency: sale.currency as CashLeg["currency"],
    payee: sale.payee,
  })
  const unmined = async (chain: ChainReads, address: Address) => {
    const [latest, pending] = await Promise.all([
      chain.getTransactionCount({ address, blockTag: "latest" }),
      chain.getTransactionCount({ address, blockTag: "pending" }),
    ])
    return pending > latest
  }
  return {
    client,
    async readChain(address) {
      const usdc = (chain: ChainReads, token: Address) =>
        chain.readContract({
          address: token,
          abi: ERC20,
          functionName: "balanceOf",
          args: [address],
        })
      const [ethereumUsdc, ethereumWei, baseUsdc, ethereumBusy, baseBusy, orders] =
        await Promise.all([
          usdc(reads.ethereum, ETHEREUM_USDC),
          reads.ethereum.getBalance({ address }),
          usdc(reads.base, cash.BASE_USDC_ADDRESS as Address),
          unmined(reads.ethereum, address),
          unmined(reads.base, address),
          client.orders(address),
        ])
      return {
        ethereumUsdc,
        ethereumWei,
        baseUsdc,
        inFlight: ethereumBusy || baseBusy,
        depositId: orders[0]?.depositId,
      }
    },
    async checkSale(sale, amount) {
      await client.prepare({ amount, receive: receive(sale) })
    },
    async bridgeToBase(account, amount) {
      // Peer Cash's own quote has no gas top-up, so the wallet asks Relay for the route.
      const quote = await relay.actions.getQuote({
        chainId: mainnet.id,
        currency: ETHEREUM_USDC,
        toChainId: base.id,
        toCurrency: cash.BASE_USDC_ADDRESS,
        user: account.address,
        recipient: account.address,
        amount: amount.toString(),
        tradeType: "EXACT_INPUT",
        options: { topupGas: true, topupGasAmount: BASE_GAS_TOPUP_USD },
      })
      const { requestId } = await client.executeSourceQuote(quote, {
        signer: signer(account, true),
        recipient: account.address,
      })
      return { requestId }
    },
    async list(account, sale, amount) {
      const { depositId } = await client.cashout(
        { amount, receive: receive(sale) },
        { signer: signer(account, false) },
      )
      return depositId
    },
    async withdraw(account, depositId) {
      await client.withdraw(depositId, { signer: signer(account, false) })
    },
  }
}

/** Takes the next step for one cash-out, and records what it learned or why a send failed. */
export async function advancePeerCashOut(
  cashOut: PeerCashOut,
  account: PrivateKeyAccount,
  peerCash: Pick<PeerCash, "readChain" | "bridgeToBase" | "list">,
  cashOuts: Pick<PeerCashOuts, "apply">,
): Promise<void> {
  const step = peerCashStep(await peerCash.readChain(account.address))
  const { index } = cashOut
  if (step.kind === "listed") {
    await cashOuts.apply(index, { type: "listed", depositId: step.depositId })
    return
  }
  try {
    if (step.kind === "bridge") {
      const { requestId } = await peerCash.bridgeToBase(account, step.amount)
      await cashOuts.apply(index, { type: "bridged", requestId })
    } else if (step.kind === "list") {
      const depositId = await peerCash.list(account, cashOut, step.amount)
      await cashOuts.apply(index, { type: "listed", depositId })
    }
  } catch (e) {
    await cashOuts.apply(index, { type: "failed", failure: peerCashFailure(e) })
  }
}
