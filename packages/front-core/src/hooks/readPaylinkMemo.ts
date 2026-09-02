import type { ContractName, PaylinkParams, PaylinkService } from "@obsidion/sdk"

/**
 * The memo escrowed in a paylink's note, for the claim row. The claimer's own row is written before
 * the scanner sees the claim `Transfer`, so it cannot come from the event. Fail-open: a note read
 * that throws never blocks the claim.
 */
export async function readPaylinkMemo(
  service: PaylinkService,
  paylinkType: ContractName,
  params: PaylinkParams,
): Promise<string | undefined> {
  try {
    const note = await service.sync_note(
      paylinkType,
      params.secret,
      params.initHash,
      params.taggingPublicKey,
    )
    return note.memo
  } catch {
    return undefined
  }
}
