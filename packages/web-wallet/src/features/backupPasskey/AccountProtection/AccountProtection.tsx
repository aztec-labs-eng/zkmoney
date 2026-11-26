import { ProtectionCard } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import levels from "../protectionLevels.copy"
import type { Protection } from "../protection"
import { useProtection } from "../useProtection"
import copy from "./AccountProtection.copy"

/** What the level means for this account, in one sentence. */
export function protectionSentence({
  level,
  passkeys,
  manager,
  securityKey,
}: Pick<Protection, "level" | "passkeys" | "securityKey"> & {
  manager?: string | undefined
}): string {
  if (level === "excellent") return fmt(copy.excellent, { count: passkeys })
  if (level === "poor") return securityKey ? copy.poor : copy.poorDevice
  return manager ? fmt(copy.good, { manager }) : copy.goodUnknown
}

/**
 * The Passkeys sheet's Account protection card, open: `passkeys` is the count the sheet read off
 * the chain.
 */
export function AccountProtection({ passkeys }: { passkeys?: number }) {
  const protection = useProtection(passkeys)
  if (!protection) return null
  return (
    <ProtectionCard
      level={protection.level}
      title={copy.title}
      levelLabel={levels[protection.level]}
      defaultOpen
      testId="account-protection"
    >
      {protectionSentence(protection)}
    </ProtectionCard>
  )
}
