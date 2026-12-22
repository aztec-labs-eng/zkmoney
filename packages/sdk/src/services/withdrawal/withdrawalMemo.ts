import { getAddress, isAddress, isAddressEqual, type Address, type Hex } from "viem"
import { SkyRoute, predictSkyEscrowAddressLocally } from "@obsidion/app-client/sky/sky_savings.js"
import type { SwapEscrowOutput } from "@obsidion/core/types"
import {
  acrossBridgeEscrowArgs,
  predictAcrossBridgeEscrowAddressLocally,
  type BridgeOutToken,
} from "../../oxide/escrow/acrossBridgeOnWithdraw.js"
import {
  predictSwapEscrow,
  swapOutputForRoute,
  swapRouteForOutput,
} from "../../oxide/escrow/swapOnWithdraw.js"

const VERSION = 0x01
const TYPE_SWAP_ROUTE = 0x01
const TYPE_SWAP_RECIPIENT = 0x02
const TYPE_ESCROW_FACTORY = 0x03
const TYPE_RECOVERY_COMMITMENT = 0x04
const TYPE_RELAYER_TIP = 0x05
const TYPE_ESCROW_NONCE = 0x06
const TYPE_DAI_FOR_GAS = 0x07
const TYPE_MIN_ETH_FOR_GAS = 0x08
const TYPE_SKY_ROUTE = 0x09
const TYPE_RECIPIENT_COMMITMENT = 0x0a
const TYPE_BRIDGE_PROVIDER = 0x0b
const TYPE_BRIDGE_CHAIN = 0x0c
const TYPE_BRIDGE_TOKEN = 0x0d
const TYPE_BRIDGE_FEE = 0x0e
const TYPE_BRIDGE_MIN_RECEIVED = 0x0f
const TYPE_VAULT_MOVE_NONCE = 0x10
const TYPE_STABLECOIN_NONCE = 0x11
const TYPE_EXECUTOR_BRIDGE_NONCE = 0x12
const TYPE_EXECUTOR_SWAP_NONCE = 0x13
const TYPE_EXECUTOR_UNWRAP_NONCE = 0x14

export const WITHDRAWAL_MEMO_TAGS = {
  swapRoute: TYPE_SWAP_ROUTE,
  swapRecipient: TYPE_SWAP_RECIPIENT,
  escrowFactory: TYPE_ESCROW_FACTORY,
  recoveryCommitment: TYPE_RECOVERY_COMMITMENT,
  relayerTip: TYPE_RELAYER_TIP,
  escrowNonce: TYPE_ESCROW_NONCE,
  daiForGas: TYPE_DAI_FOR_GAS,
  minEthForGas: TYPE_MIN_ETH_FOR_GAS,
  skyRoute: TYPE_SKY_ROUTE,
  recipientCommitment: TYPE_RECIPIENT_COMMITMENT,
  bridgeProvider: TYPE_BRIDGE_PROVIDER,
  bridgeChain: TYPE_BRIDGE_CHAIN,
  bridgeToken: TYPE_BRIDGE_TOKEN,
  bridgeFee: TYPE_BRIDGE_FEE,
  bridgeMinReceived: TYPE_BRIDGE_MIN_RECEIVED,
  vaultMoveNonce: TYPE_VAULT_MOVE_NONCE,
  stablecoinNonce: TYPE_STABLECOIN_NONCE,
  executorBridgeNonce: TYPE_EXECUTOR_BRIDGE_NONCE,
  executorSwapNonce: TYPE_EXECUTOR_SWAP_NONCE,
  executorUnwrapNonce: TYPE_EXECUTOR_UNWRAP_NONCE,
} as const

const BRIDGE_PROVIDERS = { across: 1 } as const satisfies Record<BridgeOutProviderId, number>
const BRIDGE_TOKENS = { USDC: 1, USDT: 2 } as const satisfies Record<BridgeOutToken, number>

const ADDRESS_LEN = 20
const WORD_LEN = 32
const ZERO_ADDRESS = `0x${"00".repeat(ADDRESS_LEN)}`

export interface SwapWithdrawalMemo {
  output: SwapEscrowOutput
  recipient: Address
  factory: Address
  recoveryCommitment: Hex
  relayerTip: bigint
  nonce: Hex
  daiForGas: bigint
  minEthForGas: bigint
}

export interface SkyWithdrawalMemo {
  route: SkyRoute
  factory: Address
  recipientCommitment: Hex
  recoveryCommitment: Hex
  relayerTip: bigint
  nonce: Hex
}

export type BridgeOutProviderId = "across"

