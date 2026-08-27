/**
 * Pure builders for the sandbox `.env.*` files the deploy script writes. Split from
 * deploySandboxOxide.ts so their unit test does not import the deploy path's Aztec/artifact
 * dependency tree.
 */

export function envFile(entries: Record<string, string | undefined>): string {
  return (
    Object.entries(entries)
      .filter((entry): entry is [string, string] => Boolean(entry[1]))
      .map(([key, value]) => `${key}=${value}`)
      .join("\n") + "\n"
  )
}

export function accountServiceSandboxEnv(values: {
  port: string
  configServiceBaseUrl: string
  l1RpcUrl: string
  domainOwnerPrivateKey: string
  /** Set when the sandbox manifest carries a RegistrationController: the standard SignedTerms
   *  schedule is then required at boot (no silent-free fallback). */
  registrationTerms?: { min: string; fee: string }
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
        }
      : {}),
  }
}
