/**
 * ClaimFPC deterministic instantiation, and the fee declaration of a `refuel` tx.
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

/** The most gas a `refuel` may declare: the contract's `REFUEL_GAS`. A literal, so the wallet's
 *  boot bundle needs no ClaimFPC artifact. */
export const CLAIM_FPC_REFUEL_GAS = { daGas: 224, l2Gas: 659123 } as const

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

/** The `fee` of a `refuel` send: `CLAIM_FPC_REFUEL_GAS` as its limits, at `maxFeesPerGas`. */
export function claimFpcRefuelFee(maxFeesPerGas: GasFees): {
  gasSettings: { gasLimits: Gas; teardownGasLimits: Gas; maxFeesPerGas: GasFees }
} {
  return {
    gasSettings: {
      gasLimits: new Gas(CLAIM_FPC_REFUEL_GAS.daGas, CLAIM_FPC_REFUEL_GAS.l2Gas),
      teardownGasLimits: Gas.empty(),
      maxFeesPerGas,
    },
  }
}

/** The most a `refuel` send at `maxFeesPerGas` can pay. The contract refuses a refuel that claims
 *  less than this. */
export function claimFpcRefuelMaxFee(maxFeesPerGas: GasFees): bigint {
  const { gasLimits } = claimFpcRefuelFee(maxFeesPerGas).gasSettings
  return gasLimits.computeFee(maxFeesPerGas).toBigInt()
}

/**
 * The fee-per-gas that the `refuel` of a deposit of `amount` declares: what an unsponsored tx
 * declares now, `FEE_MULTIPLIER` x `baseFees`. Undefined while the deposit cannot pay for a refuel
 * at that price, so the claim waits for cheaper blocks.
 */
export function claimFpcRefuelFees(amount: bigint, baseFees: GasFees): GasFees | undefined {
  const market = baseFees.mul(FEE_MULTIPLIER)
  return amount >= claimFpcRefuelMaxFee(market) ? market : undefined
}
