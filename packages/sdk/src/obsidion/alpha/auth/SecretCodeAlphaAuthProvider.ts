import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AuthWitness } from "@aztec-labs/stdlib/auth-witness"
import type { AlphaAuthMode, AlphaAuthProvider } from "./AlphaAuthProvider.js"
import type { AlphaPasskeySet } from "../account/alphaPasskeySet.js"
import {
  computeSecondFactorMessageHash,
  secretCodeAuthWitness,
  type SecretCode,
} from "../account/secretCode.js"

/**
 * Authorizes with an enrolled secret code. The account address still comes from `passkeySet`:
 * a secret code is a credential on an account, not a key the address commits to, so it can be
 * added and removed without changing the address.
 */
export class SecretCodeAlphaAuthProvider implements AlphaAuthProvider {
  readonly authMode: AlphaAuthMode = "secret-code"

  constructor(
    private readonly code: SecretCode,
    private readonly passkeySet: AlphaPasskeySet,
    private readonly expirySeconds: bigint,
  ) {}

  getPasskeySet(): Promise<AlphaPasskeySet> {
    return Promise.resolve(this.passkeySet)
  }

  getPubkeys(): Promise<[Buffer, Buffer]> {
    throw new Error("SecretCodeAlphaAuthProvider has no passkey; it authorizes with a secret code")
  }

  createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    return Promise.resolve(secretCodeAuthWitness(messageHash, this.code, this.expirySeconds))
  }
}

/**
 * Passkey and secret code over the same action. The passkey witness is the one the entrypoint
 * asks for; the secret-code witness is returned beside it, under the second-factor hash.
 */
export class TwoFactorAlphaAuthProvider implements AlphaAuthProvider {
  readonly authMode: AlphaAuthMode = "two-factor"

  constructor(
    private readonly passkey: AlphaAuthProvider,
    private readonly code: SecretCode,
    private readonly expirySeconds: bigint,
  ) {}

  getPubkeys(): Promise<[Buffer, Buffer]> {
    return this.passkey.getPubkeys()
  }

  getPasskeySet(): Promise<AlphaPasskeySet> {
    return this.passkey.getPasskeySet()
  }

  createAuthWit(messageHash: Fr, opts?: { signal?: AbortSignal }): Promise<AuthWitness> {
    return this.passkey.createAuthWit(messageHash, opts)
  }

  async additionalAuthWits(messageHash: Fr): Promise<AuthWitness[]> {
    const secondFactor = await computeSecondFactorMessageHash(messageHash)
    return [secretCodeAuthWitness(secondFactor, this.code, this.expirySeconds)]
  }
}
