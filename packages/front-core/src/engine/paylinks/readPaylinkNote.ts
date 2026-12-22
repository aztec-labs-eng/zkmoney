import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { PaylinkNoteView, PaylinkParams, PaylinkService } from "@obsidion/sdk"

export async function readPaylinkNote(
  service: PaylinkService,
  params: PaylinkParams,
): Promise<PaylinkNoteView | undefined> {
  const read = await bestEffort(
    "paylink.noteUnread",
    service.sync_note(params).then(
      (note) => ({ note }),
      (e: unknown) => {
        if (!(e instanceof WalletError && e.code === "paylink.termsMismatch")) throw e
        return { refused: e }
      },
    ),
  )
  if (read && "refused" in read) throw read.refused
  return read?.note
}