export interface BridgeWithdrawalMemo {
  provider: BridgeOutProviderId
  chainId: number
  token: BridgeOutToken
  recipient: Address
  factory: Address
  fee: bigint
  minReceived: bigint
  recoveryCommitment: Hex
  relayerTip: bigint
  nonce: Hex
}

export interface VaultMoveWithdrawalMemo {
  nonce: Hex
}

export interface StablecoinWithdrawalMemo {
  nonce: Hex
}

export type EscrowMemo =
  | { swap: SwapWithdrawalMemo }
  | { sky: SkyWithdrawalMemo }
  | { bridge: BridgeWithdrawalMemo }

export interface ExecutorBridgeWithdrawalMemo {
  nonce: Hex
}

export interface ExecutorSwapWithdrawalMemo {
  nonce: Hex
}

export interface ExecutorUnwrapWithdrawalMemo {
  nonce: Hex
}

export type BurnMemo =
  | EscrowMemo
  | { vaultMove: VaultMoveWithdrawalMemo }
  | { stablecoin: StablecoinWithdrawalMemo }
  | { executorBridge: ExecutorBridgeWithdrawalMemo }
  | { executorSwap: ExecutorSwapWithdrawalMemo }
  | { executorUnwrap: ExecutorUnwrapWithdrawalMemo }

export interface WithdrawalMemo {
  swap?: SwapWithdrawalMemo
  sky?: SkyWithdrawalMemo
  bridge?: BridgeWithdrawalMemo
  vaultMove?: VaultMoveWithdrawalMemo
  stablecoin?: StablecoinWithdrawalMemo
  executorBridge?: ExecutorBridgeWithdrawalMemo
  executorSwap?: ExecutorSwapWithdrawalMemo
  executorUnwrap?: ExecutorUnwrapWithdrawalMemo
}

export function encodeWithdrawalMemo(memo: BurnMemo): Buffer {
  const entries: Buffer[] = []
  const put = (type: number, value: Buffer) => {
    entries.push(Buffer.from([type, value.length]), value)
  }
  if ("swap" in memo) {
    const { swap } = memo
    put(TYPE_SWAP_ROUTE, Buffer.from([swapRouteForOutput(swap.output)]))
    put(TYPE_SWAP_RECIPIENT, addressBytes(swap.recipient, "recipient"))
    put(TYPE_ESCROW_FACTORY, addressBytes(swap.factory, "factory"))
    put(TYPE_RECOVERY_COMMITMENT, hexBytes(swap.recoveryCommitment, WORD_LEN, "recoveryCommitment"))
    put(TYPE_RELAYER_TIP, uintBytes(swap.relayerTip))
    put(TYPE_ESCROW_NONCE, hexBytes(swap.nonce, WORD_LEN, "nonce"))
    if (swap.daiForGas > 0n) put(TYPE_DAI_FOR_GAS, uintBytes(swap.daiForGas))
    if (swap.minEthForGas > 0n) put(TYPE_MIN_ETH_FOR_GAS, uintBytes(swap.minEthForGas))
  }
  if ("sky" in memo) {
    const { sky } = memo
    if (!isSkyRoute(sky.route))
      throw new Error(`withdrawal memo Sky route is unknown: ${sky.route}`)
    put(TYPE_SKY_ROUTE, Buffer.from([sky.route]))
    put(TYPE_ESCROW_FACTORY, addressBytes(sky.factory, "factory"))
    put(
      TYPE_RECIPIENT_COMMITMENT,
      hexBytes(sky.recipientCommitment, WORD_LEN, "recipientCommitment"),
    )
    put(TYPE_RECOVERY_COMMITMENT, hexBytes(sky.recoveryCommitment, WORD_LEN, "recoveryCommitment"))
    put(TYPE_RELAYER_TIP, uintBytes(sky.relayerTip))
    put(TYPE_ESCROW_NONCE, hexBytes(sky.nonce, WORD_LEN, "nonce"))
  }
  if ("bridge" in memo) {
    const { bridge } = memo
    put(TYPE_BRIDGE_PROVIDER, Buffer.from([BRIDGE_PROVIDERS[bridge.provider]]))
    put(TYPE_BRIDGE_CHAIN, uintBytes(BigInt(bridge.chainId)))
    put(TYPE_BRIDGE_TOKEN, Buffer.from([BRIDGE_TOKENS[bridge.token]]))
    put(TYPE_SWAP_RECIPIENT, addressBytes(bridge.recipient, "recipient"))
    put(TYPE_ESCROW_FACTORY, addressBytes(bridge.factory, "factory"))
    put(TYPE_BRIDGE_FEE, uintBytes(bridge.fee))
    put(TYPE_BRIDGE_MIN_RECEIVED, uintBytes(bridge.minReceived))
    put(
      TYPE_RECOVERY_COMMITMENT,
      hexBytes(bridge.recoveryCommitment, WORD_LEN, "recoveryCommitment"),
    )
    put(TYPE_RELAYER_TIP, uintBytes(bridge.relayerTip))
    put(TYPE_ESCROW_NONCE, hexBytes(bridge.nonce, WORD_LEN, "nonce"))
  }
  if ("vaultMove" in memo) {
    put(TYPE_VAULT_MOVE_NONCE, hexBytes(memo.vaultMove.nonce, WORD_LEN, "vault move nonce"))
  }
  if ("stablecoin" in memo) {
    put(TYPE_STABLECOIN_NONCE, hexBytes(memo.stablecoin.nonce, WORD_LEN, "stablecoin payout nonce"))
  }
  if ("executorBridge" in memo) {
    put(
      TYPE_EXECUTOR_BRIDGE_NONCE,
      hexBytes(memo.executorBridge.nonce, WORD_LEN, "executor bridge-out nonce"),
    )
  }
  if ("executorSwap" in memo) {
    put(
      TYPE_EXECUTOR_SWAP_NONCE,
      hexBytes(memo.executorSwap.nonce, WORD_LEN, "executor swap nonce"),
    )
  }
  if ("executorUnwrap" in memo) {
    put(
      TYPE_EXECUTOR_UNWRAP_NONCE,
      hexBytes(memo.executorUnwrap.nonce, WORD_LEN, "executor unwrap nonce"),
    )
  }
  return Buffer.concat([Buffer.from([VERSION]), ...entries])
}

