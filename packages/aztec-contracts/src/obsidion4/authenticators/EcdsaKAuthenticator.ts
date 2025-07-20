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
import {
  padWitness,
  Witness,
  AUTH_TYPE,
  createTxFromPublicCalls,
  padDeploymentArgs,
} from "../../utils/index.js"
import { ObsidionAuthenticatorInterface } from "./interfaces.js"
import { Ecdsa, poseidon2HashWithSeparator } from "@aztec/foundation/crypto"
import { GeneratorIndex } from "@aztec/constants"
import {
  EcdsaK256Module4Contract,
  EcdsaK256Module4ContractArtifact,
} from "../../artifacts/EcdsaK256Module4.js"
import { ContractService } from "../../services/ContractService.js"

export class EcdsaKAuthenticator implements ObsidionAuthenticatorInterface {
  private isInitialPubkeys: boolean | undefined = undefined

  constructor(private address: AztecAddress, private authKey: Buffer) {
    console.log("EcdsaKAuthenticator constructor: ", authKey)
  }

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

  async getPubkeys(): Promise<Buffer> {
    return await new Ecdsa().computePublicKey(this.getAuthKey())
  }

  async getInstallKeys(): Promise<Fr[]> {
    const signingPublicKey = await this.getPubkeys()
    return padDeploymentArgs(signingPublicKey)
  }

  async getSalt() {
    const signingPublicKey = await this.getPubkeys()
    const args = [this.address.toField(), ...signingPublicKey]
    const saltHash = await poseidon2HashWithSeparator(args, 83657684)
    return saltHash
  }

  public async getIsInitialPubkeys(aztecNode: AztecNode, args: Fr[]) {
    if (this.isInitialPubkeys === true) {
      return this.isInitialPubkeys
    }

    const functionName = "get_current_pubkey_index"
    const artifact = EcdsaK256Module4ContractArtifact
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
      this.isInitialPubkeys = false
      return false
    }

    console.log("returnValues: ", returnValues)

    this.isInitialPubkeys = returnValues[0][0].isZero()
    return this.isInitialPubkeys
  }

  // // probably better rename this into "getInstallParams" or getSaltHash
  async getDeploymentFunctionAndArgs() {
    console.log("[ECDSA K256] getDeploymentFunctionAndArgs...")
    const signingPublicKey = await this.getPubkeys()

    const args = [this.address.toField(), ...signingPublicKey]
    // salt in ASCII is 11597108116 in decimal
    const saltHash = await poseidon2HashWithSeparator(args, 83657684)

    console.log("salt hash: ", saltHash.toString())
    return {
      constructorName: "constructor",
      constructorArgs: [saltHash],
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
