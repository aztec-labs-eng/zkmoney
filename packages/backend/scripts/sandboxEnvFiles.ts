/**
 * Pure builders for the sandbox `.env.*` files the deploy script writes. Split from
 * deploySandboxOxide.ts so their unit test does not import the deploy path's Aztec/artifact
 * dependency tree.
 */

import { REGISTRATION_EARNED_DEPOSIT_TOTAL } from "@obsidion/core/constants"

export function envFile(entries: Record<string, string | undefined>): string {
  return (
    Object.entries(entries)
      .filter((entry): entry is [string, string] => Boolean(entry[1]))
      .map(([key, value]) => `${key}=${value}`)
      .join("\n") + "\n"
  )
}

/** Bearer the sandbox account-service accepts on POST /domain/entitlements, so a test can earn a tag. */
export const SANDBOX_ENTITLEMENTS_TOKEN = "sandbox-entitlements"

export function accountServiceSandboxEnv(values: {
  port: string
  configServiceBaseUrl: string
  l1RpcUrl: string
  domainOwnerPrivateKey: string
  /** Set when the sandbox manifest carries a RegistrationController: the standard SignedTerms
   *  schedule is then required at boot (no silent-free fallback), and the reduced one opens at the
   *  registration sweep fee so an earned tag can be tested. */
  registrationTerms?: { min: string; fee: string; sweepFee: string }
}): Record<string, string> {
  return {
    // The claim server mounts only the "domain" sub-service; unknown names fail config at boot.
    ENABLED_SERVICES: "domain",
    IS_TEST_MODE: "true",
    PORT: values.port,
    CONFIG_PROFILE_URL: `${values.configServiceBaseUrl}/profiles/sandbox.json`,
    CONFIG_EXPECTED_PROFILE_ID: "sandbox",
    NETWORK: "sandbox",
    OXIDE_ACCOUNT_L1_RPC_URL: values.l1RpcUrl,
    OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY: values.domainOwnerPrivateKey,
    ...(values.registrationTerms
      ? {
          ACCOUNT_REGISTRATION_MIN: values.registrationTerms.min,
          ACCOUNT_REGISTRATION_FEE: values.registrationTerms.fee,
          ACCOUNT_REGISTRATION_SWEEP_FEE: values.registrationTerms.sweepFee,
          ACCOUNT_WAIVED_REGISTRATION_MIN: String(
            REGISTRATION_EARNED_DEPOSIT_TOTAL - BigInt(values.registrationTerms.sweepFee),
          ),
          ACCOUNT_WAIVED_REGISTRATION_FEE: values.registrationTerms.sweepFee,
          ACCOUNT_FREE_WAIVER_MAX: "500",
          ACCOUNT_ENTITLEMENTS_TOKEN: SANDBOX_ENTITLEMENTS_TOKEN,
        }
      : {}),
  }
}
