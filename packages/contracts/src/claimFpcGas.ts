/**
 * The gas one ClaimFPC `refuel` declares, read out of the compiled artifact. The contract exports
 * it as the `#[abi(fpc_refuel_gas)]` global (claim_fpc/src/main.nr), so clients declare what the
 * circuit checks.
 */
import ClaimFPCContractArtifactJson from "./artifacts/target/claim_fpc/claim_fpc-ClaimFPC.json" with { type: "json" }

export interface ClaimFpcTxGas {
  daGas: number
  l2Gas: number
}

const FPC_REFUEL_GAS_TAG = "fpc_refuel_gas"

interface AbiIntegerValue {
  kind: string
  value: string
}

interface AbiStructValue {
  kind: string
  fields: { name: string; value: AbiIntegerValue }[]
}

/** Each entry is `{ name: "<CONST_NAME>", value: <struct> }`. */
interface AbiGlobalEntry {
  name: string
  value: AbiStructValue
}

function integerField(struct: AbiStructValue, name: string): number {
  const field = struct.fields?.find((f) => f.name === name)
  if (field?.value?.kind !== "integer") {
    throw new Error(
      `ClaimFPC artifact global "${FPC_REFUEL_GAS_TAG}" has no integer field "${name}": ` +
        "pin the contract again (pnpm --filter @obsidion/contracts pin:contracts claim_fpc)",
    )
  }
  return Number(BigInt(`0x${field.value.value}`))
}

let cachedRefuel: ClaimFpcTxGas | undefined

/** The most gas one `refuel` tx may declare. */
export function claimFpcRefuelGas(): ClaimFpcTxGas {
  if (cachedRefuel) return cachedRefuel
  const outputs = (
    ClaimFPCContractArtifactJson as unknown as {
      outputs?: { globals?: Record<string, AbiGlobalEntry[]> }
    }
  ).outputs
  const global = outputs?.globals?.[FPC_REFUEL_GAS_TAG]?.[0]?.value
  if (!global) {
    throw new Error(
      `ClaimFPC artifact exports no "${FPC_REFUEL_GAS_TAG}" global: ` +
        "pin the contract again (pnpm --filter @obsidion/contracts pin:contracts claim_fpc)",
    )
  }
  cachedRefuel = { daGas: integerField(global, "da_gas"), l2Gas: integerField(global, "l2_gas") }
  return cachedRefuel
}
