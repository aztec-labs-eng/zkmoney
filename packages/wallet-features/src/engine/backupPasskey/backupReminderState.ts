import { memoryStore } from "@obsidion/front-core/headless"

/** The page's reminder state. */
export const pageBackupReminder = () => ({
  /**
   * Set when the Passkeys sheet reads more than one key on the account. Held for the page, which
   * serves one account; the next sign-in here writes the chain's key set to the record.
   */
  seenOnChain: memoryStore(false),
})

export type BackupReminder = ReturnType<typeof pageBackupReminder>
