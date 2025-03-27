import { AuthWitness, AztecAddress, TxStatus, Fr, SendMethodOptions } from "@aztec/aztec.js"
import { padDeploymentArgs, padWitness, AUTH_TYPE, Witness } from "../utils/index.js"
import * as viem from "viem"
import * as viemAa from "viem/account-abstraction"
import { KernelAuthenticatorInterface } from "./interfaces.js"
import { KernelAccountWalletWithKey } from "../index.js"
import { WebauthnModuleContract } from "../../artifacts/WebauthnModule.js"
import { assert } from "ts-essentials"
import { JwtInput } from "../../email/utils.js"

type WebauthnData = {
  credentialId: string
  publicKey: Buffer
}

export class WebAuthnAuthenticator implements KernelAuthenticatorInterface {
  private authKey: WebauthnData | null = null
  constructor(private address: AztecAddress, credentialId: string, publicKey: Buffer, private emailRegistryAddress?: AztecAddress, private jwt?: JwtInput) {
    this.authKey = {
      credentialId,
      publicKey,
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

    // If we don't have JWT, return deployment args without it
    if (!this.jwt || !this.emailRegistryAddress) {
      return {
        constructorName: "constructor_no_email",
        constructorArgs: [this.getAddress(), padDeploymentArgs(authKey.publicKey)]
      }
    }

    // Otherwise return full args including JWT
    return {
      constructorName: "constructor_email",
      constructorArgs: [this.getAddress(), padDeploymentArgs(authKey.publicKey), this.emailRegistryAddress, this.jwt]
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
    console.log("sig.signature", sig.signature)
    console.log("sig.webauthn.clientDataJSON", sig.webauthn.clientDataJSON)
    console.log("sig.webauthn.clientDataJSON.length", sig.webauthn.clientDataJSON.length)
    console.log("sig.webauthn.authenticatorData", sig.webauthn.authenticatorData)
    console.log("challengeIndex", challengeIndex)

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
    console.log("sig len: ", lenEach)
    lenEach = 0

    for (const value of signature.authenticatorData) {
      webauthnInput.push(new Fr(value))
      lenEach++
    }
    console.log("authdata len: ", lenEach)
    lenEach = 0

    webauthnInput.push(new Fr(signature.clientDataJSON.length))

    for (const value of signature.clientDataJSON) {
      webauthnInput.push(new Fr(value))
      lenEach++
    }
    console.log("clientdata len: ", lenEach)
    console.log("webauthnInput in createAuthWit: ", webauthnInput)

    const witness: Witness = padWitness([this.address.toField(), ...webauthnInput])

    console.log("padded witness in createAuthWit: ", witness)
    return Promise.resolve(new AuthWitness(messageHash, witness))
  }

  async rotate(
    wallet: KernelAccountWalletWithKey,
    newAuthKey: WebauthnData,
    options?: SendMethodOptions,
  ) {
    const signingPubKeysX = Array.from(newAuthKey.publicKey.subarray(0, 32), (byte) => BigInt(byte))
    const signingPubKeysY = Array.from(newAuthKey.publicKey.subarray(32, 64), (byte) =>
      BigInt(byte),
    )

    const webauthnModule = await WebauthnModuleContract.at(this.address, wallet)
    try {
      const tx = await webauthnModule.methods
        .rotate(signingPubKeysX, signingPubKeysY)
        .send(options)
        .wait()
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