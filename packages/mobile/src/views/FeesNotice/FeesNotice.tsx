import { Notice } from "@obsidion/mobile-ds"
import shared from "@obsidion/wallet-features/fees/HighGasNotice.copy"
import { copy } from "./FeesNotice.copy"

/**
 * Wallet's notice while network fees are above what the ClaimFPC pays, as the web wallet's Home
 * says it. The node would refuse a payment then, so the page refuses one before its passkey.
 */
export function FeesNotice() {
  return <Notice icon="alert" tone="warn" title={shared.l2Fees.title} body={copy.body} />
}
