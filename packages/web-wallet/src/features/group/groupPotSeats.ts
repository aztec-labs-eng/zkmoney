import type { PublishedPotKey } from "@obsidion/front-core"
import type { GroupMember } from "./groupStore"

export interface GroupPotSeat {
  tag: string
  address: string
  signerPubkey: string
}

/**
 * Who a group pot can seat now. A joined member brings the key and address their join stated;
 * anyone else is seated from their published key at their Registry address; the rest wait.
 */
export function groupPotSeats(
  others: GroupMember[],
  published: Record<string, PublishedPotKey>,
): { seats: GroupPotSeat[]; waiting: GroupMember[] } {
  const seats: GroupPotSeat[] = []
  const waiting: GroupMember[] = []
  for (const m of others) {
    const key = published[m.tag]
    if (m.signerPubkey && m.address) {
      seats.push({ tag: m.tag, address: m.address, signerPubkey: m.signerPubkey })
    } else if (key) {
      seats.push({ tag: m.tag, address: key.l2Address, signerPubkey: key.pubkey })
    } else {
      waiting.push(m)
    }
  }
  return { seats, waiting }
}
