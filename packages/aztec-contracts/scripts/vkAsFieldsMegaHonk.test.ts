import {
  computeArtifactHash,
  computeContractClassIdWithPreimage,
  ContractClass,
  ContractClassIdPreimage,
  ContractClassWithId,
} from "@aztec/stdlib/contract"
import { TokenContractArtifact } from "@aztec/noir-contracts.js/Token"
import {
  ContractArtifact,
  Fr,
  FunctionArtifact,
  FunctionSelector,
  FunctionType,
} from "@aztec/aztec.js"
import { hashVK } from "@aztec/stdlib/hash"
import { vkAsFieldsMegaHonk } from "@aztec/foundation/crypto"
import {
  concatenateUint8Arrays,
  serializeBufferable,
  VectorDeserializer,
} from "../../mobile/bb-rn.js/dest/serialize"
import { Fr as BBFr } from "../../mobile/bb-rn.js/dest/types"
import { BarretenbergSync, RawBuffer } from "@aztec/bb.js"
import { describe, it } from "vitest"
import { writeFileSync } from "fs"
import { join } from "path"

export async function vkAsFieldsMegaHonkTest() {
  const vkBuffer = await extract(TokenContractArtifact)
  //   console.log("vkBuffer: ", vkBuffer)
  const inArgs = [vkBuffer].map(serializeBufferable)
  console.log("inArgs: ", inArgs)
  // corerct outputs
  const ret = await vkAsFieldsMegaHonk(vkBuffer)

  const serialized = serializeBufferable(ret)
  console.log("serialized: ", serialized)

  // Write to JSON files for Rust tests
  const inArgsJson = {
    data: Array.from(inArgs[0]),
  }
  const serializedJson = {
    data: Array.from(serialized),
  }

  writeFileSync(join(__dirname, "vk_in_args.json"), JSON.stringify(inArgsJson, null, 2))
  writeFileSync(join(__dirname, "vk_serialized.json"), JSON.stringify(serializedJson, null, 2))
  console.log("Written inArgs to vk_in_args.json")
  console.log("Written serialized output to vk_serialized.json")

  //   const api = await BarretenbergSync.initSingleton(process.env.BB_WASM_PATH)
  //   //   const result = api.acirVkAsFieldsMegaHonk(new RawBuffer(inArgs[0]))
  //   const result = api.wasm.callWasmExport(
  //     "acir_vk_as_fields_mega_honk",
  //     inArgs,
  //     outTypes.map((t) => t.SIZE_IN_BYTES),
  //   )
  //   console.log("result: ", result)
}

type ContractArtifactWithHash = ContractArtifact & { artifactHash: Fr }

/** Creates a ContractClass from a contract compilation artifact. */
export async function extract(
  artifact: ContractArtifact | ContractArtifactWithHash,
): Promise<Buffer> {
  const privateFunctions = artifact.functions.filter((f) => f.functionType === FunctionType.PRIVATE)
  const firstPrivateFunction = privateFunctions[0]
  if (!firstPrivateFunction) {
    throw new Error(`Contract should contain at least one private function artifact.`)
  }

  if (!firstPrivateFunction.verificationKey) {
    throw new Error(`Private function ${firstPrivateFunction.name} must have a verification key`)
  }

  return Buffer.from(firstPrivateFunction.verificationKey, "base64")
  //   const privateArtifactFunctions: ContractClass["privateFunctions"] = await Promise.all(
  //     privateFunctions.map(getContractClassPrivateFunctionFromArtifact),
  //   )

  //   privateArtifactFunctions.sort(cmpFunctionArtifacts)

  //   const contractClass: ContractClass = {
  //     version: 1,
  //     artifactHash,
  //     packedBytecode,
  //     privateFunctions: privateArtifactFunctions,
  //   }
  //   return { ...contractClass, ...(await computeContractClassIdWithPreimage(contractClass)) }
}

describe("Script", async () => {
  it("script", async () => {
    await vkAsFieldsMegaHonkTest()
  })
})
