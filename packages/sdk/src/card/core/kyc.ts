// The KYC step of an application. zkPassport is not built yet, so the wallet depends on this interface only.

export interface KycProvider {
  readonly id: string
  /** Runs the identity check for `accountId` and returns the proof that the application carries. */
  prove(accountId: string, signal?: AbortSignal): Promise<string>
}

/**
 * The proof that the Card System's local verifier accepts when its `CARD_ENV` is `test`. A real verifier refuses
 * it. The wallet offers this provider only when the card environment is `test`.
 */
export const TEST_KYC_PROOF = "test-kyc-proof"

export function testKycProvider(): KycProvider {
  return { id: "test", prove: async () => TEST_KYC_PROOF }
}

/** The provider for `env`: the test one in the test environment and none elsewhere. */
export function kycProviderFor(env: "test" | "prod", real?: KycProvider): KycProvider | undefined {
  return env === "test" ? testKycProvider() : real
}
