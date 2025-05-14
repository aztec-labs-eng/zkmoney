import { AuthWitness, AztecAddress, TxStatus, Fr, SendMethodOptions } from "@aztec/aztec.js"
import { padDeploymentArgs, padWitness, AUTH_TYPE, Witness } from "../../utils/index.js"
import * as viem from "viem"
import * as viemAa from "viem/account-abstraction"
import { KernelAuthenticatorInterface } from "./interfaces.js"
import { KernelAccountWalletWithKey } from "../index.js"
import { WebauthnModuleContract } from "../../artifacts/WebauthnModule.js"
import { assert } from "ts-essentials"
import { ContractService } from "../../services/ContractService.js"

type WebauthnData = {
  credentialId: string
  publicKey: Buffer
}

export class WebAuthnAuthenticator implements KernelAuthenticatorInterface {
  private authKey: WebauthnData | null = null
  private contractService: ContractService | undefined

  constructor(private address: AztecAddress, credentialId: string, publicKey: Buffer) {
    this.authKey = {
      credentialId,
      publicKey,
    }

    //try to get ContractService singleton Instance
    try{
      this.contractService = ContractService.getInstance()

      if(this.contractService){
        this.contractService.registerContractWithName("webauthnModule").catch((error) => {
          console.error("Error registering webauthn module contract:", error)
        })
      }
    } catch (error) {
      console.error("Error getting ContractService instance:", error)
    }
  }


  getAddress() {
    return this.address
  }

  getAuthKey(): WebauthnData {
    assert(this.authKey, "Auth key is not set")
    return this.authKey
  }

  getAuthType() {
    return AUTH_TYPE.WEB_AUTHN
  }

  async getDeploymentFunctionAndArgs() {
    const authKey = this.getAuthKey()
    return {
      constructorName: "constructor",
      constructorArgs: [this.address.toField(), padDeploymentArgs(authKey.publicKey)],
    }
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[WebAuthn] createAuthWit...")
    console.log("messageHash: ", messageHash.toString())

    const authKey = this.getAuthKey()

    const webauthnParams = {
      credential: {
        id: authKey.credentialId,
        publicKey: viem.stringToHex(authKey.publicKey.toString("hex")),
      },
    }

    const webauthnAccount = viemAa.toWebAuthnAccount(webauthnParams)
    const sig = await webauthnAccount.sign({ hash: messageHash.toString() })
    const challengeIndex = sig.webauthn.challengeIndex + `"challenge":"`.length
    console.log("sig", sig)

    const signature = {
      signature: Array.from(viem.toBytes(sig.signature)),
      clientDataJSON: Array.from(viem.toBytes(viem.stringToHex(sig.webauthn.clientDataJSON))),
      authenticatorData: Array.from(viem.toBytes(sig.webauthn.authenticatorData)),
      challengeIndex,
    }

    const webauthnInput: Fr[] = []
    let lenEach = 0
    for (const value of signature.signature) {
      webauthnInput.push(new Fr(value))
      lenEach++
    }
    lenEach = 0

    for (const value of signature.authenticatorData) {
      webauthnInput.push(new Fr(value))
      lenEach++
    }
    lenEach = 0

    webauthnInput.push(new Fr(signature.clientDataJSON.length))

    for (const value of signature.clientDataJSON) {
      webauthnInput.push(new Fr(value))
      lenEach++
    }

    const witness: Witness = padWitness([this.address.toField(), ...webauthnInput])

    console.log("padded witness in createAuthWit: ", witness)
    return Promise.resolve(new AuthWitness(messageHash, witness))
  }

  async rotate(
    wallet: KernelAccountWalletWithKey,
    newAuthKey: WebauthnData,
    options?: SendMethodOptions,
  ) {
    if(!this.contractService){
      throw new Error("ContractService not initialized")
    }

    const signingPubKeysX = Array.from(newAuthKey.publicKey.subarray(0, 32), (byte) => BigInt(byte))
    const signingPubKeysY = Array.from(newAuthKey.publicKey.subarray(32, 64), (byte) =>
      BigInt(byte),
    )

    try {
      const webauthnModule = await this.contractService.getContractInstance("webauthnModule", wallet)

      if(!webauthnModule){
        throw new Error("Webauthn module contract not found")
      }

      const module = webauthnModule as WebauthnModuleContract;
      const result = await module.methods
        .rotate(signingPubKeysX, signingPubKeysY)
        .send(options)
      const tx = await result.wait()
      
      console.log("Rotation tx: ", tx.txHash.toString())
      if (tx.status === TxStatus.SUCCESS) {
        this.authKey = newAuthKey
      } else {
        throw new Error("Rotation failed")
      }
    } catch (error) {
      console.error("Error rotating auth key: ", error)
    }
  }

  uninstall() {
    this.authKey = null
  }
}
