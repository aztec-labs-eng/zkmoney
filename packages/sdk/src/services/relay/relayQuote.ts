import { Fr } from "@aztec-labs/aztec.js/fields"
import { RollupAbi } from "@aztec-foundation/l1-artifacts"
import {
  MAX_RELAY_CALLDATA_BYTES,
  type RelayL1Operation,
  type RelayQuote,
} from "@obsidion/app-client/relay_calls.js"
import type { Address, PublicClient } from "viem"

/** The L1 calls the wallet relays, by what they do. Each has a gas limit and a lifetime. */
export type RelayOperationKind =
  | "depositSweep"
  | "registrationSweep"
  | "addPasskeySweep"
  | "recordUpdate"
  | "migration"
  | "withdrawal"
  | "withdrawalSwap"
  | "withdrawalMultiStep"
  | "withdrawalLarge"

/**
 * The gas limit a request of each kind asks for, before the sponsor's own limit for the L1 function bounds it. The
 * allowance pays for the whole limit and gets nothing back, so a limit is a measured ceiling plus headroom, no more.
 *
 * - A sweep: the ceiling the deposit subsidy prices the SIPA's factory at (`DEPOSIT_SWEEP_GAS_CEILING`,
 *   `REGISTRATION_SWEEP_GAS_CEILING`), plus its deploy allowance, its largest swap hop and the subsidy's own frame.
 * - An add-passkey sweep has no subsidy ceiling. Its limit covers a P-256 check in Solidity, the key write and the
 *   routed fee.
 * - A record update: `USER_OP_VERIFICATION_GAS` and `RECORD_UPDATE_CALL_GAS` of the user operation, plus the
 *   EntryPoint's own frame.
 * - A migration: the largest `migrationGasCeiling` of `MigrationSubsidy`, a frozen notes refund.
 * - A withdrawal through the `RelayWithdrawalAdapter`, by what its executor does:
 *   - `withdrawal`: the plain executor, or the stablecoin executor paying DAI. `withdraw4` measures 167k.
 *   - `withdrawalSwap`: the stablecoin executor swapping to USDC or USDT, with a gas share of ETH. The limit is the
 *     USDT route's and the gas share's ceilings of `StablecoinWithdrawalSubsidy`, plus the adapter's frame.
 *   - `withdrawalMultiStep`: a `MultiStepExecutor` payload in `withdraw32`. Twelve transfers measure 480k.
 *   - `withdrawalLarge`: a payload that needs `withdraw128`, which measures up to 1.8M.
 */
export const RELAY_GAS_LIMITS: Readonly<Record<RelayOperationKind, bigint>> = {
  depositSweep: 550_000n,
  registrationSweep: 1_150_000n,
  addPasskeySweep: 800_000n,
  recordUpdate: 1_150_000n,
  migration: 3_400_000n,
  withdrawal: 250_000n,
  withdrawalSwap: 650_000n,
  withdrawalMultiStep: 800_000n,
  withdrawalLarge: 2_500_000n,
}

/**
 * How long a relayer may run a relayed withdrawal. The allowance gets a request that never ran back only after its
 * deadline and the vault's claim window, so the lifetime is half of the longest one.
 */
const WITHDRAWAL_RELAY_TTL_SECONDS = 12n * 3600n

/** How long a relayer may run a request of each kind, in seconds. */
export const RELAY_TTL_SECONDS: Readonly<Record<RelayOperationKind, bigint>> = {
  // A sweep reverts until its SIPA is funded, and a relayer tries it again until the deadline.
  depositSweep: 23n * 3600n,
  registrationSweep: 23n * 3600n,
  addPasskeySweep: 23n * 3600n,
  // These run at once. A request that still reverts after an hour is one that the chain moved past.
  recordUpdate: 3600n,
  migration: 3600n,
  // A withdrawal cannot run before the proof of its burn's epoch, which can take hours when provers are slow.
  withdrawal: WITHDRAWAL_RELAY_TTL_SECONDS,
  withdrawalSwap: WITHDRAWAL_RELAY_TTL_SECONDS,
  withdrawalMultiStep: WITHDRAWAL_RELAY_TTL_SECONDS,
  withdrawalLarge: WITHDRAWAL_RELAY_TTL_SECONDS,
}

