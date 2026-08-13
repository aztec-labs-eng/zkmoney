/**
 * ClaimFPC deterministic instantiation + the `refuel` tx's fee declaration.
 *
 * The address must be computable before the oxide L1 side exists (their skim pool deposits to it),
 * so the deploy is universal (zero deployer), the salt is a fixed versioned constant, and the only
 * constructor arg is the configure-password hash. Same (artifact, salt, hash) → same address on
 * every network.
 */
import { Fr } from "@aztec/aztec.js/fields"
import { Gas } from "@aztec/stdlib/gas"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import {
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec/stdlib/contract"
import { claimFpcRefuelGas } from "@obsidion/contracts"

/** Versioned deploy salt ("claim_fpc_v1"). Bump the version to move the address — a config change
 * still means a new instance, it just gets there via the salt instead of the constructor args. */
export const CLAIM_FPC_SALT = new Fr(0x636c61696d5f6670635f7631n)

/** TS mirror of the circuit's `password_hash_of`: the `str<31>` packed as one big-endian field
 * (FieldCompressedString), poseidon2-hashed. ASCII-only, at most 31 chars. */
export async function claimFpcPasswordHash(password: string): Promise<Fr> {
  const bytes = new TextEncoder().encode(password)
  if (bytes.length > 31) {
    throw new Error(`ClaimFPC password must be at most 31 bytes, got ${bytes.length}`)
  }
  const padded = new Uint8Array(31)
  padded.set(bytes)
  const hex = Array.from(padded, (b) => b.toString(16).padStart(2, "0")).join("")
  return await poseidon2Hash([new Fr(BigInt(`0x${hex}`))])
}

/** The counterfactual ClaimFPC instance: fixed salt, universal deploy (no deployer in the address
 * preimage), password hash as the only initializer arg. */
export async function getClaimFpcInstance(
  artifact: ContractArtifact,
  passwordHash: Fr,
  salt: Fr = CLAIM_FPC_SALT,
): Promise<ContractInstanceWithAddress> {
  return await getContractInstanceFromInstantiationParams(artifact, {
    salt,
    constructorArgs: [passwordHash],
  })
}

/**
 * The `fee` for a `refuel` send: the contract's own `REFUEL_OVERHEAD_GAS` declared exactly as the
 * limits, mirroring `claimFpcSponsoredFee` — the circuit bounds declared gas x fee-per-gas, so the
 * declaration must be the inventory, and the wallet's priced fee-per-gas is the only variable.
 */
export function claimFpcRefuelFee(): { gasSettings: { gasLimits: Gas; teardownGasLimits: Gas } } {
  const gas = claimFpcRefuelGas()
  return {
    gasSettings: {
      gasLimits: new Gas(gas.daGas, gas.l2Gas),
      teardownGasLimits: Gas.empty(),
    },
  }
}
