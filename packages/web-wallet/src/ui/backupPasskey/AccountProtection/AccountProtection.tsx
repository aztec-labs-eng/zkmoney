import { ProtectionCard } from "@obsidion/web-ds"
import levels from "@obsidion/wallet-features/identity/protectionLevels.copy"
import { protectionSentence } from "@obsidion/wallet-features/identity/protectionSentence"
import { useProtection } from "../useProtection"
import copy from "@obsidion/wallet-features/backupPasskey/AccountProtection/AccountProtection.copy"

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
