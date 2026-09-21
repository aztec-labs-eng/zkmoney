/**
 * Pure builders for the sandbox `.env.*` files the deploy script writes. Split from
 * deploySandboxOxide.ts so their unit test does not import the deploy path's Aztec/artifact
 * dependency tree.
 */

/**
 * Sandbox paylink threshold. It must exceed the slice a reduced registration burns — sweep fee 0.5,
 * bridge remainder 0.01, processor tip 0.1, prover tip 1 — with room for the recipient; the
 * account service refuses to boot otherwise.
 */
export const SANDBOX_GOLDEN_TICKET_THRESHOLD = "3000000000000000000"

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
  /** Reduced schedule: sweep-only fee, no opening min on the SIPA. */
  waivedTerms?: { min: string; fee: string }
  /** The sweep fee the RegistrationSIPA was deployed with: the floor the reduced fee must reach. */
  registrationSweepFee?: string
  /** Cap on reduced-schedule grants. 0 (unset) quotes every name the standard fee. */
  reducedTermsMax?: string
  /** Paylink golden ticket: all four together, or the route stays unmounted. */
  goldenTicket?: { threshold: string; token: string; classIds: string; nodeUrl: string }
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
    ...(values.waivedTerms
      ? {
          ACCOUNT_WAIVED_REGISTRATION_MIN: values.waivedTerms.min,
          ACCOUNT_WAIVED_REGISTRATION_FEE: values.waivedTerms.fee,
        }
      : {}),
    ...(values.registrationSweepFee
      ? { ACCOUNT_REGISTRATION_SWEEP_FEE: values.registrationSweepFee }
      : {}),
    ...(values.reducedTermsMax ? { ACCOUNT_FREE_WAIVER_MAX: values.reducedTermsMax } : {}),
    ...(values.goldenTicket
      ? {
          ACCOUNT_GOLDEN_TICKET_THRESHOLD: values.goldenTicket.threshold,
          ACCOUNT_GOLDEN_TICKET_TOKEN: values.goldenTicket.token,
          ACCOUNT_GOLDEN_TICKET_CLASS_IDS: values.goldenTicket.classIds,
          ACCOUNT_AZTEC_NODE_URL: values.goldenTicket.nodeUrl,
        }
      : {}),
  }
}
