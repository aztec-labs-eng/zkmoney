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

export function claimFpcRefuelMaxFee(maxFeesPerGas: GasFees): bigint {
  const { gasLimits, teardownGasLimits } = claimFpcRefuelFee(maxFeesPerGas).gasSettings
  return gasLimits.add(teardownGasLimits).computeFee(maxFeesPerGas).toBigInt()
}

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
