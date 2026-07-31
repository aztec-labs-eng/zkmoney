/**
 * App Attest as a `CredentialVerifier` — the iOS path. The material is an assertion in
 * `x-app-attest-assertion` over the endpoint's preimage, and the subject IS the Apple key id the
 * caller sends, which the assertion itself proves possession of (it verifies against that key id's
 * registered P-256 public key, so a forged key id cannot verify).
 *
 * The monotonic signCount Apple embeds in the assertion is the replay counter; it is CAS-advanced
 * on `app_attest_keys` before this resolves.
 */

import type { Request } from "express"

import type { CredentialKind, CredentialVerifier } from "./credential.js"

export const ASSERTION_HEADER = "x-app-attest-assertion"

export interface AppAttestAssertionVerifier {
  /**
   * Verify an Apple App Attest assertion for `keyId` over `clientDataHash`.
   * Resolves with the assertion's signCount on success; throws on any failure.
   */
  verifyAssertion(
    keyId: string,
    assertion: string,
    clientDataHash: Buffer,
  ): Promise<{ signCount: number }>
}

export interface CounterStore {
  /** Atomic CAS; false means the assertion is a replay (or no such key). */
  advanceCounter(keyId: string, counter: number): Promise<boolean>
}

export class AppAttestCredential implements CredentialVerifier {
  readonly kind: CredentialKind = "app-attest"

  constructor(
    private readonly verifier: AppAttestAssertionVerifier,
    private readonly counters: CounterStore,
    /** Where the device key id comes from (default: req.body.keyId). */
    private readonly keyIdFrom: (req: Request) => string | undefined = (req) =>
      req.body?.keyId as string | undefined,
  ) {}

  claims(req: Request): boolean {
    return Boolean(req.header(ASSERTION_HEADER))
  }

  async verifyAndConsume(req: Request, clientDataHash: Buffer): Promise<{ subject: string }> {
    const keyId = this.keyIdFrom(req)?.trim()
    const assertion = req.header(ASSERTION_HEADER)
    if (!keyId || !assertion) throw new Error("missing app-attest credentials")

    const { signCount } = await this.verifier.verifyAssertion(keyId, assertion, clientDataHash)
    if (!(await this.counters.advanceCounter(keyId, signCount))) throw new Error("assertion replay")
    return { subject: keyId }
  }
}
