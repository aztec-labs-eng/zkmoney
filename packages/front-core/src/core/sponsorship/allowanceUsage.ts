import type { ClaimFpcSubscriptionNote } from "@obsidion/sdk"

export interface AllowanceUsage {
  yours: number
  depositAddresses: number
}

export function currentAllowanceNotes(
  notes: readonly ClaimFpcSubscriptionNote[],
): ClaimFpcSubscriptionNote[] {
  if (notes.length === 0) return []
  const current = notes.reduce((max, note) => (note.refilledAt > max ? note.refilledAt : max), 0n)
  return notes.filter((note) => note.refilledAt === current)
}

export function allowanceUsage(
  notes: readonly ClaimFpcSubscriptionNote[],
  maxTx: number,
  broadcastTxs: ReadonlySet<string>,
): AllowanceUsage {
  const usage: AllowanceUsage = { yours: 0, depositAddresses: 0 }
  let previous = maxTx
  for (const note of currentAllowanceNotes(notes).sort((a, b) => b.uses - a.uses)) {
    const spent = previous - note.uses
    previous = note.uses
    if (broadcastTxs.has(note.txHash)) usage.depositAddresses += spent
    else usage.yours += spent
  }
  return usage
}
