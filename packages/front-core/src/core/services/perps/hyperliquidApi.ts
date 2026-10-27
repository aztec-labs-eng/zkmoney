/**
 * Hyperliquid's public HTTP API, read and signed as the wallet's own Hyperliquid account. Reads need no key.
 * The two actions the wallet sends are user-signed EIP-712 actions, so the account needs no gas on any chain:
 * `usdClassTransfer` moves USDC between the spot and perp balances, and `sendToEvmWithData` withdraws USDC
 * through Circle's CCTP to an address on another chain.
 */
import { fetchHyperCoreAccountExists } from "@oxide/oxide-client/withdraw_escrows/hypercore_api.js"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { formatUnits, parseSignature, type Address, type Hex, type LocalAccount } from "viem"

export type HyperliquidChain = "Mainnet" | "Testnet"

export const HYPERLIQUID_API_URLS: Record<HyperliquidChain, string> = {
  Mainnet: "https://api.hyperliquid.xyz",
  Testnet: "https://api.hyperliquid-testnet.xyz",
}

/** Hyperliquid's user-signed actions take any EVM chain id in the domain; its own SDKs sign with Arbitrum's. */
const SIGNATURE_CHAIN_ID = 42161
const TIMEOUT_MS = 10_000
/** USDC on HyperCore and on every CCTP chain has 6 decimals. */
export const USDC_DECIMALS = 6

export interface HyperliquidApi {
  chain: HyperliquidChain
  baseUrl: string
}

export function hyperliquidApi(chain: HyperliquidChain, baseUrl?: string): HyperliquidApi {
  return { chain, baseUrl: baseUrl ?? HYPERLIQUID_API_URLS[chain] }
}

export interface HyperliquidPosition {
  coin: string
  /** Signed size in coins: negative is short. */
  size: string
  entryPrice: string | null
  positionValue: string
  unrealizedPnl: string
  liquidationPrice: string | null
  leverage: number
}

/** USD amounts are Hyperliquid's own decimal strings. */
export interface HyperliquidAccountState {
  /** Whether the account exists on HyperCore. The first deposit to a new account pays its activation fee. */
  exists: boolean
  /** Perp account value: margin plus unrealized PnL. */
  perpEquity: string
  /** Perp USDC that can leave now. */
  perpWithdrawable: string
  /** Spot USDC, where a CCTP deposit lands. */
  spotUsdc: string
  positions: HyperliquidPosition[]
}

async function info<T>(api: HyperliquidApi, body: object): Promise<T> {
  const response = await fetch(`${api.baseUrl}/info`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok)
    throw new Error(`Hyperliquid info ${JSON.stringify(body)} returned ${response.status}`)
  return (await response.json()) as T
}

interface ClearinghouseState {
  marginSummary: { accountValue: string }
  withdrawable: string
  assetPositions: {
    position: {
      coin: string
      szi: string
      entryPx: string | null
      positionValue: string
      unrealizedPnl: string
      liquidationPx: string | null
      leverage: { value: number }
    }
  }[]
}

interface SpotClearinghouseState {
  balances: { coin: string; total: string }[]
}

export async function fetchHyperliquidAccountState(
  api: HyperliquidApi,
  user: Address,
): Promise<HyperliquidAccountState> {
  const [exists, perp, spot] = await Promise.all([
    fetchHyperCoreAccountExists(EthAddress.fromString(user), { baseUrl: api.baseUrl }),
    info<ClearinghouseState>(api, { type: "clearinghouseState", user }),
    info<SpotClearinghouseState>(api, { type: "spotClearinghouseState", user }),
  ])
  return {
    exists,
    perpEquity: perp.marginSummary.accountValue,
    perpWithdrawable: perp.withdrawable,
    spotUsdc: spot.balances.find((balance) => balance.coin === "USDC")?.total ?? "0",
    positions: perp.assetPositions.map(({ position }) => ({
      coin: position.coin,
      size: position.szi,
      entryPrice: position.entryPx,
      positionValue: position.positionValue,
      unrealizedPnl: position.unrealizedPnl,
      liquidationPrice: position.liquidationPx,
      leverage: position.leverage.value,
    })),
  }
}

/** Hyperliquid's decimal string for `amount` USDC units, without trailing zeros. */
export function usdcAmountString(amount: bigint): string {
  if (amount <= 0n) throw new Error("A Hyperliquid amount must be positive")
  return formatUnits(amount, USDC_DECIMALS)
}

const DOMAIN = {
  name: "HyperliquidSignTransaction",
  version: "1",
  chainId: SIGNATURE_CHAIN_ID,
  verifyingContract: "0x0000000000000000000000000000000000000000",
} as const

const USD_CLASS_TRANSFER_TYPES = {
  "HyperliquidTransaction:UsdClassTransfer": [
    { name: "hyperliquidChain", type: "string" },
    { name: "amount", type: "string" },
    { name: "toPerp", type: "bool" },
    { name: "nonce", type: "uint64" },
  ],
} as const

