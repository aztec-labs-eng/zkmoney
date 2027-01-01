import { type Address, isAddressEqual } from "viem"

import {
  MAINNET_CHAIN_ID,
  MAINNET_DAI,
  MAINNET_USDC,
  MAINNET_USDT,
  MAINNET_WETH,
  NATIVE_ETH,
} from "./deposit_tokens.js"
import { RELAY_GAS_LIMITS } from "./relay_gas_limits.js"

/** The mainnet tokens with a measured sweep that `deposit_tokens.ts` does not name. */
export const MAINNET_SUSDS: Address = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"
export const MAINNET_STEAKUSDC: Address = "0xbeef088055857739C12CD3765F20b7679Def0f51"

type MeasuredToken = "DAI" | "USDC" | "USDT" | "SUSDS" | "STEAKUSDC" | "WETH" | "ETH"

const MEASURED_TOKENS: readonly (readonly [Address, MeasuredToken])[] = [
  [MAINNET_DAI.toString() as Address, "DAI"],
  [MAINNET_USDC.toString() as Address, "USDC"],
  [MAINNET_USDT.toString() as Address, "USDT"],
  [MAINNET_SUSDS, "SUSDS"],
  [MAINNET_STEAKUSDC, "STEAKUSDC"],
  [MAINNET_WETH.toString() as Address, "WETH"],
  [NATIVE_ETH.toString() as Address, "ETH"],
]

const measuredToken = (token: Address): MeasuredToken | undefined =>
  MEASURED_TOKENS.find(([address]) => isAddressEqual(address, token))?.[1]

/**
 * The gas limit of a relayed deposit sweep. A token without a measurement takes the cap of the
 * sweep's target on mainnet. On any other chain it takes DAI's limit: the only token a deposit
 * address takes there is the Portal's own, which sweeps as DAI does.
 */
export function depositSweepGasLimit(params: {
  chainId: bigint
  token: Address
  /** Whether the deposit address has code. */
  deployed: boolean
  /** Whether the sweep is the factory's `deployAndSweep`, and not a Multicall3 batch. */
  deployAndSweep: boolean
}): bigint {
  const flow = params.deployAndSweep ? "DEPOSIT_SWEEP" : "OLD_FACTORY_SWEEP"
  const measured =
    measuredToken(params.token) ?? (params.chainId === MAINNET_CHAIN_ID ? undefined : "DAI")
  return measured === undefined
    ? RELAY_GAS_LIMITS[`${flow}_CAP`]
    : RELAY_GAS_LIMITS[`${flow}_${measured}_${params.deployed ? "LATER" : "FIRST"}`]
}

/**
 * The 32-byte words of key metadata in the measured registrations: one key of 32 bytes, then keys
 * of 128 and 223.
 */
const ONE_PASSKEY_METADATA_WORDS = 1
const LONGEST_METADATA_WORDS = 4 + 7

type SwapToken = "DAI" | "USDC" | "USDT"

/**
 * The token of a measured registration or passkey add: the sweep's own on mainnet, and DAI on other
 * chains.
 */
function swapToken(chainId: bigint, token: Address): SwapToken | undefined {
  if (chainId !== MAINNET_CHAIN_ID) {
    return "DAI"
  }
  const measured = measuredToken(token)
  return measured === "DAI" || measured === "USDC" || measured === "USDT" ? measured : undefined
}

/**
 * The gas limit of a relayed registration, which installs a key per entry of `keyMetadataBytes`.
 * Each word of key metadata fills a storage slot, so a registration takes the limit of the smallest
 * measured one that holds as many keys and words, and the cap of its target above the largest. An
 * unmeasured token takes the cap too.
 */
export function registrationGasLimit(params: {
  chainId: bigint
  token: Address
  /** The length of the metadata of each key the registration installs. */
  keyMetadataBytes: readonly number[]
}): bigint {
  const token = swapToken(params.chainId, params.token)
  const keys = params.keyMetadataBytes.length
  const words = params.keyMetadataBytes.reduce((sum, bytes) => sum + Math.ceil(bytes / 32), 0)
  if (token === undefined || keys > 2 || words > LONGEST_METADATA_WORDS) {
    return RELAY_GAS_LIMITS.REGISTRATION_CAP
  }
  return keys > 1 || words > ONE_PASSKEY_METADATA_WORDS
    ? RELAY_GAS_LIMITS.REGISTRATION_LONGEST_METADATA
    : RELAY_GAS_LIMITS[`REGISTRATION_${token}`]
}

/**
 * The gas limit of a relayed passkey add. The measured adds install the longest metadata a backup
 * passkey has, so the token alone decides. An unmeasured token takes the cap of the add's target.
 */
export function addPasskeyGasLimit(params: { chainId: bigint; token: Address }): bigint {
  const token = swapToken(params.chainId, params.token)
  return token === undefined
    ? RELAY_GAS_LIMITS.ADD_PASSKEY_CAP
    : RELAY_GAS_LIMITS[`ADD_PASSKEY_${token}`]
}

/**
 * The releases with a measured gas limit, by what the payload of a burn on the `MultiStepExecutor`
 * builds.
 */
export type MeasuredRelease =
  | "DAI"
  | "USDC"
  | "USDT"
  | "DAI_WITH_GAS"
  | "USDC_WITH_GAS"
  | "USDT_WITH_GAS"
  | "ETH_FROM_DAI"
  | "ETH_FROM_WETH"
  | "SAVINGS_ENTRY"
  | "SAVINGS_EXIT"
  | "STEAKUSDC_ENTRY"
  | "STEAKUSDC_EXIT"
  | "SWAP_SUSDS_TO_STEAKUSDC"
  | "SWAP_STEAKUSDC_TO_SUSDS"
  | "BRIDGE_OUT_USDC"
  | "BRIDGE_OUT_USDT"

/** What a withdrawal of DAI pays out: `coin`, over Across when `bridged`, with ETH for gas beside it. */
export interface DaiPayout {
  coin: "DAI" | "USDC" | "USDT" | "ETH"
  withGas?: boolean
  bridged?: boolean
}

/** The measured release of a mainnet DAI burn that pays out `payout`. */
export function daiPayoutRelease({ coin, withGas, bridged }: DaiPayout): MeasuredRelease {
  if (coin === "ETH") return "ETH_FROM_DAI"
  if (bridged && coin !== "DAI") return `BRIDGE_OUT_${coin}`
  return withGas ? `${coin}_WITH_GAS` : coin
}

/**
 * The gas limit of a relayed release. A release without a measurement takes the cap of its target.
 */
export function withdrawalGasLimit(release: MeasuredRelease | undefined): bigint {
  return release === undefined
    ? RELAY_GAS_LIMITS.WITHDRAWAL_CAP
    : RELAY_GAS_LIMITS[`WITHDRAWAL_${release}`]
}

/**
 * The measured release of a burn that pays out `token` as it is. On mainnet that is DAI's alone. On
 * any other chain the only token burned is the Portal's own, which pays out as DAI does.
 */
export function plainPayoutRelease(params: {
  chainId: bigint
  token: Address
}): MeasuredRelease | undefined {
  return params.chainId !== MAINNET_CHAIN_ID || measuredToken(params.token) === "DAI"
    ? "DAI"
    : undefined
}
