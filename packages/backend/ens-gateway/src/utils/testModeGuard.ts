/**
 * Startup guard for the `IS_TEST_MODE` signature bypass (R-SEC5).
 *
 * `IS_TEST_MODE` disables signature verification on registration endpoints so
 * local/sandbox tests aren't blocked. If it ever reaches a networked tier
 * (testnet/mainnet) it becomes an auth bypass: anyone could register a stealth
 * address against any tag. This guard throws at boot when test mode is set on a
 * non-sandbox network, so a misconfigured deploy fails fast instead of silently
 * running unauthenticated.
 */

import { Network } from "@obsidion/core/constants"

/**
 * Throw if `IS_TEST_MODE` is enabled on any network other than sandbox.
 *
 * @param isTestMode  the resolved `config.IS_TEST_MODE`
 * @param network     the active network (`process.env.NETWORK`, defaulting to sandbox)
 */
export function assertTestModeAllowed(isTestMode: boolean, network: string): void {
  if (isTestMode && network !== Network.SANDBOX) {
    throw new Error(
      `[security] IS_TEST_MODE is enabled on network "${network}". The signature ` +
        `bypass is only permitted on the "${Network.SANDBOX}" network — refusing to ` +
        `start a networked tier with authentication disabled.`,
    )
  }
}
