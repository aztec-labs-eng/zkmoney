/**
 * Gas constants for ObsidionFPC sponsored transactions.
 *
 * Operators compute sponsored gas limits as:
 *
 *   gasLimits      = calibrate.gasLimits + FPC_SPONSOR_ZK_OVERHEAD
 *   teardownLimits = FPC_TEARDOWN
 *
 * The overhead depends on whether the sponsored function has an enqueued
 * public call:
 *
 *   - Sponsored function is private-only -> use the `*_PRIVATE` overhead.
 *   - Sponsored function has a public call -> use the `*_PUBLIC` overhead.
 *
 * `calibrateObsidionFPC` measures the sponsored function gas under the
 * exact same call path it takes at runtime (top-of-stack FPC entrypoint,
 * `msg_sender == FPC`, with authwit consumption when applicable),
 * so `calibrate + FPC_SPONSOR_ZK_OVERHEAD` lands on the exact runtime gas.
 *
 * The public/private overheads differ because when the sponsored function
 * enqueues a public call, the tx shifts into the public-pricing regime and
 * the FPC's own private side effects (nullifiers from sponsor_call_zk
 * bookkeeping) get charged at AVM rates.
 *
 * Measurements live in `test/fpc/fpcOverhead.test.ts`, which pins these
 * values against a real deployment.
 */

/** Sponsor ZK overhead on L2 gas when the sponsored fn has a public call */
export const FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PUBLIC = 0

/** Sponsor ZK overhead on DA gas when the sponsored fn has a public call */
export const FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PUBLIC = 0

/** Sponsor ZK overhead on L2 gas when the sponsored fn is private-only */
export const FPC_SPONSOR_ZK_OVERHEAD_L2_GAS_PRIVATE = 0

/** Sponsor ZK overhead on DA gas when the sponsored fn is private-only */
export const FPC_SPONSOR_ZK_OVERHEAD_DA_GAS_PRIVATE = 0

/** FPC teardown L2 gas */
export const FPC_TEARDOWN_L2_GAS = 0

/** FPC teardown DA gas */
export const FPC_TEARDOWN_DA_GAS = 0
