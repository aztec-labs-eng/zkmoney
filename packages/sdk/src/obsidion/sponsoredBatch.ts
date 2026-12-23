/** What the wallet reads off a batch the ClaimFPC sponsors. */
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { Wallet } from "@aztec-labs/aztec.js/wallet"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import { Gas, type GasFees } from "@aztec-labs/stdlib/gas"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { claimFpcBatchTerms } from "../feePaymentMethod/claimFpc/claimSponsoredCall.js"

/** The ClaimFPC functions a sponsored batch enters through. */
const ENTRYPOINTS: readonly string[] = ["sponsor", "subscribe"]

/** The `sponsor` or `subscribe` call of a batch its fee payer sponsors, when `payload` is one. */
export function sponsorEntrypoint(payload: ExecutionPayload): FunctionCall | undefined {
  const fpcAddress = payload.feePayer
  if (!fpcAddress) return undefined
  return payload.calls.find((call) => call.to.equals(fpcAddress) && ENTRYPOINTS.includes(call.name))
}

/** The whole allowance of the rail a sponsored batch rides. */
async function railAllowance(wallet: Wallet, entrypoint: FunctionCall): Promise<bigint> {
  const { railId, user } = claimFpcBatchTerms(entrypoint)
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
  const fpc = Contract.at(entrypoint.to, artifact, wallet)
  const { result } = await fpc.methods.get_config!().simulate({ from: user })
  return BigInt(result.rails[railId].allowance)
}

/** What the batch's allowance can pay now. A `subscribe` opens a full one, and a `sponsor` pays
 *  from the user's note. */
async function spendableAllowance(wallet: Wallet, entrypoint: FunctionCall): Promise<bigint> {
  if (entrypoint.name === "subscribe") return railAllowance(wallet, entrypoint)
  const { railId, user } = claimFpcBatchTerms(entrypoint)
  const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
  const fpc = Contract.at(entrypoint.to, artifact, wallet)
  const { result } = await fpc.methods.get_allowance!(user, railId).simulate({ from: user })
  return BigInt(result)
}

/**
 * The most the fee limit of a sponsored batch can be: what its allowance can pay now, less the
 * batch's own charge.
 */
export async function sponsoredFeeBudget(
  wallet: Wallet,
  entrypoint: FunctionCall,
): Promise<bigint> {
  const { charge } = claimFpcBatchTerms(entrypoint)
  const spendable = await spendableAllowance(wallet, entrypoint)
  return spendable > charge ? spendable - charge : 0n
}

/** Whether `err` or one of its causes is a simulation that ran out of its declared gas. */
export function isOutOfGas(err: unknown): boolean {
  for (let cause = err, depth = 0; cause != null && depth < 5; depth++) {
    if (/out of gas/i.test(cause instanceof Error ? cause.message : String(cause))) return true
    cause = cause instanceof Error ? cause.cause : undefined
  }
  return false
}

/**
 * The ClaimFPC's refusal of a batch that ran out of the gas its allowance pays for, in the words of
 * `spend` in claim_fpc/src/allowance.nr. The contract makes it itself once the batch declares its
 * real gas, which a batch that cannot be simulated never does.
 */
export async function allowanceShortfall(
  wallet: Wallet,
  entrypoint: FunctionCall,
  cause: unknown,
): Promise<Error> {
  const [spendable, allowance] = await Promise.all([
    spendableAllowance(wallet, entrypoint),
    railAllowance(wallet, entrypoint),
  ])
  const refusal =
    spendable >= allowance
      ? "cost above the allowance: the batch needs more gas than the rail's allowance pays for"
      : "allowance exhausted: the batch needs more gas than what is left of the allowance pays for"
  return new Error(refusal, { cause })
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