/**
 * The longest lifetime a quote gives. The ledger rejects a deadline more than a day after the anchor block of the L2
 * tx, and that block can trail the L1 block the quote was read at.
 */
export const MAX_RELAY_TTL_SECONDS = 23n * 3600n

/** `maxAztecPerGas` over the price at the current base fee, in percent: the base fee can double before the deadline. */
export const RELAY_GAS_PRICE_HEADROOM_PERCENT = 200n

/**
 * The gas the relay tip pays for at the current price. The vault pays a relayer for the gas the executor measures
 * around the call, at the base fee. The tip pays for the rest of what aztec-relay's relayer counts as its cost, and
 * the relayer leaves a request unrun while the payout is below that cost:
 *
 * - the claim on the vault, for which it sets aside 175k gas (`CLAIM_GAS_ALLOWANCE`);
 * - the batch frame of its transaction around the call, about 65k gas;
 * - the gas of the request's limit that the call does not use: the relayer counts the gas it must supply, the limit
 *   plus a 63rd, not the gas the call burns;
 * - its priority fee on all of that gas.
 *
 * So a request runs at once only when its gas limit is close to what its call uses. A sponsor keeps it close by
 * listing a tight limit for each L1 function, which bounds the limit a quote asks for.
 */
export const RELAY_TIP_GAS = 400_000n

/** `getEthPerFeeAsset` gives the price of one AZTEC in ETH with this precision. */
const ETH_PER_FEE_ASSET_PRECISION = 10n ** 12n

/** The sponsor's caps on a request's tips. */
export interface RelayTipCaps {
  maxRelayTip: bigint
  maxLatencyTip: bigint
}

/**
 * What a request offers the first prover of its checkpoint, so that a call that waits for a proof runs sooner. The
 * prover gets `tip` when its proof lands within `ttlSeconds` of the L1 block the quote was read at.
 */
export interface RelayLatencyOffer {
  /** AZTEC. The quote lowers it to the sponsor's `max_latency_tip`. */
  tip: bigint
  ttlSeconds: bigint
}

/** What L1 charges now: the inputs of every quote of one batch. */
export interface RelayPricing {
  /** AZTEC per unit of L1 gas at the base fee of the latest block, rounded up. */
  aztecPerGas: bigint
  /** The timestamp of that block. */
  l1Timestamp: bigint
}

/** Reads {@link RelayPricing} from the latest L1 block and the rollup's AZTEC price. */
export async function readRelayPricing(
  l1Client: PublicClient,
  rollup: Address,
): Promise<RelayPricing> {
  const [block, ethPerFeeAsset] = await Promise.all([
    l1Client.getBlock(),
    l1Client.readContract({ address: rollup, abi: RollupAbi, functionName: "getEthPerFeeAsset" }),
  ])
  if (block.baseFeePerGas == null) throw new Error("The L1 block has no base fee")
  if (ethPerFeeAsset <= 0n) throw new Error("The rollup reports no AZTEC price")
  return {
    aztecPerGas: (block.baseFeePerGas * ETH_PER_FEE_ASSET_PRECISION) / ethPerFeeAsset + 1n,
    l1Timestamp: block.timestamp,
  }
}

/** The sponsor pays for no call of this L1 function: its admin set no gas limit for the target and selector. */
export class RelayNotSponsoredError extends Error {
  constructor(readonly target: string, readonly selector: number) {
    super(
      `The relay sponsor pays for no call of 0x${selector
        .toString(16)
        .padStart(8, "0")} on ${target}`,
    )
    this.name = "RelayNotSponsoredError"
  }
}

