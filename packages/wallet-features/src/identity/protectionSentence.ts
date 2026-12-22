import type { ProtectionLevel } from "./protectionLevel"
import { fmt } from "../fmt"
import copy from "./protectionSentence.copy"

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
