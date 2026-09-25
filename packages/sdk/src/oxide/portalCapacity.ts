/**
 * The portal's shared deposit capacity (`Caps.sol`), read through its public getters. Every value comes from one L1
 * block, so capacity, ceiling and refill rate always describe the same chain state.
 */
import {
  BaseError,
  ContractFunctionZeroDataError,
  erc20Abi,
  type Address,
  type PublicClient,
} from "viem"
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import { TX_AMOUNT_CAP } from "@oxide/oxide-lib/oxide_constants.gen.js"

export interface PortalCapacitySnapshot {
  /** The chain the RPC reported, not the one the caller expected. */
  chainId: number
  portal: Address
  /** The portal's `UNDERLYING`, checked against the token the caller named. */
  token: Address
  decimals: number
  blockNumber: bigint
  /** Seconds. */
  blockTimestamp: bigint
  /** `RATE()`: token base units added per second. */
  rateAtomicPerSecond: bigint
  /** `GLOBAL_LIMIT()`: the most the bucket can hold. */
  globalLimitAtomic: bigint
  /** `getCurrentAvailable()` at `blockNumber`. */
  availableAtomic: bigint
}

export type PortalCapacityUnsupportedReason = "token-mismatch" | "no-capacity-getters"

/** The portal cannot report capacity for this token. Retrying does not help. */
export class PortalCapacityUnsupportedError extends Error {
  constructor(readonly reason: PortalCapacityUnsupportedReason, message: string) {
    super(message)
    this.name = "PortalCapacityUnsupportedError"
  }
}

/** Read the portal's capacity at the latest block. RPC failures reject with the RPC error. */
export async function readPortalCapacity(
  client: PublicClient,
  target: { portal: Address; token: Address },
): Promise<PortalCapacitySnapshot> {
  const block = await client.getBlock({ blockTag: "latest" })
  const blockNumber = block.number
  const at = { address: target.portal, abi: OxidePortalAbi, blockNumber } as const
  let reads
  try {
    reads = await Promise.all([
      client.getChainId(),
      client.readContract({ ...at, functionName: "UNDERLYING" }),
      client.readContract({ ...at, functionName: "RATE" }),
      client.readContract({ ...at, functionName: "GLOBAL_LIMIT" }),
      client.readContract({ ...at, functionName: "getCurrentAvailable" }),
      client.readContract({
        address: target.token,
        abi: erc20Abi,
        functionName: "decimals",
        blockNumber,
      }),
    ])
  } catch (err) {
    if (err instanceof BaseError && err.walk((e) => e instanceof ContractFunctionZeroDataError)) {
      throw new PortalCapacityUnsupportedError(
        "no-capacity-getters",
        `portal ${target.portal} returned no data for a capacity getter at block ${blockNumber}`,
      )
    }
    throw err
  }
  const [chainId, underlying, rate, globalLimit, available, decimals] = reads
  if (underlying.toLowerCase() !== target.token.toLowerCase()) {
    throw new PortalCapacityUnsupportedError(
      "token-mismatch",
      `portal ${target.portal} settles in ${underlying}, not ${target.token}`,
    )
  }
  return {
    chainId,
    portal: target.portal,
    token: underlying,
    decimals,
    blockNumber,
    blockTimestamp: block.timestamp,
    rateAtomicPerSecond: rate,
    globalLimitAtomic: globalLimit,
    availableAtomic: available,
  }
}

/**
 * The per-operation cap. `TX_AMOUNT_CAP` is a compile-time constant with no public getter, so the wallet knows only
 * the value its vendored Oxide source was generated with. It is not a read of the deployed portal.
 */
export interface OperationCapFact {
  status: "unverified"
  /** Settlement-token base units. */
  sourceAtomic: bigint
}

export const SOURCE_OPERATION_CAP: OperationCapFact = Object.freeze({
  status: "unverified",
  sourceAtomic: TX_AMOUNT_CAP,
})