const NONCE_KINDS = {
  [TYPE_VAULT_MOVE_NONCE]: "vaultMove",
  [TYPE_STABLECOIN_NONCE]: "stablecoin",
  [TYPE_EXECUTOR_BRIDGE_NONCE]: "executorBridge",
  [TYPE_EXECUTOR_SWAP_NONCE]: "executorSwap",
  [TYPE_EXECUTOR_UNWRAP_NONCE]: "executorUnwrap",
} as const

const ESCROW_KIND_TYPES = [TYPE_SWAP_ROUTE, TYPE_SKY_ROUTE, TYPE_BRIDGE_PROVIDER]

export function decodeWithdrawalMemo(memo: Buffer): WithdrawalMemo {
  if (memo[0] !== VERSION) return {}
  const values = new Map<number, Buffer>()
  for (let pos = 1; pos + 2 <= memo.length; ) {
    const type = memo[pos]!
    const end = pos + 2 + memo[pos + 1]!
    if (end > memo.length) break
    if (!values.has(type)) values.set(type, memo.subarray(pos + 2, end))
    pos = end
  }
  const value = (type: number, len?: number) => {
    const bytes = values.get(type)
    return bytes && (len === undefined || bytes.length === len) ? bytes : undefined
  }
  const uint = (type: number) => {
    const bytes = value(type)
    return bytes && bytes.length >= 1 && bytes.length <= WORD_LEN
      ? BigInt(`0x${bytes.toString("hex")}`)
      : undefined
  }
  const route = value(TYPE_SWAP_ROUTE, 1)
  const factory = nonZeroAddress(value(TYPE_ESCROW_FACTORY, ADDRESS_LEN))
  const recoveryCommitment = nonZeroHex(value(TYPE_RECOVERY_COMMITMENT, WORD_LEN))
  const relayerTip = uint(TYPE_RELAYER_TIP)
  const nonceBytes = value(TYPE_ESCROW_NONCE, WORD_LEN)
  const nonce = nonceBytes && (`0x${nonceBytes.toString("hex")}` as Hex)
  const escrow =
    factory && recoveryCommitment && relayerTip !== undefined && nonce
      ? { factory, recoveryCommitment, relayerTip, nonce }
      : undefined
  const skyRoute = value(TYPE_SKY_ROUTE, 1)?.[0]
  const provider = value(TYPE_BRIDGE_PROVIDER, 1)?.[0]
  const nonces = Object.entries(NONCE_KINDS).filter(([type]) => values.has(Number(type)))
  if (nonces.length > 0) {
    const alone = ESCROW_KIND_TYPES.every((type) => !values.has(type)) && nonces.length === 1
    const [type, kind] = nonces[0]!
    const nonce = values.get(Number(type))!
    if (!alone || nonce.length !== WORD_LEN) return {}
    return { [kind]: { nonce: `0x${nonce.toString("hex")}` as Hex } }
  }
  const kinds = [route, skyRoute, provider].filter((kind) => kind !== undefined)
  if (kinds.length !== 1 || !escrow) return {}
  const recipient = nonZeroAddress(value(TYPE_SWAP_RECIPIENT, ADDRESS_LEN))
  if (route) {
    const output = swapOutputForRoute(route[0]!)
    if (!output || !recipient) return {}
    const daiForGas = uint(TYPE_DAI_FOR_GAS) ?? 0n
    const minEthForGas = uint(TYPE_MIN_ETH_FOR_GAS) ?? 0n
    return { swap: { output, recipient, ...escrow, daiForGas, minEthForGas } }
  }
  if (skyRoute !== undefined) {
    const recipientCommitment = nonZeroHex(value(TYPE_RECIPIENT_COMMITMENT, WORD_LEN))
    if (!isSkyRoute(skyRoute) || !recipientCommitment) return {}
    return { sky: { route: skyRoute, recipientCommitment, ...escrow } }
  }
  const bridgeProvider = keyOf(BRIDGE_PROVIDERS, provider)
  const token = keyOf(BRIDGE_TOKENS, value(TYPE_BRIDGE_TOKEN, 1)?.[0])
  const chainId = uint(TYPE_BRIDGE_CHAIN)
  const fee = uint(TYPE_BRIDGE_FEE)
  const minReceived = uint(TYPE_BRIDGE_MIN_RECEIVED)
  if (
    !bridgeProvider ||
    !token ||
    !recipient ||
    !chainId ||
    chainId > BigInt(Number.MAX_SAFE_INTEGER) ||
    fee === undefined ||
    minReceived === undefined
  ) {
    return {}
  }
  return {
    bridge: {
      provider: bridgeProvider,
      chainId: Number(chainId),
      token,
      recipient,
      fee,
      minReceived,
      ...escrow,
    },
  }
}

