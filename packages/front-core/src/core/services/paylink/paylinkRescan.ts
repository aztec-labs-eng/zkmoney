/**
 * Rebuild the creator PAY rows a store lost from the account's own `Transfer` copies. The token
 * delivers each funding transfer to its sender too, and the escrow announces the link in that
 * transfer's meta, so a fresh device gets its active links back — refund material included — from
 * chain alone. Rows the store already holds (by funding tx hash) are left as they are; a spent
 * escrow (claimed or refunded) is skipped, and a link whose note cannot be read yet is retried on
 * the next pass. Pure over injected collaborators.
 */

import type { PaylinkService, TransferEventSource } from "@obsidion/sdk"
import type { PaylinkTransaction } from "src/types"
import type { TransactionStorage } from "../../storages/TransactionStorage"
import { buildTokenInTxService } from "../transactions/TransferEventScanner"
import { logger } from "src/utils/logger"

export interface PaylinkRescanDeps {
  source: Pick<TransferEventSource, "headBlock" | "listIncoming" | "blockTimestampMs">
  accountAddress: string
  paylinkService: Pick<
    PaylinkService,
    "recoverPaylinkFromTransfer" | "isPaylinkClaimed" | "sync_note" | "generatePaymentLink"
  >
  store: Pick<TransactionStorage, "hasTxHash" | "addRecoveredPaylinkTransaction">
  token: { address: string; symbol: string; decimals: number }
  /** First block to scan. Default 1, the lowest PXE accepts. */
  fromBlock?: number
  /** Stands in for a funding tx whose block time cannot be read. Defaults to Date.now. */
  now?: () => number
}

/** The rows created, oldest funding tx first. */
export async function rebuildPaylinks(deps: PaylinkRescanDeps): Promise<PaylinkTransaction[]> {
  const me = deps.accountAddress.toLowerCase()
  const head = await deps.source.headBlock()
  const events = await deps.source.listIncoming(deps.fromBlock ?? 1, head + 1)
  const created: PaylinkTransaction[] = []
  for (const event of [...events].sort((a, b) => a.blockNumber - b.blockNumber)) {
    if (!event.paylinkCreated || event.from.toLowerCase() !== me) continue
    if (await deps.store.hasTxHash(event.txHash)) continue
    const params = await deps.paylinkService.recoverPaylinkFromTransfer(event)
    if (!params) continue
    const spent = await deps.paylinkService.isPaylinkClaimed(
      params.paylinkType,
      params.initHash,
      params.secret,
      params.taggingPublicKey,
    )
    if (spent) continue
    let note
    try {
      note = await deps.paylinkService.sync_note(
        params.paylinkType,
        params.secret,
        params.initHash,
        params.taggingPublicKey,
      )
    } catch (err) {
      logger.warn(`[paylinkRescan] note read deferred for ${event.txHash}:`, err)
      continue
    }
    const { tx, inserted } = await deps.store.addRecoveredPaylinkTransaction({
      txHash: event.txHash,
      flavor: event.paylinkCreated.flavor,
      token: buildTokenInTxService({ ...deps.token, rawAmount: event.amount }),
      timestamp:
        (await deps.source.blockTimestampMs?.(event.blockNumber)) ?? (deps.now ?? Date.now)(),
      blockNumber: event.blockNumber,
      to: params.email,
      payToEmailSecret: params.secret.toString(),
      partialAddress: params.initHash.toString(),
      obsidionAccountAddress: deps.accountAddress,
      tokenAddress: deps.token.address,
      paylink: await deps.paylinkService.generatePaymentLink(params),
      taggingSecret: params.taggingSecret.toString(),
      fromClaimable: note.claimableFrom,
      untilClaimable: note.claimableUntil,
      refundableUntil: note.refundableUntil,
      memo: event.memo,
    })
    if (inserted) created.push(tx)
  }
  return created
}
