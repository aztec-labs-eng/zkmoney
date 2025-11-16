import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { Fr } from "@aztec/foundation/fields"
import { FunctionCall } from "@aztec/stdlib/abi"
import { FunctionSelector } from "@aztec/stdlib/abi"
import { AztecNode } from "@aztec/stdlib/interfaces/client"
import { FunctionType } from "@aztec/stdlib/abi"
import { BlockHeader } from "@aztec/stdlib/tx"
import { ObsidionAccountWithSecretKey } from "../obsidion/ObsidionAccountWithSecretKey.js"
import { assert } from "ts-essentials"
import { BaseAccount } from "@aztec/aztec.js/account"
import { NodeInfo } from "@aztec/stdlib/contract"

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
  account: ObsidionAccountWithSecretKey,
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
  const result = await account.simulatePublicCalls([call])
  return result
}

export async function createTxFromPublicCalls(
  { info, blockHeader }: { info: NodeInfo; blockHeader: BlockHeader },
  calls: FunctionCall[],
) {
  const { Tx, HashedValues } = await import("@aztec/stdlib/tx")
  const { getVKTreeRoot } = await import("@aztec/noir-protocol-circuits-types/vk-tree")
  const { PublicCallRequest } = await import("@aztec/stdlib/kernel")
  const { ClientIvcProof } = await import("@aztec/stdlib/proofs")
  const { Gas, GasFees, GasSettings } = await import("@aztec/stdlib/gas")
  const { TxConstantData, TxContext } = await import("@aztec/stdlib/tx")
  const { makeTuple } = await import("@aztec/foundation/array")
  const {
    PrivateKernelTailCircuitPublicInputs,
    PartialPrivateTailPublicInputsForPublic,
    PrivateToPublicAccumulatedData,
  } = await import("@aztec/stdlib/kernel")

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
  const revertibleAccumulatedData = new PrivateToPublicAccumulatedData(
    emptyRad.noteHashes,
    emptyRad.nullifiers,
    emptyRad.l2ToL1Msgs,
    emptyRad.privateLogs,
    emptyRad.contractClassLogsHashes,
    publicCallRequests,
  )
  const forPublic = new PartialPrivateTailPublicInputsForPublic(
    PrivateToPublicAccumulatedData.empty(),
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
    // protocolContractTreeRoot,
    Fr.zero(),
  )

  const privateKernelTailCircuitPublicInputs = new PrivateKernelTailCircuitPublicInputs(
    constants,
    /*gasUsed=*/ new Gas(0, 0),
    /*feePayer=*/ AztecAddress.zero(),
    /*includeByTimestamp=*/ 0n,
    forPublic,
  )

  return Tx.create({
    data: privateKernelTailCircuitPublicInputs,
    clientIvcProof: ClientIvcProof.empty(),
    contractClassLogFields: [],
    publicFunctionCalldata: allHashedValues,
  })
}
