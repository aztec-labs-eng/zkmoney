import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { TxReceipt } from "@aztec/stdlib/tx"
import type { StealthSweepResult } from "@obsidion/l1-bridge"

/**
 * Result of the full L1→L2 bridging flow
 */
export interface BridgeResult {
  /** L1 sweep result */
  sweep: StealthSweepResult
  /** L2 claim transaction receipt */
  claimReceipt: TxReceipt
  /** L2 recipient address */
  recipient: AztecAddress
  /** Amount bridged */
  amount: bigint
}

/**
 * User registration data for bridge relayer
 */
export interface UserRegistration {
  /** Aztec recipient address */
  recipient: AztecAddress
  /** L1 deposit EOA address */
  depositEOA: `0x${string}`
  /** EOA derivation index */
  derivationIndex: bigint
}

/**
 * Deposit event detected by the relayer
 */
export interface DepositEvent {
  /** L1 deposit EOA that received tokens */
  depositEOA: `0x${string}`
  /** Token address */
  token: `0x${string}`
  /** Amount deposited */
  amount: bigint
  /** L1 transaction hash */
  txHash: `0x${string}`
}
