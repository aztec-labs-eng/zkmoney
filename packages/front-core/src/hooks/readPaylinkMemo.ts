import type { ContractName, PaylinkParams, PaylinkService } from "@obsidion/sdk"
import { TxLifecycleService } from "src/core"

/**
 * The creator's memo, read off the escrow's funding `Transfer` event, for the claim row. The
 * claimer's own row is written before the scanner sees the claim `Transfer`, so it cannot come from
 * that event. Fail-open: a read that throws never blocks the claim.
 */
export async function readPaylinkMemo(
  service: PaylinkService,
  paylinkType: ContractName,
  params: PaylinkParams,
): Promise<string | undefined> {
  try {
    return (await service.readDepositMeta(paylinkType, params))?.memo
  } catch {
    return undefined
  }
}

/**
 * Lands the memo on an already-written claim row once the note read settles. Never awaited: the
 * read must not sit between the row and the cancel gate, and a miss leaves the row memo-less.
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
