import type { ClaimFpcAllowanceNote } from "@obsidion/sdk"

/** The AZTEC the current allowance has spent, in base units, by what spent it. */
export interface AllowanceUsage {
  /** Batches the user started: sends, payment links, withdrawals. */
  yours: bigint
  /** Batches that published a deposit address, most of them in the background. */
  depositAddresses: bigint
}

/** The notes of the allowance held now. A refill stamps a later `refilledAt` on every note after it. */
export function currentAllowanceNotes(
  notes: readonly ClaimFpcAllowanceNote[],
): ClaimFpcAllowanceNote[] {
  if (notes.length === 0) return []
  const current = notes.reduce((max, note) => (note.refilledAt > max ? note.refilledAt : max), 0n)
  return notes.filter((note) => note.refilledAt === current)
}

/**
 * Each note holds less than the note before it (`allowance` before the first), and the drop is what
 * the tx that wrote it cost.
 */
export function allowanceUsage(
  notes: readonly ClaimFpcAllowanceNote[],
  allowance: bigint,
  broadcastTxs: ReadonlySet<string>,
): AllowanceUsage {
  const usage: AllowanceUsage = { yours: 0n, depositAddresses: 0n }
  let previous = allowance
  const fullestFirst = currentAllowanceNotes(notes).sort((a, b) =>
    a.available === b.available ? 0 : a.available > b.available ? -1 : 1,
  )
  for (const note of fullestFirst) {
    const spent = previous - note.available
    previous = note.available
    if (broadcastTxs.has(note.txHash)) usage.depositAddresses += spent
    else usage.yours += spent
  }
  return usage
}
