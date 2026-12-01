import type { RecoveryReads } from "@obsidion/front-core"

/** The recovery reads of a chain that holds no account record and no backup pointer. */
export const noRecoveryReads: RecoveryReads = {
  record: async () => undefined,
  pointer: async () => undefined,
  credentials: async () => [],
}
