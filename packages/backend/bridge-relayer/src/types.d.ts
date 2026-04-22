import type { AztecAddress } from "@aztec/stdlib/aztec-address";
import type { TxReceipt } from "@aztec/stdlib/tx";
import type { StealthSweepResult } from "@obsidion/l1-bridge";
import type { Address, Hex } from "viem";
/**
 * Result of the full L1→L2 bridging flow
 */
export interface BridgeResult {
    /** L1 sweep result */
    sweep: StealthSweepResult;
    /**
     * L2 claim transaction receipt. Undefined when the L2 claim was skipped
     * because the L1→L2 message was already nullified by a prior successful
     * claim — see `claimAlreadyNullified` below.
     */
    claimReceipt?: TxReceipt;
    /**
     * True when the recovery path detected that the L2 claim was already
     * processed in a previous attempt (the L1→L2 message has been nullified).
     * The deposit is fully complete on both chains; no claim tx was sent in
     * this run. Callers should treat this as a successful job, not a failure.
     */
    claimAlreadyNullified?: boolean;
    /** L2 recipient address */
    recipient: AztecAddress;
    /** Amount bridged */
    amount: bigint;
}
/**
 * User registration data for bridge relayer
 */
export interface UserRegistration {
    /** Aztec recipient address */
    recipient: AztecAddress;
    /** L1 deposit EOA address */
    depositEOA: Address;
    /** EOA derivation index */
    derivationIndex: bigint;
}
/**
 * Deposit event detected by the relayer
 */
export interface DepositEvent {
    /** L1 deposit EOA that received tokens */
    depositEOA: Address;
    /** Token address */
    token: Address;
    /** Amount deposited */
    amount: bigint;
    /** L1 transaction hash */
    txHash: Hex;
}
//# sourceMappingURL=types.d.ts.map