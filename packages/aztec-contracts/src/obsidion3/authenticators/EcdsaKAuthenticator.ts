import { assert } from "ts-essentials"
import {
  AuthWitness,
  AztecAddress,
  AztecNode,
  FunctionCall,
  FunctionSelector,
  FunctionType,
  Wallet,
} from "@aztec/aztec.js"
import { Fr } from "@aztec/foundation/fields"
import { padWitness, Witness, AUTH_TYPE, createTxFromPublicCalls } from "../../utils/index.js"
import { ObsidionAuthenticatorInterface } from "./interfaces.js"
import { Ecdsa, poseidon2HashWithSeparator } from "@aztec/foundation/crypto"
import { GeneratorIndex } from "@aztec/constants"
import {
  EcdsaK256Module2Contract,
  EcdsaK256Module2ContractArtifact,
} from "../../artifacts/EcdsaK256Module2.js"
import { ContractService } from "../../services/ContractService.js"

export class EcdsaKAuthenticator implements ObsidionAuthenticatorInterface {
  private isAuthKeyEverRotated: boolean | undefined = undefined

  constructor(private address: AztecAddress, private authKey: Buffer) {}

  getAddress(): AztecAddress {
    return this.address
  }

  getAuthKey(): Buffer {
    assert(this.authKey, "Auth key is not set")
    return this.authKey
  }

  getAuthType() {
    return AUTH_TYPE.ECDSA_K256
  }

  async getContractArtifact() {
    // return  await ContractService.getInstance().getArtifactForContract("EcdsaK256Module2")
    return EcdsaK256Module2ContractArtifact
  }

  public async getIsAuthKeyEverRotated(aztecNode: AztecNode, args: Fr[]) {
    const functionName = "get_current_pubkey_index"
    const artifact = await this.getContractArtifact()
    const funcCall = new FunctionCall(
      functionName,
      this.getAddress(),
      await FunctionSelector.fromSignature(functionName + "((Field))"),
      FunctionType.PUBLIC,
      true,
      args,
      artifact.functions.find((f) => f.name === functionName)?.returnTypes ?? [],
    )

    const info = await aztecNode.getNodeInfo()
    const blockHeader = (await aztecNode.getBlockHeader())!

    const tx = await createTxFromPublicCalls({ info, blockHeader }, [funcCall])
    const result = await aztecNode.simulatePublicCalls(tx)
    const returnValues = result.publicReturnValues.map((x) => x.values ?? [])

    if (!returnValues || !returnValues[0] || !returnValues[0][0]) {
      this.isAuthKeyEverRotated = false
      return false
    }

    this.isAuthKeyEverRotated = returnValues[0][0] !== Fr.ZERO
    return this.isAuthKeyEverRotated
  }

  async getDeploymentFunctionAndArgs() {
    console.log("[ECDSA K256] getDeploymentFunctionAndArgs...")
    const signingPublicKey = await new Ecdsa().computePublicKey(this.getAuthKey())

    const args = [this.address.toField(), ...signingPublicKey]
    const initArgsHash = await poseidon2HashWithSeparator(args, GeneratorIndex.CONSTRUCTOR_ARGS)

    console.log("initArgsHash: ", initArgsHash.toString())
    return {
      constructorName: "constructor",
      constructorArgs: [initArgsHash],
    }
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[ECDSA K256] createAuthWit...")
    console.log("messageHash: ", messageHash.toString())

    const signature = await new Ecdsa().constructSignature(messageHash.toBuffer(), this.authKey)
    const witness: Witness = padWitness([this.address.toField(), ...signature.r, ...signature.s])

    return Promise.resolve(new AuthWitness(messageHash, witness))
  }

  rotate(newAuthKey: Buffer) {
    this.authKey = newAuthKey
  }

  uninstall() {
    this.authKey = Buffer.from("")
  }
}
