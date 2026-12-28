/**
 * Pure builders for the sandbox `.env.*` files the deploy script writes. Split from
 * deploySandboxOxide.ts so their unit test does not import the deploy path's Aztec/artifact
 * dependency tree.
 */

import type { SandboxRelay } from "./sandboxManifest.js"
import type { SandboxRegistrationAmounts } from "./sandboxRegistration.js"

/**
 * Sandbox paylink threshold. It must exceed the slice a ticket registration burns — sweep fee 0.5,
 * bridge remainder 0.01, withdrawal fee 0.2, prover tip 1 — with room for the recipient; the
 * account service refuses to boot otherwise.
 */
export const SANDBOX_GOLDEN_TICKET_THRESHOLD = "3000000000000000000"

/**
 * L1 through `dev-env/fee-history-proxy.mjs`: a relayer prices its claims from a day of base fees,
 * and anvil alone refuses the older ones.
 */
export const FEE_HISTORY_RPC_URL = "http://localhost:8547"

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
  }
}

/** The env of aztec-relay's relayer for one relay deployment. The relayer runs from its runner's directory. */
export function relayerSandboxEnv(values: {
  l1RpcUrl: string
  aztecNodeUrl: string
  relay: SandboxRelay
  /** The enclave that signs the finalization of each Oxide withdrawal. */
  enclaveUrl: string
  relayerKey: string
}): Record<string, string> {
  return {
    L1_RPC_URL: values.l1RpcUrl,
    AZTEC_NODE_URL: values.aztecNodeUrl,
    RELAY_LEDGER: values.relay.relayLedger,
    RELAY_VAULT: values.relay.relayVault,
    OXIDE_ENCLAVE_URL: values.enclaveUrl,
    OXIDE_WITHDRAWER: values.relay.oxideWithdrawer,
    RELAYER_PRIVATE_KEY: values.relayerKey,
    // A ledger's requests are of one chain, so each ledger has a state file of its own.
    RELAYER_STATE_PATH: `state/relayer.${values.relay.relayLedger.slice(2, 10).toLowerCase()}.json`,
  }
}