export function memoDerivesEscrow(memo: EscrowMemo, escrow: Address): boolean {
  const predicted = predictMemoEscrow(memo)
  return predicted !== undefined && isAddressEqual(predicted, escrow)
}

function predictMemoEscrow(memo: EscrowMemo): Address | undefined {
  if ("swap" in memo) {
    const { output, factory, ...args } = memo.swap
    return predictSwapEscrow(factory, {
      layout: "v2",
      args: { ...args, route: swapRouteForOutput(output) },
    })
  }
  if ("sky" in memo) return predictSkyEscrowAddressLocally(memo.sky.factory, memo.sky)
  const { bridge } = memo
  const args = acrossBridgeEscrowArgs(bridge.token, bridge.chainId, {
    ...bridge,
    acrossFee: bridge.fee,
  })
  return args && predictAcrossBridgeEscrowAddressLocally(bridge.factory, args)
}

function keyOf<K extends string>(ids: Record<K, number>, id: number | undefined): K | undefined {
  return (Object.keys(ids) as K[]).find((key) => ids[key] === id)
}

function isSkyRoute(route: number): route is SkyRoute {
  return route === SkyRoute.Stake || route === SkyRoute.Unstake
}

function nonZeroAddress(bytes: Buffer | undefined): Address | undefined {
  if (!bytes) return undefined
  const hex = `0x${bytes.toString("hex")}`
  return hex === ZERO_ADDRESS ? undefined : getAddress(hex)
}

function nonZeroHex(bytes: Buffer | undefined): Hex | undefined {
  return bytes?.some((byte) => byte !== 0) ? `0x${bytes.toString("hex")}` : undefined
}

function addressBytes(address: string, what: string): Buffer {
  if (!isAddress(address)) throw new Error(`withdrawal memo ${what} is not an address: ${address}`)
  return Buffer.from(address.slice(2), "hex")
}

function uintBytes(value: bigint): Buffer {
  if (value < 0n || value >= 1n << 256n)
    throw new Error(`withdrawal memo uint256 out of range: ${value}`)
  const hex = value.toString(16)
  return Buffer.from(hex.length % 2 ? `0${hex}` : hex, "hex")
}

function hexBytes(hex: string, len: number, what: string): Buffer {
  if (!new RegExp(`^0x[0-9a-fA-F]{${len * 2}}$`).test(hex)) {
    throw new Error(`withdrawal memo ${what} must be ${len}-byte 0x-hex: ${hex}`)
  }
  return Buffer.from(hex.slice(2), "hex")
}