const min = (a: bigint, b: bigint) => (a < b ? a : b)

/**
 * The quote of one request of `kind`.
 *
 * - `gasLimit`: {@link RELAY_GAS_LIMITS}, or the sponsor's limit for the function when that is lower.
 * - `maxAztecPerGas`: the current price with {@link RELAY_GAS_PRICE_HEADROOM_PERCENT}.
 * - `relayTip`: {@link RELAY_TIP_GAS} at the current price, or the sponsor's cap when that is lower.
 * - `deadline`: {@link RELAY_TTL_SECONDS} after the L1 block of `pricing`.
 * - `latencyTip` and `latencyDeadline`: zero without `latency`, since only a call that waits for a proof has use for
 *   a tip. With it, the tip is `latency.tip`, or the sponsor's cap when that is lower, and the deadline is
 *   `latency.ttlSeconds` after the L1 block of `pricing`. A tip that the cap lowers to zero offers nothing.
 *
 * `maxGasLimit` is the sponsor's `get_max_gas_limit` for the call's target and selector. `ttlSeconds` and `salt`
 * replace the defaults.
 */
/** What replaces a quote's defaults. */
export interface RelayQuoteOptions {
  ttlSeconds?: bigint
  salt?: Fr
  latency?: RelayLatencyOffer
}

export function quoteRelay(
  kind: RelayOperationKind,
  pricing: RelayPricing,
  sponsor: { maxGasLimit: bigint; tipCaps: RelayTipCaps },
  opts: RelayQuoteOptions = {},
): RelayQuote {
  if (sponsor.maxGasLimit <= 0n) throw new Error("The relay sponsor set no gas limit for the call")
  const ttl = opts.ttlSeconds ?? RELAY_TTL_SECONDS[kind]
  if (ttl <= 0n || ttl > MAX_RELAY_TTL_SECONDS) {
    throw new Error(`A relay request lives at most ${MAX_RELAY_TTL_SECONDS} seconds (got ${ttl})`)
  }
  const latencyTip = opts.latency ? min(opts.latency.tip, sponsor.tipCaps.maxLatencyTip) : 0n
  if (latencyTip < 0n) throw new Error("A latency tip is not negative")
  // The sponsor refuses a tip whose deadline is after the request's: the vault refunds only after both.
  if (latencyTip > 0n && (opts.latency!.ttlSeconds <= 0n || opts.latency!.ttlSeconds > ttl)) {
    throw new Error(
      `A latency tip is due within the request's ${ttl} seconds (got ${opts.latency!.ttlSeconds})`,
    )
  }
  return {
    gasLimit: min(RELAY_GAS_LIMITS[kind], sponsor.maxGasLimit),
    maxAztecPerGas: (pricing.aztecPerGas * RELAY_GAS_PRICE_HEADROOM_PERCENT + 99n) / 100n,
    relayTip: min(RELAY_TIP_GAS * pricing.aztecPerGas, sponsor.tipCaps.maxRelayTip),
    deadline: pricing.l1Timestamp + ttl,
    latencyTip,
    latencyDeadline: latencyTip > 0n ? pricing.l1Timestamp + opts.latency!.ttlSeconds : 0n,
    salt: opts.salt ?? Fr.random(),
  }
}

/** The target and selector the sponsor lists a gas limit under. */
export function relayFunctionOf(operation: Pick<RelayL1Operation, "target" | "calldata">): {
  target: RelayL1Operation["target"]
  selector: number
} {
  if (operation.calldata.length < 4 || operation.calldata.length > MAX_RELAY_CALLDATA_BYTES) {
    throw new Error(
      `A relayed L1 call is 4 to ${MAX_RELAY_CALLDATA_BYTES} bytes (got ${operation.calldata.length})`,
    )
  }
  return { target: operation.target, selector: operation.calldata.readUInt32BE(0) }
}
