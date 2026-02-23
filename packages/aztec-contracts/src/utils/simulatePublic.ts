import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { Fr } from "@aztec/aztec.js/fields"
import { FunctionCall } from "@aztec/stdlib/abi"
import { FunctionSelector } from "@aztec/stdlib/abi"
import { NodeInfo } from "@aztec/aztec.js/node"
import { FunctionType } from "@aztec/stdlib/abi"
import { BlockHeader } from "@aztec/stdlib/tx"
import { ChonkProof } from "@aztec/stdlib/proofs"
import { assert } from "ts-essentials"
import { PrivateToPublicAccumulatedData } from "@aztec/stdlib/kernel"
import { HashedValues } from "@aztec/stdlib/tx"
import { makeTuple } from "@aztec/foundation/array"
import { PublicCallRequest } from "@aztec/stdlib/kernel"
import { PartialPrivateTailPublicInputsForPublic } from "@aztec/stdlib/kernel"
import { TxConstantData } from "@aztec/stdlib/tx"
import { TxContext } from "@aztec/stdlib/tx"
import { GasSettings } from "@aztec/stdlib/gas"
import { GasFees } from "@aztec/stdlib/gas"
import { Gas } from "@aztec/stdlib/gas"
import { Tx } from "@aztec/stdlib/tx"
import { PrivateKernelTailCircuitPublicInputs } from "@aztec/stdlib/kernel"
import { getVKTreeRoot } from "@aztec/noir-protocol-circuits-types/vk-tree"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { getSponsoredFPCAddress } from "../fee/sponsored_fpc.js"

/**
 * Extracts the method name from a function signature
 * e.g. "balance_of_public((Field))" -> "balance_of_public"
 */
export function extractMethodName(functionSignature: string): string {
  const match = functionSignature.match(/^([^(]+)/)
  if (!match || !match[1]) {
    throw new Error(`Invalid function signature: ${functionSignature}`)
  }
  return match[1]
}

export async function simulatePublicCall(
  wallet: ObsidionWallet,
  artifact: ContractArtifact,
  functionSignature: string,
  contractAddress: AztecAddress,
  args: Fr[],
): Promise<Fr[][]> {
  const method = extractMethodName(functionSignature)
  const artifactDestructure = {
    ...artifact.functions.find((f) => f.name === method)!,
    contractName: artifact.name,
  }
  const selector = await FunctionSelector.fromSignature(functionSignature)
  const call: FunctionCall = {
    name: artifactDestructure.name,
    to: contractAddress,
    selector: selector,
    type: FunctionType.PUBLIC,
    hideMsgSender: false,
    isStatic: true,
    args: [...args],
    returnTypes: artifactDestructure.returnTypes,
  }
  const result = await wallet.simulatePublicCalls([call])
  return result
}

export async function createTxFromPublicCalls(
  { info, blockHeader }: { info: NodeInfo; blockHeader: BlockHeader },
  calls: FunctionCall[],
) {
  const emptyRad = PrivateToPublicAccumulatedData.empty()
  assert(
    calls.length <= emptyRad.publicCallRequests.length,
    `tried to simulate too many public calls: ${calls.length}`,
  )
  const allHashedValues = await Promise.all(
    calls.map(async (call) => HashedValues.fromCalldata([call.selector.toField(), ...call.args])),
  )
  const publicCallRequests = makeTuple(emptyRad.publicCallRequests.length, (i) => {
    const call = calls[i]
    if (!call) {
      return PublicCallRequest.empty()
    }
    return new PublicCallRequest(
      AztecAddress.zero(),
      call.to,
      call.isStatic,
      allHashedValues[i]!.hash,
    )
  })
  const nullifier = Fr.random()
  // include the nullifier as index 0 in the nullifiers array, rest are empty
  const nullifiers = makeTuple(emptyRad.nullifiers.length, (i) => {
    return i === 0 ? nullifier : Fr.zero()
  })
  const revertibleAccumulatedData = new PrivateToPublicAccumulatedData(
    emptyRad.noteHashes,
    emptyRad.nullifiers,
    emptyRad.l2ToL1Msgs,
    emptyRad.privateLogs,
    emptyRad.contractClassLogsHashes,
    publicCallRequests,
  )

  const nonRevertibleAccumulatedData = new PrivateToPublicAccumulatedData(
    emptyRad.noteHashes,
    nullifiers,
    emptyRad.l2ToL1Msgs,
    emptyRad.privateLogs,
    emptyRad.contractClassLogsHashes,
    publicCallRequests,
  )

  const forPublic = new PartialPrivateTailPublicInputsForPublic(
    nonRevertibleAccumulatedData,
    revertibleAccumulatedData,
    PublicCallRequest.empty(),
  )

  const constants = new TxConstantData(
    blockHeader,
    new TxContext(
      info.l1ChainId,
      info.rollupVersion,
      GasSettings.default({
        maxFeesPerGas: GasFees.from({
          feePerDaGas: Fr.MODULUS - 1n,
          feePerL2Gas: Fr.MODULUS - 1n,
        }),
      }),
    ),
    getVKTreeRoot(), // can't be Fr.zero()?
    Fr.zero(),
  )

  const privateKernelTailCircuitPublicInputs = new PrivateKernelTailCircuitPublicInputs(
    constants,
    /*gasUsed=*/ new Gas(0, 0),
    // /*feePayer=*/ AztecAddress.zero(),
    await getSponsoredFPCAddress(),
    /*includeByTimestamp=*/ 0n,
    forPublic,
  )

  return Tx.create({
    data: privateKernelTailCircuitPublicInputs,
    chonkProof: ChonkProof.empty(),
    contractClassLogFields: [],
    publicFunctionCalldata: allHashedValues,
  })
}
