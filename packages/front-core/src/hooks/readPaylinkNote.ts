import type { ContractName, PaylinkNoteView, PaylinkParams, PaylinkService } from "@obsidion/sdk"

/**
 * The escrow note behind a paylink — the amount and memo the claim row shows. The link's own amount
 * is unsigned text anyone can edit, so it is never displayed; the note is the only source. The
 * claimer's row is written before the scanner sees the claim `Transfer`, so it cannot come from the
 * event. Fail-open: a note read that throws never blocks the claim; the row goes unknown-amount.
 *
 * Await it before the claim dispatches: the claim nullifies this note, and the read registers the
 * escrow in PXE, which collides with the claim's own registration when the two run side by side.
 */
export async function readPaylinkNote(
  service: PaylinkService,
  paylinkType: ContractName,
  params: PaylinkParams,
): Promise<PaylinkNoteView | undefined> {
  try {
    return await service.sync_note(
      paylinkType,
      params.secret,
      params.initHash,
      params.taggingPublicKey,
      undefined,
      params.escrowInterfaceId,
    )
  } catch {
    return undefined
  }
}

/** Claim-row figures from the note; an unknown-amount row when the read missed. */
export function claimRowAmount(
  note: PaylinkNoteView | undefined,
  decimals: number,
): { amount: number; hasUnknownAmount: boolean } {
  return note?.amount != null
    ? { amount: Number(note.amount) / 10 ** decimals, hasUnknownAmount: false }
    : { amount: 0, hasUnknownAmount: true }
}
