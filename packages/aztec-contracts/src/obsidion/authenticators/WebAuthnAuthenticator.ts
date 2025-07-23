import { AuthWitness, AztecAddress, AztecNode, Fr } from "@aztec/aztec.js"
import { padDeploymentArgs, padWitness, AUTH_TYPE, Witness } from "../../utils/index.js"
import * as viem from "viem"
import * as viemAa from "viem/account-abstraction"
import { ObsidionAuthenticatorInterface } from "./interfaces.js"
import { assert } from "ts-essentials"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto"
import { getCurrentPubkeyIndex } from "./utils.js"

export type WebauthnData = {
  credentialId: string
  publicKey: Buffer
}

export class WebAuthnAuthenticator implements ObsidionAuthenticatorInterface {
  private authKey: WebauthnData | null = null
  private isInitialPubkeys: boolean | undefined = undefined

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

  async getPubkeys(): Promise<Buffer> {
    return this.getAuthKey().publicKey
  }

  async getInstallKeys(): Promise<Fr[]> {
    const signingPublicKey = await this.getPubkeys()
    return padDeploymentArgs(signingPublicKey)
  }

  async getSalt() {
    const signingPublicKey = await this.getPubkeys()
    console.log("signingPublicKey: ", ...signingPublicKey)
    const args = [this.address.toField(), ...signingPublicKey]
    console.log("args: ", args)
    const saltHash = await poseidon2HashWithSeparator(args, 83657684)
    console.log("saltHash: ", saltHash.toString())
    return saltHash
  }

  public async getIsInitialPubkeys(aztecNode: AztecNode, args: Fr[]) {
    if (this.isInitialPubkeys === true) {
      return this.isInitialPubkeys
    }

    this.isInitialPubkeys = await getCurrentPubkeyIndex(this.getAddress(), aztecNode, args)
    return this.isInitialPubkeys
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

    console.log(
      "signature.signature: ",
      signature.signature.map((s) => s.toString()),
    )
    let lenEach = 0
    for (const value of signature.signature) {
      webauthnInput.push(new Fr(value))
      lenEach++
    }
    lenEach = 0

    console.log(
      "signature.authenticatorData: ",
      signature.authenticatorData.map((s) => s.toString()),
    )
    for (const value of signature.authenticatorData) {
      webauthnInput.push(new Fr(value))
      lenEach++
    }
    lenEach = 0

    console.log("signature.clientDataJSON.length: ", signature.clientDataJSON.length)
    webauthnInput.push(new Fr(signature.clientDataJSON.length))

    console.log(
      "signature.clientDataJSON: ",
      signature.clientDataJSON.map((s) => s.toString()),
    )
    for (const value of signature.clientDataJSON) {
      webauthnInput.push(new Fr(value))
      lenEach++
    }

    const witness: Witness = padWitness([this.address.toField(), ...webauthnInput])

    return Promise.resolve(new AuthWitness(messageHash, witness))
  }

  rotate(newAuthKey: WebauthnData) {
    this.authKey = newAuthKey
  }

  uninstall() {
    this.authKey = null
  }
}
