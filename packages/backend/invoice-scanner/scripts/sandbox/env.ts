/**
 * The env a sandbox run needs, applied before `app.ts` reads any of it. dotenv keeps whatever the
 * process already holds, so a value set here beats `.env.local`; a value the shell set beats this.
 */

import { fileURLToPath } from "node:url"

/** The corpus key set the mail extension signs its demo invoice with. */
export const DEFAULT_DKIM_KEYS_FILE = fileURLToPath(
  new URL("../../../../mail-extension/test/fixtures/corpus/keys.json", import.meta.url),
)

export function applySandboxEnv(): void {
  const walletOrigin = process.env.INVOICE_SCANNER_WALLET_ORIGIN?.trim() || "http://localhost:5173"
  const defaults: Record<string, string> = {
    IS_TEST_MODE: "true",
    INVOICE_SCANNER_SANDBOX_DEPOSITOR: "1",
    INVOICE_SCANNER_CONFIG_PROFILE_URL: "http://localhost:8083/profiles/sandbox.json",
    INVOICE_SCANNER_WALLET_ORIGIN: walletOrigin,
    // The SDK builds every payment link on this at import time.
    PAYLINK_DOMAIN: walletOrigin,
    INVOICE_SCANNER_DKIM_KEYS_FILE: DEFAULT_DKIM_KEYS_FILE,
  }
  for (const [key, value] of Object.entries(defaults)) process.env[key] ??= value
  // Bank payouts off, whatever `.env.local` says: with Bridge configured the pay router refuses
  // every invoice it cannot pay to a bank, and a sandbox pays to a wallet. INVOICE_SCANNER_SANDBOX_PAYOUTS=1
  // keeps Bridge on so the depositor funds each transfer's deposit address over L2->L1.
  if (process.env.INVOICE_SCANNER_SANDBOX_PAYOUTS !== "1")
    process.env.INVOICE_SCANNER_BRIDGE_API_KEY = ""
}
