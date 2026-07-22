// WebAuthn Relying Party for iOS passkeys, scoped per network: mainnet
// credentials live under auth.zk.money, testnet/sandbox under
// auth.test.zk.money. recovery.zk.money and the iOS app bundle are granted
// access via the RP's related-origins file and the Associated Domains
// entitlement (both RP hosts are served by packages/auth-web).
import { Network } from "@obsidion/core/constants"
import { NETWORK } from "@/network"

export const PASSKEY_RP_ID_BY_NETWORK: Record<Network, string> = {
  [Network.MAINNET]: "auth.zk.money",
  [Network.TESTNET]: "auth.test.zk.money",
  [Network.SANDBOX]: "auth.test.zk.money",
}

export const PASSKEY_RP_ID = PASSKEY_RP_ID_BY_NETWORK[NETWORK]
export const PASSKEY_RP_NAME = "zk.money"
