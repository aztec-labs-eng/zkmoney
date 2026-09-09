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
      undefined,
      params.escrowInterfaceId,
    )
    return note.memo
  } catch {
    return undefined
  }
}

/**
 * Lands the memo on the pre-submit claim row. Await it before the claim dispatches: the claim
 * nullifies the note this reads, and the read registers the escrow in PXE, which collides with the
 * claim's own registration when the two run side by side. A miss leaves the row memo-less.
 */
export async function patchClaimRowMemo(
  service: PaylinkService,
  paylinkType: ContractName,
  params: PaylinkParams,
  queueId: string,
): Promise<void> {
  const memo = await readPaylinkMemo(service, paylinkType, params)
  if (memo) await TxLifecycleService.getInstance().patchPaylinkSynthRow(queueId, { memo })
}
