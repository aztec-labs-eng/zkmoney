/**
 * Pure builders for the sandbox `.env.*` files the deploy script writes. Split from
 * deploySandboxOxide.ts so their unit test does not import the deploy path's Aztec/artifact
 * dependency tree.
 */

import type { SandboxRegistrationAmounts } from "./sandboxRegistration.js"

/**
 * Sandbox paylink threshold. It must exceed the slice a ticket registration burns — sweep fee 0.5,
 * bridge remainder 0.01, processor tip 0.1, prover tip 1 — with room for the recipient; the
 * account service refuses to boot otherwise.
 */
export const SANDBOX_GOLDEN_TICKET_THRESHOLD = "3000000000000000000"

/** Who funds the sandbox's link SIPAs: anvil's first account. Only its links buy a ticket. */
export const SANDBOX_LINK_FUNDER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"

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
  registrationTerms?: SandboxRegistrationAmounts
  /**
   * Paylink golden ticket threshold; unset leaves the route unmounted. The service takes the token
   * and node from the sandbox profile.
   */
  goldenTicketThreshold?: string
  /** Link SIPA tickets; unset leaves the route unmounted. `funders` is a comma-separated list. */
  linkTicket?: { factory: string; token: string; threshold: string; funders: string }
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
          ACCOUNT_REGISTRATION_MIN: String(values.registrationTerms.min),
          ACCOUNT_REGISTRATION_FEE: String(values.registrationTerms.fee),
          ACCOUNT_REGISTRATION_SWEEP_FEE: String(values.registrationTerms.sweepFee),
          ACCOUNT_REGISTRATION_EARNED_MIN: String(values.registrationTerms.earnedMin),
          ACCOUNT_REGISTRATION_EARNED_FEE: String(values.registrationTerms.sweepFee),
          ACCOUNT_FREE_WAIVER_MAX: "500",
          // What a ticket buys out of that cap: the sweep fee and no opening minimum.
          ACCOUNT_GOLDEN_TICKET_FEE: String(values.registrationTerms.sweepFee),
          ACCOUNT_GOLDEN_TICKET_MIN: "0",
        }
      : {}),
    ...(values.goldenTicketThreshold
      ? { ACCOUNT_GOLDEN_TICKET_THRESHOLD: values.goldenTicketThreshold }
      : {}),
    ...(values.linkTicket
      ? {
          ACCOUNT_LINK_SIPA_FACTORY: values.linkTicket.factory,
          ACCOUNT_LINK_TICKET_TOKEN: values.linkTicket.token,
          ACCOUNT_LINK_TICKET_THRESHOLD: values.linkTicket.threshold,
          ACCOUNT_LINK_TICKET_FUNDERS: values.linkTicket.funders,
        }
      : {}),
  }
}
