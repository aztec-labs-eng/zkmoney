import { ping, type WalletHandoffProps } from "./metrics"

/** Reports a departure to the wallet. Callers report, then hand off, so the hand-off transport can
 * change without changing the count. */
export function pingWalletHandoff(props: WalletHandoffProps): void {
  ping("campaign_wallet_handoff", props)
}
