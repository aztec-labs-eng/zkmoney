import { AccountWallet, AztecAddress, ContractArtifact, FieldLike, Fr, FunctionCall, FunctionSelector, NodeInfo } from "@aztec/aztec.js";
import { FunctionType } from "@aztec/stdlib/abi";
import { BlockHeader } from "@aztec/stdlib/tx";
import assert from "assert";
import { KernelAccountWalletWithKey } from "../kernel/KernelAccountWalletWithKey.js";

/**
 * Extracts the method name from a function signature
 * e.g. "balance_of_public((Field))" -> "balance_of_public"
 */
export function extractMethodName(functionSignature: string): string {
  const match = functionSignature.match(/^([^(]+)/);
  if (!match || !match[1]) {
    throw new Error(`Invalid function signature: ${functionSignature}`);
  }
  return match[1];
}

export async function simulatePublicCall(account: KernelAccountWalletWithKey, artifact: ContractArtifact, functionSignature: string, contractAddress: AztecAddress, args: Fr[] ): Promise<Fr[][]> {
  const method = extractMethodName(functionSignature)
  console.log("method", method)
  const artifactDestructure = {
    ...artifact.functions.find(f => f.name === method)!,
    contractName: artifact.name
  }
  console.log("artifactDestructure", artifactDestructure)
  const selector = await FunctionSelector.fromSignature(functionSignature);
  console.log("selector", selector)
  const call : FunctionCall = {
    name: artifactDestructure.name,
    to: contractAddress,
    selector: selector,
    type: FunctionType.PUBLIC,
    isStatic: true,
    args: [...args],
    returnTypes: artifactDestructure.returnTypes,
  }
  console.log("call", call)
  const result = await account.simulatePublicCalls([call])
  return result
}

export async function createTxFromPublicCalls(
  { info, blockHeader }: { info: NodeInfo; blockHeader: BlockHeader },
  calls: FunctionCall[],
) {
  const { Tx, AztecAddress, Fr, HashedValues } = await import(
    "@aztec/aztec.js"
  );
  const { getVKTreeRoot } = await import(
    "@aztec/noir-protocol-circuits-types/vk-tree"
  );
  const { protocolContractTreeRoot } = await import(
    "@aztec/protocol-contracts"
  );
  const { PublicCallRequest } = await import("@aztec/stdlib/kernel");
  const { ClientIvcProof } = await import("@aztec/stdlib/proofs");
  const { ContractClassLog } = await import("@aztec/stdlib/logs");
  const { RollupValidationRequests } = await import("@aztec/stdlib/kernel");
  const { Gas, GasFees, GasSettings } = await import("@aztec/stdlib/gas");
  const { TxConstantData, TxContext } = await import("@aztec/stdlib/tx");
  const { makeTuple } = await import("@aztec/foundation/array");
  const {
    PrivateKernelTailCircuitPublicInputs,
    PartialPrivateTailPublicInputsForPublic,
    PrivateToPublicAccumulatedData,
  } = await import("@aztec/stdlib/kernel");

  const emptyRad = PrivateToPublicAccumulatedData.empty();
  assert(
    calls.length <= emptyRad.publicCallRequests.length,
    `tried to simulate too many public calls: ${calls.length}`,
  );
  const allHashedValues = await Promise.all(
    calls.map(async (call) =>
      HashedValues.fromCalldata([call.selector.toField(), ...call.args]),
    ),
  );
  const publicCallRequests = makeTuple(
    emptyRad.publicCallRequests.length,
    (i) => {
      const call = calls[i];
      if (!call) {
        return PublicCallRequest.empty();
      }
      return new PublicCallRequest(
        AztecAddress.zero(),
        call.to,
        call.isStatic,
        allHashedValues[i]!.hash,
      );
    },
  );
  const revertibleAccumulatedData = new PrivateToPublicAccumulatedData(
    emptyRad.noteHashes,
    emptyRad.nullifiers,
    emptyRad.l2ToL1Msgs,
    emptyRad.privateLogs,
    emptyRad.contractClassLogsHashes,
    publicCallRequests,
  );
  const forPublic = new PartialPrivateTailPublicInputsForPublic(
    PrivateToPublicAccumulatedData.empty(),
    revertibleAccumulatedData,
    PublicCallRequest.empty(),
  );

  const constants = new TxConstantData(
    blockHeader,
    new TxContext(
      info.l1ChainId,
      info.rollupVersion,
      GasSettings.default({
        maxFeesPerGas: GasFees.from({
          feePerDaGas: new Fr(Fr.MODULUS - 1n),
          feePerL2Gas: new Fr(Fr.MODULUS - 1n),
        }),
      }),
    ),
    getVKTreeRoot(),
    protocolContractTreeRoot,
  );

  return new Tx(
    new PrivateKernelTailCircuitPublicInputs(
      constants,
      RollupValidationRequests.empty(),
      Gas.empty(),
      AztecAddress.zero(),
      forPublic,
    ),
    ClientIvcProof.empty(),
    [ContractClassLog.empty()],
    allHashedValues,
  );
}
