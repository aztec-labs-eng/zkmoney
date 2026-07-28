/**
 * AccountServiceAttestClient — registers the device's App-Attest key with OUR
 * account-service for the a1 gasless-onboarding flow. This keyId is DISTINCT from
 * the ENS-gateway tag key (TagAttestService): the a1 flow's gated routes verify
 * assertions against the key registered here.
 *
 * `/attest/key` consumes a one-time Apple attestation (not an assertion) bound to
 * the `ATTEST` challenge, so the account-service can trust the P-256 key it
 * registers. Idempotent: a device that already registered replays its stored keyId.
 */

import { sha256 } from "@aztec/foundation/crypto/sha256"

import { AppAttest } from "../../../modules/app-attest"
import {
  ATTEST_KEY_PREIMAGE,
  type AccountServiceClient,
  type AssertionProvider,
} from "@obsidion/front-core"

/** App Attest-backed assertion provider: the per-request assertion the front-core client injects. */
export const appAttestAssertionProvider: AssertionProvider = {
  generateAssertion: (keyId, clientDataHashB64) =>
    AppAttest.generateAssertion(keyId, clientDataHashB64),
}

/** The persisted account-service keyId slot (backed by AppAttestStorage in the app). */
export interface AccountKeyStore {
  getAccountKeyId(): Promise<string | null>
  saveAccountKeyId(keyId: string): Promise<void>
}

const TEST_MODE_KEY_ID = "local-account-service-test-key"
const TEST_MODE_ATTESTATION = "local-account-service-test-attestation"

export class AccountServiceAttestClient {
  constructor(
    private readonly client: Pick<AccountServiceClient, "registerKey">,
    private readonly keyStore: AccountKeyStore,
    private readonly opts: { testMode?: boolean } = {},
  ) {}

  /**
   * Return this device's account-service keyId, registering one on first use:
   * generate a hardware key, attest it under the `ATTEST` challenge, POST it to
   * `/attest/key`, and persist it. A device that already has a stored keyId
   * short-circuits (the account-service registration is itself idempotent).
   */
  async ensureRegisteredKey(): Promise<string> {
    const existing = await this.keyStore.getAccountKeyId()
    if (existing) return existing

    if (this.opts.testMode) {
      await this.client.registerKey({
        keyId: TEST_MODE_KEY_ID,
        attestation: TEST_MODE_ATTESTATION,
      })
      await this.keyStore.saveAccountKeyId(TEST_MODE_KEY_ID)
      return TEST_MODE_KEY_ID
    }

    const keyId = await AppAttest.generateKey()
    const clientDataHash = Buffer.from(
      sha256(Buffer.from(ATTEST_KEY_PREIMAGE(keyId), "utf-8")),
    ).toString("base64")
    const attestation = await AppAttest.attestKey(keyId, clientDataHash)
    await this.client.registerKey({ keyId, attestation })
    await this.keyStore.saveAccountKeyId(keyId)
    return keyId
  }
}
