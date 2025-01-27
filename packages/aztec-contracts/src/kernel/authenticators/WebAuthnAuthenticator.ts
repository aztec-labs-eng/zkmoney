import { AuthWitness } from "@aztec/circuit-types"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/circuits.js"
import {
  padDeploymentArgs,
  padWitness,
  AUTH_TYPE,
  AUTH_ACTION_TYPE,
  Witness,
} from "../utils/index.js"
import * as viem from "viem"
import * as viemAa from "viem/account-abstraction"
import { KernelAuthenticatorInterface } from "./interfaces.js"

type WebauthnData = {
  credentialId: string
  publicKey: Buffer
}

export class WebAuthnAuthenticator implements KernelAuthenticatorInterface {
  private currentAuthActionType: AUTH_ACTION_TYPE = AUTH_ACTION_TYPE.NULL
  private pendingAuthKey: WebauthnData | null = null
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
    if (!this.authKey) {
      throw new Error("Auth key is not set")
    }
    return this.authKey
  }

  getAuthType() {
    return AUTH_TYPE.WEB_AUTHN
  }

  async getDeploymentArgs() {
    const authKey = this.getAuthKey()
    return [this.address, padDeploymentArgs(authKey.publicKey)]
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    console.log("[WebAuthn] createAuthWit...")
    console.log("messageHash: ", messageHash.toString())

    let witness: Witness = []

    if (this.currentAuthActionType === AUTH_ACTION_TYPE.ROTATE) {
      console.log("rotating...")
      if (!this.pendingAuthKey) {
        throw new Error("Pending auth key is not set")
      }

      const signature = await this.createSignature(messageHash)

      witness = padWitness([
        new Fr(AUTH_ACTION_TYPE.ROTATE),
        this.address.toField(),
        ...signature,
        ...this.pendingAuthKey.publicKey,
      ])

      this.setAuthActionType(AUTH_ACTION_TYPE.NULL)
      this.authKey = this.pendingAuthKey
      this.pendingAuthKey = null
    } else if (this.currentAuthActionType === AUTH_ACTION_TYPE.UNINSTALL) {
      console.log("uninstalling...")

      const signature = await this.createSignature(messageHash)

      witness = padWitness([
        new Fr(AUTH_ACTION_TYPE.UNINSTALL),
        this.address.toField(),
        ...signature,
      ])

      this.setAuthActionType(AUTH_ACTION_TYPE.NULL)
      this.authKey = null
    } else if (this.currentAuthActionType === AUTH_ACTION_TYPE.NULL) {
      const signature = await this.createSignature(messageHash)
      witness = padWitness([new Fr(AUTH_ACTION_TYPE.NULL), this.address.toField(), ...signature])
    } else {
      throw new Error("Invalid auth action type")
    }

    console.log("padded witness in createAuthWit: ", witness)
    return Promise.resolve(new AuthWitness(messageHash, witness))
  }

  setAuthActionType(authActionType: AUTH_ACTION_TYPE) {
    this.currentAuthActionType = authActionType
  }

  setPendingAuthKey(pendingAuthKey: WebauthnData) {
    this.pendingAuthKey = pendingAuthKey
  }

  private async createSignature(messageHash: Fr) {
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

    const result: Fr[] = []
    let lenEach = 0
    for (const value of signature.signature) {
      result.push(new Fr(value))
      lenEach++
    }
    console.log("sig len: ", lenEach)
    lenEach = 0

    for (const value of signature.authenticatorData) {
      result.push(new Fr(value))
      lenEach++
    }
    console.log("authdata len: ", lenEach)
    lenEach = 0

    for (const value of signature.clientDataJSON) {
      result.push(new Fr(value))
      lenEach++
    }
    console.log("clientdata len: ", lenEach)

    console.log("signature in createAuthWit: ", result)
    return result
  }
}
