/** What the wallet reads off a batch the ClaimFPC sponsors. */
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { Wallet } from "@aztec-labs/aztec.js/wallet"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import { Gas, type GasFees } from "@aztec-labs/stdlib/gas"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import type { SponsorshipRefusalCode } from "@obsidion/core/errors"
import { claimFpcBatchTerms } from "../feePaymentMethod/claimFpc/claimSponsoredCall.js"

/** The ClaimFPC functions a sponsored batch enters through. */
const ENTRYPOINTS: readonly string[] = ["sponsor", "subscribe"]

/** The `sponsor` or `subscribe` call of a batch its fee payer sponsors, when `payload` is one. */
export function sponsorEntrypoint(payload: ExecutionPayload): FunctionCall | undefined {
  const fpcAddress = payload.feePayer
  if (!fpcAddress) return undefined
  return payload.calls.find((call) => call.to.equals(fpcAddress) && ENTRYPOINTS.includes(call.name))
}

/** What bounds the L2 fee of a sponsored batch, in AZTEC base units. */
interface BatchFunds {
  /** What its allowance can pay now. A `subscribe` opens a full one, and a `sponsor` pays from the
   *  user's note. */
  spendable: bigint
  /** The rail's whole allowance. */
  allowance: bigint
  /** The rail's cap on the L2 fee of one batch. */
  maxL2Fee: bigint
}

async function batchFunds(wallet: Wallet, entrypoint: FunctionCall): Promise<BatchFunds> {
  const { railId, user } = claimFpcBatchTerms(entrypoint)
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
  const { methods } = Contract.at(entrypoint.to, artifact, wallet)
  const [config, left] = await Promise.all([
    methods.get_config!().simulate({ from: user }),
    entrypoint.name === "subscribe"
      ? undefined
      : methods.get_allowance!(user, railId).simulate({ from: user }),
  ])
  const rail = config.result.rails[railId]
  const allowance = BigInt(rail.allowance)
  return {
    spendable: left ? BigInt(left.result) : allowance,
    allowance,
    maxL2Fee: BigInt(rail.max_l2_fee),
  }
}

/** What `funds` leave for the fee of a batch that charges `charge`, before the rail's fee cap. */
const leftForFee = ({ spendable }: BatchFunds, charge: bigint): bigint =>
  spendable > charge ? spendable - charge : 0n

/**
 * The most the fee limit of a sponsored batch can be: what its allowance can pay now, less the
 * batch's own charge, up to the rail's cap on the fee.
 */
export async function sponsoredFeeBudget(
  wallet: Wallet,
  entrypoint: FunctionCall,
): Promise<bigint> {
  const { charge } = claimFpcBatchTerms(entrypoint)
  const funds = await batchFunds(wallet, entrypoint)
  const left = leftForFee(funds, charge)
  return left < funds.maxL2Fee ? left : funds.maxL2Fee
}

/** Whether `err` or one of its causes is a simulation that ran out of its declared gas. */
export function isOutOfGas(err: unknown): boolean {
  for (let cause = err, depth = 0; cause != null && depth < 5; depth++) {
    if (/out of gas/i.test(cause instanceof Error ? cause.message : String(cause))) return true
    cause = cause instanceof Error ? cause.cause : undefined
  }
  return false
}

/** A batch that ran out of the gas its rail pays for, with the ClaimFPC's refusal of it. */
export class SponsorShortfallError extends Error {
  constructor(readonly refusal: SponsorshipRefusalCode, message: string, cause: unknown) {
    super(message, { cause })
    this.name = "SponsorShortfallError"
  }
}

/**
 * The ClaimFPC's refusal of a batch that ran out of the gas `sponsoredFeeBudget` pays for, in the
 * words of `_pay` in claim_fpc/src/main.nr and `spend` in claim_fpc/src/allowance.nr. The contract
 * makes it itself once the batch declares its real gas, which a batch that cannot be simulated never
 * does.
 */
export async function allowanceShortfall(
  wallet: Wallet,
  entrypoint: FunctionCall,
  cause: unknown,
): Promise<SponsorShortfallError> {
  const { charge } = claimFpcBatchTerms(entrypoint)
  const funds = await batchFunds(wallet, entrypoint)
  return new SponsorShortfallError(...shortfallRefusal(funds, charge), cause)
}

/** The refusal's code, and its words for a log. */
function shortfallRefusal(funds: BatchFunds, charge: bigint): [SponsorshipRefusalCode, string] {
  if (leftForFee(funds, charge) > funds.maxL2Fee) {
    return [
      "sponsorship.feesTooHigh",
      "L2 fee above the cap: the batch needs more gas than the rail's fee cap pays for",
    ]
  }
  return funds.spendable >= funds.allowance
    ? [
        "sponsorship.feesTooHigh",
        "cost above the allowance: the batch needs more gas than the rail's allowance pays for",
      ]
    : [
        "sponsorship.allowanceExhausted",
        "allowance exhausted: the batch needs more gas than what is left of the allowance pays for",
      ]
}

/**
 * The most gas `budget` pays for at `maxFeesPerGas`: `txLimits` when it pays for a whole tx, and
 * the same share of both dimensions otherwise.
 *
 * The ClaimFPC takes a batch's fee limit, its declared gas at its declared fee per gas, from the
 * user's allowance. A simulation that declared more gas than the allowance pays for would be
 * refused, whatever the batch really uses. The share follows the node's limits and not the batch's
 * own mix of gas, so a batch with a public call can run out a little before its allowance does.
 */
export function affordableGas(budget: bigint, maxFeesPerGas: GasFees, txLimits: Gas): Gas {
  const whole =
    BigInt(txLimits.daGas) * maxFeesPerGas.feePerDaGas +
    BigInt(txLimits.l2Gas) * maxFeesPerGas.feePerL2Gas
  if (whole <= budget) return txLimits
  const share = (limit: number) => Number((BigInt(limit) * budget) / whole)
  return new Gas(share(txLimits.daGas), share(txLimits.l2Gas))
}
