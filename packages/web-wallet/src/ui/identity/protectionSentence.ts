import type { ProtectionLevel } from "@obsidion/passkey-web"
import { fmt } from "../../lib/fmt"
import copy from "@obsidion/wallet-features/identity/protectionSentence.copy"

/**
 * What the level means for this account, in one sentence: Settings' Account protection card and the
 * sign-up's passkey-ready card share it.
 */
export function protectionSentence({
  level,
  passkeys,
  manager,
  securityKey,
}: {
  level: ProtectionLevel
  passkeys: number
  securityKey: boolean
  manager?: string | undefined
}): string {
  if (level === "excellent") return fmt(copy.excellent, { count: passkeys })
  if (level === "poor") return securityKey ? copy.poor : copy.poorDevice
  return manager ? fmt(copy.good, { manager }) : copy.goodUnknown
}
