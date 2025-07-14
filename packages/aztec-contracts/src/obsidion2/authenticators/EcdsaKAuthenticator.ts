import { assert } from "ts-essentials"
import {
  AuthWitness,
  AztecAddress,
  ContractArtifact,
  FunctionAbi,
  FunctionSelector,
  loadContractArtifact,
  NoirCompiledContract,
  SendMethodOptions,
  TxStatus,
} from "@aztec/aztec.js"
import { Fr } from "@aztec/foundation/fields"
import { padDeploymentArgs, padWitness, Witness, AUTH_TYPE } from "../../utils/index.js"
import { ObsidionAuthenticatorInterface } from "./interfaces.js"
import { EcdsaK256ModuleContract } from "../../artifacts/EcdsaK256Module.js"
import { ObsidionAccountWalletWithKey } from "../ObsidionAccountWalletWithKey.js"
import { Ecdsa, poseidon2HashWithSeparator } from "@aztec/foundation/crypto"
import {
  computeInitializationHash,
  computeInitializationHashFromEncodedArgs,
} from "@aztec/stdlib/contract"
import { ObsidionAccount2ContractArtifact } from "../../artifacts/ObsidionAccount2.js"
import { GeneratorIndex } from "@aztec/constants"

export class EcdsaKAuthenticator implements ObsidionAuthenticatorInterface {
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

  // async rotate(
  //   wallet: ObsidionAccountWalletWithKey,
  //   newAuthKey: Buffer,
  //   options?: SendMethodOptions,
  // ) {
  //   const signingPubKeys = await new Ecdsa().computePublicKey(newAuthKey)
  //   const signingPubKeysX = Array.from(signingPubKeys.subarray(0, 32), (byte) => BigInt(byte))
  //   const signingPubKeysY = Array.from(signingPubKeys.subarray(32, 64), (byte) => BigInt(byte))

  //   //this is just used for testing so can do direct import
  //   const artifactfetch = await (await import("../../../contracts/authenticators/ecdsa-k256/target/ecdsa_k256_authenticator-EcdsaK256Module.json"))
  //   const artifact = loadContractArtifact(artifactfetch as unknown as NoirCompiledContract)

  //   const ecdsaK256Module = await EcdsaK256ModuleContract.at(this.address, wallet, artifact)
  //   try {
  //     const tx = await ecdsaK256Module.methods
  //       .rotate(signingPubKeysX, signingPubKeysY)
  //       .send(options)
  //       .wait()
  //     console.log("Rotation tx: ", tx.txHash.toString())
  //     if (tx.status === TxStatus.SUCCESS) {
  //       this.authKey = newAuthKey
  //     } else {
  //       throw new Error("Rotation failed")
  //     }
  //   } catch (error) {
  //     console.error("Error rotating auth key: ", error)
  //   }
  // }

  uninstall() {
    this.authKey = Buffer.from("")
  }
}

function getContractFunctionAbi(
  functionName: string,
  contractArtifact: ContractArtifact,
): FunctionAbi | undefined {
  return (
    contractArtifact.functions.find((f) => f.name === functionName) ??
    contractArtifact.nonDispatchPublicFunctions.find((f) => f.name === functionName)
  )
}