const SEND_TO_EVM_WITH_DATA_TYPES = {
  "HyperliquidTransaction:SendToEvmWithData": [
    { name: "hyperliquidChain", type: "string" },
    { name: "token", type: "string" },
    { name: "amount", type: "string" },
    { name: "sourceDex", type: "string" },
    { name: "destinationRecipient", type: "string" },
    { name: "addressEncoding", type: "string" },
    { name: "destinationChainId", type: "uint32" },
    { name: "gasLimit", type: "uint64" },
    { name: "data", type: "bytes" },
    { name: "nonce", type: "uint64" },
  ],
} as const

export interface SignedHyperliquidAction {
  action: Record<string, unknown>
  nonce: number
  signature: { r: Hex; s: Hex; v: number }
}

async function signed(
  account: LocalAccount,
  action: Record<string, unknown>,
  nonce: number,
  sign: () => Promise<Hex>,
): Promise<SignedHyperliquidAction> {
  if (!account.signTypedData) throw new Error("The Hyperliquid key cannot sign typed data")
  const { r, s, v, yParity } = parseSignature(await sign())
  return { action, nonce, signature: { r, s, v: Number(v ?? BigInt(27 + (yParity ?? 0))) } }
}

/** Moves `amount` USDC units from spot to perp (`toPerp`) or back. */
export function signUsdClassTransfer(
  api: HyperliquidApi,
  account: LocalAccount,
  args: { amount: bigint; toPerp: boolean; nonce: number },
): Promise<SignedHyperliquidAction> {
  const message = {
    hyperliquidChain: api.chain,
    amount: usdcAmountString(args.amount),
    toPerp: args.toPerp,
    nonce: BigInt(args.nonce),
  }
  const action = {
    type: "usdClassTransfer",
    signatureChainId: `0x${SIGNATURE_CHAIN_ID.toString(16)}`,
    hyperliquidChain: message.hyperliquidChain,
    amount: message.amount,
    toPerp: message.toPerp,
    nonce: args.nonce,
  }
  return signed(account, action, args.nonce, () =>
    account.signTypedData!({
      domain: DOMAIN,
      types: USD_CLASS_TRANSFER_TYPES,
      primaryType: "HyperliquidTransaction:UsdClassTransfer",
      message,
    }),
  )
}

/** CCTP domain of Ethereum, where every zk.money deposit address lives. */
export const CCTP_ETHEREUM_DOMAIN = 0
/** The gas limit Circle's guide sets for the destination mint. */
const SEND_TO_EVM_GAS_LIMIT = 200_000n

/**
 * Withdraws `amount` USDC units from the perp balance (`sourceDex: ""`) or spot through CCTP to `recipient` on
 * the chain of `destinationDomain`. Empty hook data asks Circle's Forwarding Service to mint on the far side,
 * so nobody needs gas there; the burn pays the HyperCore fee and the forwarding fee.
 */
export function signSendToEvm(
  api: HyperliquidApi,
  account: LocalAccount,
  args: {
    amount: bigint
    from: "perp" | "spot"
    recipient: Address
    destinationDomain: number
    nonce: number
  },
): Promise<SignedHyperliquidAction> {
  const message = {
    hyperliquidChain: api.chain,
    token: "USDC",
    amount: usdcAmountString(args.amount),
    sourceDex: args.from === "spot" ? "spot" : "",
    destinationRecipient: args.recipient,
    addressEncoding: "hex",
    destinationChainId: args.destinationDomain,
    gasLimit: SEND_TO_EVM_GAS_LIMIT,
    data: "0x" as Hex,
    nonce: BigInt(args.nonce),
  }
  const action = {
    type: "sendToEvmWithData",
    signatureChainId: `0x${SIGNATURE_CHAIN_ID.toString(16)}`,
    ...message,
    gasLimit: Number(message.gasLimit),
    nonce: args.nonce,
  }
  return signed(account, action, args.nonce, () =>
    account.signTypedData!({
      domain: DOMAIN,
      types: SEND_TO_EVM_WITH_DATA_TYPES,
      primaryType: "HyperliquidTransaction:SendToEvmWithData",
      message,
    }),
  )
}

/** Thrown when Hyperliquid answers an action with anything but `status: "ok"`. */
export class HyperliquidActionError extends Error {
  constructor(readonly response: unknown) {
    super(`Hyperliquid refused the action: ${JSON.stringify(response)}`)
  }
}

export async function submitHyperliquidAction(
  api: HyperliquidApi,
  signedAction: SignedHyperliquidAction,
): Promise<void> {
  const response = await fetch(`${api.baseUrl}/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(signedAction),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const body = (await response.json().catch(() => undefined)) as { status?: string } | undefined
  if (!response.ok || body?.status !== "ok")
    throw new HyperliquidActionError(body ?? response.status)
}
