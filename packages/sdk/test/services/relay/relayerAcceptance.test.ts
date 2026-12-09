/**
 * A quote against the rule by which aztec-relay's relayer decides to run a request. The rule is the relayer's
 * (`#execute` and `#covers` in `vendor/aztec-relay/yarn-project/relayer/src/relayer.ts`), restated here with the
 * relayer's own payment arithmetic from `@aztec-relay/relay-lib`: a quote that fails it is a request that no
 * relayer runs.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { feeAssetToEth, gasPayment } from "@aztec-relay/relay-lib"
import { RELAY_SPONSORED_FUNCTIONS } from "@obsidion/l1-contracts/relay_sponsored_functions.js"
import {
  quoteRelay,
  RELAY_GAS_LIMITS,
  type RelayOperationKind,
} from "../../../src/services/relay/relayQuote.js"

const GWEI = 10n ** 9n
const AZTEC = 10n ** 18n
const ETH_PER_FEE_ASSET_PRECISION = 10n ** 12n

/** `CALL_GAS_BUFFER` of `RelayExecutor.sol`: a call runs only with its limit, a 63rd of it and this much gas left. */
const EXECUTOR_CALL_GAS_BUFFER = 10_000n
/** `CLAIM_GAS_ALLOWANCE` of the relayer: what it sets aside for its claim on the vault. */
const RELAYER_CLAIM_GAS_ALLOWANCE = 175_000n
/** A transaction's base cost. */
const TX_BASE_GAS = 21_000n
/** A non-zero byte of calldata. */
const CALLDATA_GAS_PER_BYTE = 16n
/**
 * The executor's own gas in `executeBatch` of one call: the request's id and the hash of its arguments, the rollup's
 * price read, the batch's new slot and two events.
 */
const EXECUTOR_GAS = 40_000n

interface L1 {
  baseFee: bigint
  /** The priority fee the relayer bids: `estimateFeesPerGas` of its L1 node. */
  priorityFee: bigint
  /** `getEthPerFeeAsset` of the rollup. */
  ethPerFeeAsset: bigint
}

/**
 * The gas estimate of the relayer's `executeBatch` of one call. The executor refuses to start a call without the
 * call's whole limit, so the estimate is at least the limit, whatever the call uses.
 */
function executeBatchGasEstimate(
  request: { gasLimit: bigint },
  call: { calldataBytes: number; gasUsed: bigint },
): bigint {
  const before = TX_BASE_GAS + CALLDATA_GAS_PER_BYTE * BigInt(call.calldataBytes)
  const reserved = (request.gasLimit * 64n) / 63n + EXECUTOR_CALL_GAS_BUFFER
  const spent = call.gasUsed + EXECUTOR_GAS
  return before + (reserved > spent ? reserved : spent)
}

/** Whether the relayer runs the request before its proof: its payout covers the gas it counts, at the fee it bids. */
function relayerRuns(
  request: { gasLimit: bigint; maxAztecPerGas: bigint; relayTip: bigint },
  call: { calldataBytes: number; gasUsed: bigint },
  l1: L1,
): boolean {
  const gas = executeBatchGasEstimate(request, call) + RELAYER_CLAIM_GAS_ALLOWANCE
  const cost = gas * (l1.baseFee + l1.priorityFee)
  const payment =
    gasPayment(request as never, call.gasUsed, l1.baseFee, l1.ethPerFeeAsset) + request.relayTip
  return feeAssetToEth(payment, l1.ethPerFeeAsset) >= cost
}

/** What `readRelayPricing` reads from an L1 in the state `l1`. */
const pricingOf = (l1: L1) => {
  const inAztec = (wei: bigint) => (wei * ETH_PER_FEE_ASSET_PRECISION) / l1.ethPerFeeAsset + 1n
  return {
    aztecPerGas: inAztec(l1.baseFee),
    priorityAztecPerGas: inAztec(l1.priorityFee),
    l1Timestamp: 1_800_000_000n,
  }
}

/** A sponsor whose caps bind no quote. */
const OPEN_SPONSOR = {
  maxGasLimit: 10_000_000n,
  tipCaps: { maxRelayTip: 10n ** 30n, maxLatencyTip: 0n },
}

const KINDS = Object.keys(RELAY_GAS_LIMITS) as RelayOperationKind[]
const BASE_FEES = [GWEI / 100n, GWEI / 2n, 3n * GWEI, 20n * GWEI, 150n * GWEI, 1_000n * GWEI]
const PRIORITY_FEES = [0n, GWEI / 100n, GWEI, 3n * GWEI]
/** One AZTEC in ETH, with the rollup's precision: a cheap and a dear AZTEC. */
const AZTEC_PRICES = [2n * 10n ** 6n, 2n * 10n ** 7n, 10n ** 9n]
/** The calldata of a plain call, and of the largest a relay request carries. */
const CALLDATA_SIZES = [68, 1_500, 60_000]

