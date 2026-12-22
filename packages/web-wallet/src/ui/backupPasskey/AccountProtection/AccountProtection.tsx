import { ProtectionCard } from "@obsidion/web-ds"
import levels from "@obsidion/wallet-features/identity/protectionLevels.copy"
import { protectionSentence } from "@obsidion/wallet-features/identity/protectionSentence"
import { useProtection } from "../useProtection"
import copy from "@obsidion/wallet-features/backupPasskey/AccountProtection/AccountProtection.copy"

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
