/**
 * How the wallet shows a dapp's contract call to the user: the function is named from the
 * contract's registered artifact, never from a label the dapp sends, and the arguments are decoded
 * with that artifact's ABI. The raw fields stay beside the decoded values.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import {
  type ContractArtifact,
  countArgumentsSize,
  decodeEachFromAbi,
  findFunctionAbiBySelector,
  type FunctionSelector,
} from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"

import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"

/** A call or an authorization as the approval screen shows it. */
export interface DescribedCall {
  contract: string
  /** The artifact's name, when the wallet knows the contract's class. */
  contractName?: string
  selector: string
  /** The function whose selector matches, from the artifact; never the dapp's label. */
  functionName?: string
  /** Each argument, decoded by the artifact's ABI when known, else the raw fields. */
  args: { name: string; value: string }[]
  /** The exact fields the call or authorization carries: decoding can hide some (an Option's
   *  unused value, a bool's encoding), so the approval shows these too. */
  fields: string[]
}

/** A decoded ABI value as text, with every nested field: bigints, addresses, arrays, structs. */
function show(v: unknown): string {
  if (typeof v === "bigint") return v.toString()
  if (Array.isArray(v)) return `[${v.map(show).join(", ")}]`
  if (v && typeof v === "object") {
    if ((v as object).toString !== Object.prototype.toString) return String(v)
    return `{ ${Object.entries(v)
      .map(([k, x]) => `${k}: ${show(x)}`)
      .join(", ")} }`
  }
  return JSON.stringify(v)
}

/**
 * The artifact of the class the contract runs now. The node reports the current class (after any
 * upgrade); the PXE's store has the artifact only if the class was registered.
 */
async function artifactOf(
  wallet: ObsidionWallet,
  address: AztecAddress,
): Promise<ContractArtifact | undefined> {
  const instance = await wallet.node.getContract(address)
  if (!instance) return undefined
  return wallet.pxe.getContractArtifact(instance.currentContractClassId)
}

/** Names a call by the selector that runs, and decodes its arguments with the artifact's ABI. */
export async function describeCall(
  wallet: ObsidionWallet,
  to: AztecAddress,
  selector: FunctionSelector,
  args: Fr[],
): Promise<DescribedCall> {
  const artifact = await artifactOf(wallet, to).catch(() => undefined)
  const fn = artifact ? await findFunctionAbiBySelector(artifact, selector) : undefined
  let decoded: { name: string; value: string }[] | undefined
  // Only a decoding that consumes exactly the signed fields may stand for them.
  if (fn && countArgumentsSize(fn) === args.length) {
    try {
      const values = decodeEachFromAbi(
        fn.parameters.map((p) => p.type),
        args,
      )
      decoded = fn.parameters.map((p, i) => ({ name: p.name, value: show(values[i]) }))
    } catch {
      decoded = undefined
    }
  }
  return {
    contract: to.toString(),
    contractName: artifact?.name,
    selector: selector.toString(),
    functionName: fn?.name,
    args: decoded ?? args.map((a, i) => ({ name: `field ${i}`, value: a.toString() })),
    fields: args.map((a) => a.toString()),
  }
}
