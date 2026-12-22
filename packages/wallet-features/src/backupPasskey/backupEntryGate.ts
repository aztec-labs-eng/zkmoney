export interface EntryReads<L> {
  links: L | "unreadable" | undefined
  adopted: boolean
  moves: { loaded: boolean; failed: boolean }
  withdrawalsHydrated: boolean
  holdingsPending: boolean
  synced: boolean
  replayed: boolean
}

export function gatedLinks<L extends object>(reads: EntryReads<L>): L | "checking" | "unreadable" {
  const { links, moves } = reads
  if (links === "unreadable" || moves.failed) return "unreadable"
  const loaded =
    reads.withdrawalsHydrated && !reads.holdingsPending && moves.loaded && reads.adopted
  return reads.synced && reads.replayed && loaded && links !== undefined ? links : "checking"
}
