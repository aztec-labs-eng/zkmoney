import {
  AztecAddress,
  ContractArtifact,
  Fr,
  FunctionCall,
  FunctionSelector,
  NodeInfo,
  Tx,
  HashedValues,
} from "@aztec/aztec.js"
import { FunctionType } from "@aztec/stdlib/abi"
import { BlockHeader, TxConstantData, TxContext } from "@aztec/stdlib/tx"
import {
  PublicCallRequest,
  PrivateKernelTailCircuitPublicInputs,
  PartialPrivateTailPublicInputsForPublic,
  PrivateToPublicAccumulatedData,
} from "@aztec/stdlib/kernel"
import { ClientIvcProof } from "@aztec/stdlib/proofs"
import { Gas, GasFees, GasSettings } from "@aztec/stdlib/gas"
import { makeTuple } from "@aztec/foundation/array"
import { protocolContractTreeRoot } from "@aztec/protocol-contracts"
import { ObsidionAccountWalletWithKey } from "../obsidion/ObsidionAccountWalletWithKey.js"
import { assert } from "ts-essentials"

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
  account: ObsidionAccountWalletWithKey,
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
  // All imports are now static at the top of the file for React Native compatibility
  // Dynamic imports cause "unknown module" errors in Metro bundler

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
    // getVKTreeRoot(), // can't be Fr.zero()?
    Fr.ZERO,
    protocolContractTreeRoot,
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
