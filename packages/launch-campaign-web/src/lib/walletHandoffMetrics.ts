import { ping, type WalletHandoffProps } from "./metrics"

/** Reports a departure to the wallet and the transport it took, before the page leaves. */
export function pingWalletHandoff(props: WalletHandoffProps): void {
  ping("campaign_wallet_handoff", props)
}
