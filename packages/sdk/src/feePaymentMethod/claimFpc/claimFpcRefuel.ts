/**
 * ClaimFPC deterministic instantiation + the `refuel` tx's fee declaration.
 *
 * The address must be computable before the oxide L1 side exists (their skim pool deposits to it),
 * so the deploy is universal (zero deployer), the salt is a pinned versioned constant per network,
 * and the only constructor arg is the configure-password hash. Same (artifact, salt, hash) → same
 * address on every network.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Gas, GasFees } from "@aztec-labs/stdlib/gas"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import {
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import { FEE_MULTIPLIER } from "@obsidion/core/constants"
import { CLAIM_FPC_GAS_TABLE } from "./gas/claimFpcGasTable.js"
import type { claimFpcSponsoredFee } from "./gas/claimFpcBatchGas.js"

/** TS mirror of the circuit's `password_hash_of`: the `str<31>` packed as one big-endian field
 * (FieldCompressedString), poseidon2-hashed. ASCII-only. */
export async function claimFpcPasswordHash(password: string): Promise<Fr> {
  const bytes = new TextEncoder().encode(password)
  if (bytes.length === 0) {
    throw new Error("ClaimFPC password must not be empty")
  }
  if (bytes.length > 31) {
    throw new Error(`ClaimFPC password must be at most 31 bytes, got ${bytes.length}`)
  }
  const padded = new Uint8Array(31)
  padded.set(bytes)
  const hex = Array.from(padded, (b) => b.toString(16).padStart(2, "0")).join("")
  return await poseidon2Hash([new Fr(BigInt(`0x${hex}`))])
}

/** The counterfactual ClaimFPC instance at the given salt: universal deploy (no deployer in the address
 * preimage), password hash as the only initializer arg. The salt is oxide's — they seed it and publish it
 * beside the address their FPCFunder deposits to. */
export async function getClaimFpcInstance(
  artifact: ContractArtifact,
  passwordHash: Fr,
  salt: Fr,
): Promise<ContractInstanceWithAddress> {
  return await getContractInstanceFromInstantiationParams(artifact, {
    salt,
    constructorArgs: [passwordHash],
  })
}

/**
 * The `fee` for a `refuel` send: the contract's own `REFUEL_OVERHEAD_GAS` declared exactly as the
 * limits, mirroring `claimFpcSponsoredFee` — the circuit bounds declared gas x fee-per-gas, so the
 * declaration must be the budget, at the fee-per-gas the claimed deposit sets (`claimFpcRefuelFees`).
 *
 * refuel is a fixed shape, so its measured table entry is that global to the gas; the inventory
 * test pins the two equal. Reading the table keeps the ClaimFPC artifact out of the wallet's boot
 * bundle.
 */
export function claimFpcRefuelFee(maxFeesPerGas: GasFees): ReturnType<typeof claimFpcSponsoredFee> {
  const gas = CLAIM_FPC_GAS_TABLE["refuel"]
  if (!gas) {
    throw new Error(
      "the measured gas table has no refuel entry; re-run the sdk fpc suites with CLAIMFPC_GAS_REPORT=1",
    )
  }
  return {
    gasSettings: {
      gasLimits: new Gas(gas.daGas, gas.l2Gas),
      teardownGasLimits: Gas.empty(),
      maxFeesPerGas,
    },
  }
}

/**
 * The most a `refuel` send can pay, as the contract's `_assert_fee_within_max` counts it: its
 * declared gas and teardown gas, both DA and L2, at its max fees. `refuel` caps the fee at the
 * deposit it claims, so a send can never claim a deposit smaller than this.
 */
export function claimFpcRefuelMaxFee(maxFeesPerGas: GasFees): bigint {
  const { gasLimits, teardownGasLimits } = claimFpcRefuelFee(maxFeesPerGas).gasSettings
  return gasLimits.add(teardownGasLimits).computeFee(maxFeesPerGas).toBigInt()
}

/**
 * The fee-per-gas the `refuel` that claims a deposit of `amount` declares, or undefined while the
 * claim isn't worth sending.
 *
 * `refuel` caps its fee at its overhead at the FPC's fee-per-gas (`fpcFees`) and at the deposit. So
 * the send declares the FPC's fee-per-gas when the deposit covers that, as it always did, and
 * otherwise the most the deposit can pay, the same in both dimensions. A tx pays the base fee, not
 * what it declares.
 *
 * A claim is worth sending when what it declares covers the fee an unsponsored tx declares now,
 * `FEE_MULTIPLIER` x `baseFees`, or the FPC's fee-per-gas where that is lower. A deposit that covers
 * the FPC's fee-per-gas is always worth it, whatever the base fee.
 */
export function claimFpcRefuelFees(
  amount: bigint,
  fpcFees: GasFees,
  baseFees: GasFees,
): GasFees | undefined {
  if (amount >= claimFpcRefuelMaxFee(fpcFees)) return fpcFees
  const { gasLimits, teardownGasLimits } = claimFpcRefuelFee(fpcFees).gasSettings
  const gas = gasLimits.add(teardownGasLimits)
  const perGas = amount / BigInt(gas.daGas + gas.l2Gas)
  const market = GasFees.min(baseFees.mul(FEE_MULTIPLIER), fpcFees)
  if (perGas < market.feePerDaGas || perGas < market.feePerL2Gas) return undefined
  return GasFees.min(new GasFees(perGas, perGas), fpcFees)
}
