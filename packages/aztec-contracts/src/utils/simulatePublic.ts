import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact, FunctionCall, FunctionSelector, FunctionType } from "@aztec/stdlib/abi"
import { MAX_INCLUDE_BY_TIMESTAMP_DURATION } from "@aztec/constants"
import { Fr } from "@aztec/aztec.js/fields"
import { NodeInfo } from "@aztec/aztec.js/node"
import { Gas, GasFees, GasSettings } from "@aztec/stdlib/gas"
import {
  PartialPrivateTailPublicInputsForPublic,
  PrivateKernelTailCircuitPublicInputs,
  PrivateToPublicAccumulatedDataBuilder,
  PublicCallRequest,
} from "@aztec/stdlib/kernel"
import { getVKTreeRoot } from "@aztec/noir-protocol-circuits-types/vk-tree"
import { ChonkProof } from "@aztec/stdlib/proofs"
import { BlockHeader, HashedValues, Tx, TxConstantData, TxContext } from "@aztec/stdlib/tx"
import { ObsidionWallet } from "../obsidion/index.js"

/**
 * Extracts the method name from a function signature.
 * Note: AztecAddress in Noir is a struct containing a single Field,
 * so the signature format is "fn_name((Field))" not "fn_name(Field)".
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
  console.log("simulatePublicCall...")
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
  console.log("createTxFromPublicCalls...")

  // Create hashed values for all calls (calldata = [selector, ...args])
  const allHashedValues = await Promise.all(
    calls.map(async (call) => HashedValues.fromCalldata([call.selector.toField(), ...call.args])),
  )

  // Create public call requests with proper structure
  // msgSender can be zero for simulation, contractAddress is the target
  const publicCallRequests: PublicCallRequest[] = calls.map((call, i) => {
    return new PublicCallRequest(
      AztecAddress.zero(), // msgSender - zero for simulation
      call.to, // contractAddress
      call.isStatic, // isStaticCall
      allHashedValues[i]!.hash, // calldataHash
    )
  })

  // Use builder pattern like mockTx does
  const nonRevertibleBuilder = new PrivateToPublicAccumulatedDataBuilder()
  const revertibleBuilder = new PrivateToPublicAccumulatedDataBuilder()

  // Add a first nullifier to nonRevertible (required for valid tx)
  const firstNullifier = Fr.random()
  nonRevertibleBuilder.pushNullifier(firstNullifier)

  // For static/view calls, place them in revertible (app logic phase)
  // Setup phase (nonRevertible) is for fee payment and can fail unrecoverably
  revertibleBuilder.withPublicCallRequests(publicCallRequests)

  const forPublic = new PartialPrivateTailPublicInputsForPublic(
    nonRevertibleBuilder.build(),
    revertibleBuilder.build(),
    PublicCallRequest.empty(), // no teardown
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
    getVKTreeRoot(),
    Fr.zero(), // protocolContractsHash - zero is acceptable for simulation
  )

  // Set includeByTimestamp to future (current time + max duration)
  // This prevents the tx from being rejected as expired
  const includeByTimestamp = BigInt(
    Math.floor(Date.now() / 1000) + MAX_INCLUDE_BY_TIMESTAMP_DURATION,
  )

  const privateKernelTailCircuitPublicInputs = new PrivateKernelTailCircuitPublicInputs(
    constants,
    /*gasUsed=*/ new Gas(0, 0),
    /*feePayer=*/ AztecAddress.zero(),
    includeByTimestamp,
    forPublic,
  )

  return Tx.create({
    data: privateKernelTailCircuitPublicInputs,
    chonkProof: ChonkProof.empty(),
    contractClassLogFields: [],
    publicFunctionCalldata: allHashedValues,
  })
}
