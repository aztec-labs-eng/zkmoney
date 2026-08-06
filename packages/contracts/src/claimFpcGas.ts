/**
 * ClaimFPC's entrypoint-overhead gas, read out of its compiled artifact.
 *
 * The contract declares it as an `#[abi(fpc_gas)]` global (claim_fpc/src/main.nr) and charges it
 * once per sponsored batch, so it is the contract's number, not a deploy input. Reading it here is
 * what lets the deploy config derive per-call marginals against exactly what the circuit charges.
 */
import ClaimFPCContractArtifactJson from "./artifacts/target/claim_fpc/claim_fpc-ClaimFPC.json" with { type: "json" }

export interface ClaimFpcOverheadGas {
  daGas: number
  l2Gas: number
}

const FPC_GAS_TAG = "fpc_gas"

interface AbiIntegerValue {
  kind: string
  value: string
}

interface AbiStructValue {
  kind: string
  fields: { name: string; value: AbiIntegerValue }[]
}

function integerField(struct: AbiStructValue, name: string): number {
  const field = struct.fields?.find((f) => f.name === name)
  if (field?.value?.kind !== "integer") {
    throw new Error(
      `ClaimFPC artifact global "${FPC_GAS_TAG}" has no integer field "${name}" — ` +
        "rebuild the contracts (pnpm build-contracts -c claim_fpc)",
    )
  }
  return Number(BigInt(`0x${field.value.value}`))
}

let cached: ClaimFpcOverheadGas | undefined

/** The gas ClaimFPC charges every sponsored batch before any whitelisted call. */
export function claimFpcOverheadGas(): ClaimFpcOverheadGas {
  if (!cached) {
    const outputs = (
      ClaimFPCContractArtifactJson as unknown as {
        outputs?: { globals?: Record<string, AbiStructValue[]> }
      }
    ).outputs
    const global = outputs?.globals?.[FPC_GAS_TAG]?.[0]
    if (!global) {
      throw new Error(
        `ClaimFPC artifact exports no "${FPC_GAS_TAG}" global — the artifact predates ` +
          "CLAIM_FPC_OVERHEAD_GAS; rebuild it with pnpm build-contracts -c claim_fpc",
      )
    }
    cached = { daGas: integerField(global, "da_gas"), l2Gas: integerField(global, "l2_gas") }
  }
  return cached
}
