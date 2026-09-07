import { pad, toHex, type Address, type Hex } from "viem"
import { swapRouteForOutput, type SwapEscrowArgs } from "@obsidion/sdk"
import type { WithdrawalRecord } from "./types"

/** Nonces at or above this are the random ones older records carry, not indices. */
const SWAP_NONCE_INDEX_LIMIT = 1n << 32n

export function encodeSwapNonceIndex(index: bigint): Hex {
  if (index < 0n || index >= SWAP_NONCE_INDEX_LIMIT) {
    throw new Error(`encodeSwapNonceIndex: index out of range: ${index}`)
  }
  return pad(toHex(index), { size: 32 })
}

export function decodeSwapNonceIndex(nonce: Hex): bigint | undefined {
  const index = BigInt(nonce)
  return index < SWAP_NONCE_INDEX_LIMIT ? index : undefined
}

type SwapEscrowFields = Pick<
  WithdrawalRecord,
  | "recipient"
  | "swapOutput"
  | "swapEscrow"
  | "swapEscrowFactory"
  | "swapNonce"
  | "swapRecoveryAddress"
  | "swapRelayerTip"
>

/** Everything a self-run swap or a recovery targets: the factory, the escrow, and the args its address commits to. */
export interface SwapEscrowTarget {
  factory: Address
  escrow: Address
  args: SwapEscrowArgs
}

/**
 * Rebuild the escrow args a swap record's burn committed to. Undefined for a direct withdrawal and
 * for a swap record missing any committed value — notably one written before escrows carried a
 * recovery address, which nothing can recover.
 */
export function swapEscrowTarget(record: SwapEscrowFields): SwapEscrowTarget | undefined {
  if (
    !record.swapOutput ||
    !record.swapEscrow ||
    !record.swapEscrowFactory ||
    !record.swapNonce ||
    !record.swapRecoveryAddress ||
    record.swapRelayerTip === undefined
  ) {
    return undefined
  }
  return {
    factory: record.swapEscrowFactory,
    escrow: record.swapEscrow,
    args: {
      route: swapRouteForOutput(record.swapOutput),
      recipient: record.recipient,
      recoveryAddress: record.swapRecoveryAddress,
      relayerTip: BigInt(record.swapRelayerTip),
      nonce: record.swapNonce,
    },
  }
}
