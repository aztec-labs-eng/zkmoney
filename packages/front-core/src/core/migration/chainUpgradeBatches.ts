import type { OxideEnvTuple } from "@obsidion/core/types"
import { depositAmounts } from "../services/deposits/depositAmounts"
import type { SIPADepositRecord } from "../services/deposits/SIPADepositStore"
import type { UpgradeBatchItem } from "./upgradeActivity"

/**
 * Each retired deployment's withdrawal executor, lowercase, to the run its payouts group under. A
 * portal pays every refund and withdrawal out through its own executor, so each deposit an upgrade
 * brings names that executor as its funder.
 */
export function upgradeFunders(
  retired: readonly Pick<OxideEnvTuple, "portal" | "plainWithdrawalExecutor">[],
): ReadonlyMap<string, string> {
  return new Map(
    retired.flatMap((tuple) =>
      tuple.plainWithdrawalExecutor
        ? [
            [
              tuple.plainWithdrawalExecutor.toLowerCase(),
              `chain-upgrade/${tuple.portal.toLowerCase()}`,
            ],
          ]
        : [],
    ),
  )
}

/**
 * An upgrade's batches read off its deposits alone, for a device that holds none of the run's
 * records: one batch per deposit a retired executor funded, one run per source. `known` holds the
 * addresses this device's own runs pay; those stay theirs.
 */
export function chainUpgradeBatches(
  records: readonly SIPADepositRecord[],
  funders: ReadonlyMap<string, string>,
  known: ReadonlySet<string>,
): UpgradeBatchItem[] {
  const runs = new Map<string, SIPADepositRecord[]>()
  for (const record of records) {
    const run = record.fundingFromAddress && funders.get(record.fundingFromAddress.toLowerCase())
    if (!run || known.has(record.sipaAddress.toLowerCase())) continue
    if (record.intent && record.intent !== "metadata") continue
    runs.set(run, [...(runs.get(run) ?? []), record])
  }
  return [...runs].flatMap(([run, deposits]) => {
    deposits.sort((a, b) => a.startTime - b.startTime)
    let index = 0
    return deposits.map((record): UpgradeBatchItem => {
      const first = record.intent === "metadata"
      return {
        run,
        id: first ? `first-${record.sipaAddress.toLowerCase()}` : `remaining-${index++}`,
        first,
        recipient: record.sipaAddress,
        amount: String(depositAmounts(record, record.tokenDecimals).grossAtomic),
        // The relayer tip leaves before the deposit, so nothing on the destination records it.
        exitFee: "0",
        ...(record.fee == null ? {} : { depositFee: record.fee }),
        state: "received",
        approved: true,
        startTime: record.startTime,
        inferred: true,
      }
    })
  })
}
