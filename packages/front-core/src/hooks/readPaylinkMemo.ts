import type { ContractName, PaylinkParams, PaylinkService } from "@obsidion/sdk"
import { TxLifecycleService } from "src/core"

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

/**
 * Lands the memo on an already-written claim row once the note read settles. Call it after the
 * claim has dispatched: the read registers the escrow in PXE, and running it beside the claim's own
 * registration collides in the PXE store. Never awaited; a miss leaves the row memo-less.
 */
export function patchClaimRowMemo(
  service: PaylinkService,
  paylinkType: ContractName,
  params: PaylinkParams,
  queueId: string,
): void {
  void readPaylinkMemo(service, paylinkType, params).then((memo) => {
    if (memo) void TxLifecycleService.getInstance().patchPaylinkSynthRow(queueId, { memo })
  })
}
