// WebAuthn Relying Party for iOS passkeys. auth.zk.money is the RP domain
// where every passkey credential is stored; recovery.zk.money and the iOS app
// bundle are granted access via the RP's related-origins file and the
// Associated Domains entitlement (served by packages/auth-web).
export const PASSKEY_RP_ID = "auth.zk.money"
export { PASSKEY_RP_NAME } from "@obsidion/core/constants"
