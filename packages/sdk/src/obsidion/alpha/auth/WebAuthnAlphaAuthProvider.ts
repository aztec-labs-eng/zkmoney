import { Fr } from "@aztec-labs/aztec.js/fields"
import { AuthWitness } from "@aztec-labs/stdlib/auth-witness"
import type { AlphaAuthProvider } from "./AlphaAuthProvider.js"
import { MAX_WITNESS_LEN, PASSKEY_SET_INDEX } from "../../../utils/constants.js"
import {
  type AlphaPasskeySet,
  MAX_ACCOUNT_PASSKEYS,
  lazyPasskeySet,
  providerPasskeySet,
  pubkeyHexOf,
} from "../account/alphaPasskeySet.js"

const PUBKEY_X_INDEX = 0
const PUBKEY_Y_INDEX = 32
const SIGNATURE_INDEX = 64
const AUTHENTICATOR_DATA_INDEX = 128
const CLIENT_DATA_JSON_LEN_INDEX = 165
const CLIENT_DATA_JSON_INDEX = 166

export const WITNESS_AUTHENTICATOR_DATA_LEN = CLIENT_DATA_JSON_LEN_INDEX - AUTHENTICATOR_DATA_INDEX

export const WITNESS_MAX_CLIENT_DATA_JSON_LEN = PASSKEY_SET_INDEX - CLIENT_DATA_JSON_INDEX

export interface SignChallengeOptions {
  signal?: AbortSignal
}

export interface WebAuthnSignResult {
  signature: Uint8Array
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
}

export class WebAuthnAlphaAuthProvider implements AlphaAuthProvider {
  private readonly passkeys: readonly string[] | undefined
  private readonly passkeySet = lazyPasskeySet(() =>
    pubkeyHexOf(this).then((own) => providerPasskeySet(own, this.passkeys)),
  )

  constructor(
    private pubkeyX: Buffer,
    private pubkeyY: Buffer,
    private signFn: (challenge: Buffer, opts?: SignChallengeOptions) => Promise<WebAuthnSignResult>,
    passkeys?: readonly string[],
  ) {
    this.passkeys = passkeys && [...passkeys]
  }

  async getPubkeys(): Promise<[Buffer, Buffer]> {
    return [this.pubkeyX, this.pubkeyY]
  }

  getPasskeySet(): Promise<AlphaPasskeySet> {
    return this.passkeySet()
  }

  signChallenge(challenge: Buffer, opts?: SignChallengeOptions): Promise<WebAuthnSignResult> {
    if (challenge.length !== 32) throw new Error("WebAuthn challenge must be 32 bytes")
    return this.signFn(challenge, opts)
  }

  async createAuthWit(messageHash: Fr, opts?: SignChallengeOptions): Promise<AuthWitness> {
    const set = await this.getPasskeySet()
    const witness: Fr[] = new Array(MAX_WITNESS_LEN).fill(Fr.ZERO)

    for (let i = 0; i < 32; i++) {
      witness[PUBKEY_X_INDEX + i] = new Fr(this.pubkeyX[i]!)
      witness[PUBKEY_Y_INDEX + i] = new Fr(this.pubkeyY[i]!)
    }

    const result = await this.signFn(messageHash.toBuffer(), opts)

    if (result.authenticatorData.length !== WITNESS_AUTHENTICATOR_DATA_LEN) {
      throw new Error(
        `authenticator data is ${result.authenticatorData.length} bytes; the witness carries ` +
          `${WITNESS_AUTHENTICATOR_DATA_LEN}, so this signature cannot be verified`,
      )
    }
    if (result.clientDataJSON.length > WITNESS_MAX_CLIENT_DATA_JSON_LEN) {
      throw new Error(
        `client data JSON is ${result.clientDataJSON.length} bytes; the witness carries at most ` +
          `${WITNESS_MAX_CLIENT_DATA_JSON_LEN}, so this signature cannot be verified`,
      )
    }

    for (let i = 0; i < 64; i++) {
      witness[SIGNATURE_INDEX + i] = new Fr(result.signature[i]!)
    }

    for (let i = 0; i < WITNESS_AUTHENTICATOR_DATA_LEN; i++) {
      witness[AUTHENTICATOR_DATA_INDEX + i] = new Fr(result.authenticatorData[i]!)
    }

    witness[CLIENT_DATA_JSON_LEN_INDEX] = new Fr(result.clientDataJSON.length)

    for (let i = 0; i < result.clientDataJSON.length; i++) {
      witness[CLIENT_DATA_JSON_INDEX + i] = new Fr(result.clientDataJSON[i]!)
    }

    for (let i = 0; i < MAX_ACCOUNT_PASSKEYS; i++) {
      witness[PASSKEY_SET_INDEX + i] = set.slots[i]!
    }

    return new AuthWitness(messageHash, witness)
  }
}
