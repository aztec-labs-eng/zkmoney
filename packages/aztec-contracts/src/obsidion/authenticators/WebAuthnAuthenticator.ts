import { AuthWitness, AztecAddress, Fr } from "@aztec/aztec.js"
import { padDeploymentArgs, padWitness, AUTH_TYPE, Witness } from "../../utils/index.js"
import * as viem from "viem"
import * as viemAa from "viem/account-abstraction"
import { ObsidionAuthenticatorInterface } from "./interfaces.js"
import { assert } from "ts-essentials"

export type WebauthnData = {
  credentialId: string
  publicKey: Buffer
}

export class WebAuthnAuthenticator implements ObsidionAuthenticatorInterface {
  private authKey: WebauthnData | null = null

  constructor(private address: AztecAddress, credentialId: string, publicKey: Buffer) {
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

  rotate(newAuthKey: WebauthnData) {
    this.authKey = newAuthKey
  }

  uninstall() {
    this.authKey = null
  }
}
