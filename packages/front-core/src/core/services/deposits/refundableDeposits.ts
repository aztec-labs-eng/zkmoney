/**
 * Refundable-deposit enumeration for the v4→v5 migration: swept-but-never-claimed SIPA deposits
 * eligible for the frozen-deposit refund (`MigrationService.exitFrozenDeposit`). Sources are the
 * persisted records (`messageSecret`) and durable L1 log reads — never L2 broadcaster notes,
 * which may sit in unproven blocks at freeze time. Pure: records and pre-bound L1 readers are
 * injected.
 *
 * v1 cannot distinguish frozen-deposit from unprocessed-deposit eligibility (needs the freeze
 * archive), so the output is a superset: a near-freeze sweep may fail its proof build.
 */
import type { SIPADepositPhase, SIPADepositRecord } from "./SIPADepositStore"

/**
 * L1 log readers, pre-bound to their client/portal by the caller (the sdk's `readSweepEvents` /
 * `readDepositMessageKey` shapes).
 */
export interface RefundDepositL1Reads<TFr> {
  readSweepEvents(
    sipaAddress: string,
  ): Promise<ReadonlyArray<{ index: bigint; amount: bigint; txHash: string; blockNumber?: bigint }>>
  readDepositMessageKey(sweepTxHash: string, inboxIndex: bigint): Promise<TFr | null>
}

/**
 * One swept-but-unclaimed deposit's per-deposit proof inputs. Caller policy (l1Recipient,
 * processorTip, token, recipient key material) stays out of this shape.
 */
export interface RefundableDeposit<TFr> {
  sipaAddress: string
  l2Recipient: string
  /** Fr hex, as persisted on the record. */
  messageSecret: string
  messageKey: TFr
  /** The sweep's inbox leaf index — the `Deposit` event's leaf index. */
  messageLeafIndex: bigint
  /** Net amount the sweep escrowed in the portal (gross − fee) — what the refund proof must claim. */
  amount: bigint
  /** The sweep's L1 block, when the reader supplies it — the inbox sibling-path scan anchor. */
  sweepBlockNumber?: bigint
}

/**
 * A frozen-deposit refund exists only behind a confirmed sweep. `claimed` stays scanned: a
 * topped-up SIPA is re-swept without a new broadcast, so a terminal record can still hold
 * unclaimed sweep indexes — the `claimedInboxIndexes` dedup filters the spent ones.
 */
export function isSweptDepositRecord(record: SIPADepositRecord): boolean {
  const phase: SIPADepositPhase = record.phase
  if (phase === "pendingClaim" || phase === "claimed") return true
  return phase === "sweeping" && !!record.sweepTxHash
}

/**
 * Enumerate refund-input sets at (record × unclaimed `Sweep` index) granularity for `records`
 * bound to `recipientL2Address`, deduped against each record's `claimedInboxIndexes`. Per-record
 * and per-sweep failures are isolated — one bad SIPA must not hide the rest.
 */
export async function enumerateRefundableDeposits<TFr>(args: {
  records: readonly SIPADepositRecord[]
  l1Reads: RefundDepositL1Reads<TFr>
  recipientL2Address: string
  /**
   * Migration mode: treat locally-claimed sweep indexes as candidates too. At portal freeze the
   * local claim state can lie — a claim consumed only in unproven history is erased on-chain —
   * so migration-time callers classify by ATTEMPTING the refund, not by trusting records.
   * Default (false) keeps the dedup for normal claim-sync callers.
   */
  includeLocallyClaimed?: boolean
  /**
   * Rethrow L1 read failures instead of isolating them. Migration-time enumeration must never
   * present a partial view as complete; claim-sync (default) keeps the per-record isolation.
   */
  readErrorsThrow?: boolean
  /**
   * Called per sweep whose L1 message key reads back null — the deposit is real but unprovable
   * from here. Lets migration-time callers name it instead of dropping it.
   */
  onUnreadableMessageKey?: (sipaAddress: string) => void
}): Promise<RefundableDeposit<TFr>[]> {
  const recipient = args.recipientL2Address.toLowerCase()
  const out: RefundableDeposit<TFr>[] = []

  for (const record of args.records) {
    if (record.recipientL2Address.toLowerCase() !== recipient) continue
    // The local phase gate is a cheap pre-filter for normal claim-sync. In migration mode it can
    // strand value — a sweep-in-flight or un-advanced record is still refundable if L1 shows a
    // Sweep — so skip it and let readSweepEvents (below) be the authority. messageSecret is a real
    // proof input, so it stays required in both modes.
    if (!args.includeLocallyClaimed && !isSweptDepositRecord(record)) continue
    if (!record.messageSecret) continue

    // Read-sweeps → dedup-vs-claimedInboxIndexes → read-message-key mirrors the claim path in
    // syncSipaDeposits (wallet-mobile sipaClaims.ts); that path claims + stores, this one only
    // collects proof inputs.
    let sweeps: Awaited<ReturnType<RefundDepositL1Reads<TFr>["readSweepEvents"]>>
    try {
      sweeps = await args.l1Reads.readSweepEvents(record.sipaAddress)
    } catch (err) {
      if (args.readErrorsThrow) throw err
      continue
    }
    const claimed = new Set(args.includeLocallyClaimed ? [] : (record.claimedInboxIndexes ?? []))
    for (const sweep of sweeps) {
      if (claimed.has(sweep.index.toString())) continue
      let messageKey: TFr | null
      try {
        messageKey = await args.l1Reads.readDepositMessageKey(sweep.txHash, sweep.index)
      } catch (err) {
        if (args.readErrorsThrow) throw err
        continue
      }
      if (messageKey === null) {
        args.onUnreadableMessageKey?.(record.sipaAddress)
        continue
      }
      out.push({
        sipaAddress: record.sipaAddress,
        l2Recipient: record.recipientL2Address,
        messageSecret: record.messageSecret,
        messageKey,
        messageLeafIndex: sweep.index,
        amount: sweep.amount,
        sweepBlockNumber: sweep.blockNumber,
      })
    }
  }
  return out
}
