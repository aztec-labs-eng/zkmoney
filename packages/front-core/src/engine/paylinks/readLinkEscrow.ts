import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { EscrowRead } from "@obsidion/sdk"
import type { QueryEntry } from "../runtime/query"

/**
 * A link's escrow, read through its `escrowRead` entry: the note behind the amount a claim row shows,
 * and the funding memo its payout carries. The link's own amount is unsigned text anyone can edit,
 * so it is never displayed; the note is the only source. The claimer's row is written before the
 * scanner sees the claim `Transfer`, so it cannot come from the event. Fail-open: a read that throws
 * is logged and never blocks the claim; the row goes unknown-amount and the claim reads the escrow
 * itself. A note other than the one the link was made for is refused, never read as unknown.
 *
 * Await it before the claim dispatches: the claim nullifies this note, and the read registers the
 * escrow in PXE, which collides with the claim's own registration when the two run side by side.
 */
export async function readLinkEscrow(
  entry: Pick<QueryEntry<EscrowRead>, "read">,
): Promise<EscrowRead | undefined> {
  const read = await bestEffort(
    "paylink.noteUnread",
    entry.read().then(
      (escrow) => ({ escrow }),
      (e: unknown) => {
        if (!(e instanceof WalletError && e.code === "paylink.termsMismatch")) throw e
        return { refused: e }
      },
    ),
  )
  if (read && "refused" in read) throw read.refused
  return read?.escrow
}
