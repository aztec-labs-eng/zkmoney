import { ProtectionCard } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import levels from "@obsidion/wallet-features/backupPasskey/protectionLevels.copy"
import type { Protection } from "@obsidion/wallet-features/backupPasskey/protection"
import { useProtection } from "../useProtection"
import copy from "@obsidion/wallet-features/backupPasskey/AccountProtection/AccountProtection.copy"

function sentence({ level, passkeys, manager, securityKey }: Protection): string {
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
      {sentence(protection)}
    </ProtectionCard>
  )
}