const states = BASE_FEES.flatMap((baseFee) =>
  PRIORITY_FEES.flatMap((priorityFee) =>
    AZTEC_PRICES.map((ethPerFeeAsset) => ({ baseFee, priorityFee, ethPerFeeAsset })),
  ),
)

describe("a relay quote against the relayer's rule", () => {
  it.each(KINDS)(
    "a %s runs at once at every base fee, however little of its limit the call uses",
    (kind) => {
      for (const l1 of states) {
        for (const calldataBytes of CALLDATA_SIZES) {
          const quote = quoteRelay(kind, pricingOf(l1), OPEN_SPONSOR, {
            calldataBytes,
            salt: Fr.ZERO,
          })
          // A call that uses nothing is the dearest for the relayer, and one that uses its limit the cheapest.
          for (const gasUsed of [0n, quote.gasLimit / 3n, quote.gasLimit]) {
            expect(
              relayerRuns(quote, { calldataBytes, gasUsed }, l1),
              `${kind} with ${calldataBytes} bytes using ${gasUsed} gas at ${JSON.stringify(
                l1,
                (_, v) => (typeof v === "bigint" ? v.toString() : v),
              )}`,
            ).toBe(true)
          }
        }
      }
    },
  )

  it.each(KINDS)(
    "a %s still runs when the base fee rises by a quarter and the relayer doubles its priority fee",
    (kind) => {
      for (const l1 of states) {
        const quote = quoteRelay(kind, pricingOf(l1), OPEN_SPONSOR, {
          calldataBytes: 1_500,
          salt: Fr.ZERO,
        })
        const later = {
          ...l1,
          baseFee: (l1.baseFee * 125n) / 100n,
          priorityFee: 2n * l1.priorityFee,
        }
        // A call uses a third of its limit or more: a withdrawal measures two thirds of its own.
        const gasUsed = quote.gasLimit / 3n
        expect(relayerRuns(quote, { calldataBytes: 1_500, gasUsed }, later)).toBe(true)
      }
    },
  )

  it("stays unrun when the sponsor's cap lowers the tip below the relayer's cost", () => {
    const l1 = { baseFee: 20n * GWEI, priorityFee: GWEI, ethPerFeeAsset: 2n * 10n ** 7n }
    const quote = quoteRelay(
      "withdrawal",
      pricingOf(l1),
      { ...OPEN_SPONSOR, tipCaps: { maxRelayTip: 10n * AZTEC, maxLatencyTip: 0n } },
      { calldataBytes: 68, salt: Fr.ZERO },
    )

    expect(quote.relayTip).toBe(10n * AZTEC)
    expect(relayerRuns(quote, { calldataBytes: 68, gasUsed: 167_000n }, l1)).toBe(false)
  })
})

describe("the gas limits a quote asks for", () => {
  const limitOf = (target: string, name: string) =>
    RELAY_SPONSORED_FUNCTIONS.filter(
      (fn) => fn.target === target && fn.signature.startsWith(`${name}(`),
    ).map((fn) => fn.gasLimit)

  // The sponsor's limit for the function a kind calls bounds its quote, so a lower one would cut the kind short.
  it.each([
    ["depositSweep", "depositSubsidy", "sweepForSubsidy"],
    ["depositSweep", "depositSubsidy", "deployAndSweepForSubsidy"],
    ["depositSweep", "intentDepositSubsidy", "deployAndSweepForSubsidy"],
    ["registrationSweep", "intentDepositSubsidy", "deployAndSweepForSubsidy"],
    ["addPasskeySweep", "intentDepositSubsidy", "deployAndSweepForSubsidy"],
    ["recordUpdate", "entryPoint", "handleOps"],
    ["migration", "migrationSourcePortal", "refundFrozenNotes"],
    ["withdrawal", "exitAdapter", "withdraw4"],
    ["withdrawalSwap", "exitAdapter", "withdraw4"],
    ["withdrawalMultiStep", "exitAdapter", "withdraw32"],
    ["withdrawalLarge", "exitAdapter", "withdraw128"],
  ] as const)("a %s fits the limit a sponsor lists for %s.%s", (kind, target, name) => {
    const limits = limitOf(target, name)
    expect(limits.length).toBeGreaterThan(0)
    for (const limit of limits) expect(RELAY_GAS_LIMITS[kind]).toBeLessThanOrEqual(limit)
  })

  it("asks for a plain withdrawal's gas, not the swapped payout's that withdraw4 is sponsored for", () => {
    expect(RELAY_GAS_LIMITS.withdrawal).toBe(250_000n)
    expect(RELAY_GAS_LIMITS.withdrawalSwap).toBe(650_000n)
  })
})
