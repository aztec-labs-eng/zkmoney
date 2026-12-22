import { depositAmounts } from "../services/deposits/depositAmounts"
import { isUnfundedSipaDeposit, type SipaDeposit } from "../../engine/deposits/sipaDeposits"
import type { UpgradeBatchItem } from "./upgradeActivity"

export const chainUpgradeRun = (portal: string) => `chain-upgrade/${portal.toLowerCase()}`

function destinationOf(record: SipaDeposit): string {
  return (
    record.sweeps?.at(-1)?.portal ??
    record.pendingSweeps?.[0]?.portal ??
    record.direct?.portal ??
    record.rowToken ??
    record.tokenAddress ??
    ""
  )
}

export function chainUpgradeBatches(
  records: readonly SipaDeposit[],
  known: ReadonlySet<string>,
): UpgradeBatchItem[] {
  const runs = new Map<string, number>()
  return records
    .filter((record) => record.direct && !known.has(record.sipaAddress.toLowerCase()))
    .sort((a, b) => a.startTime - b.startTime)
    .map((record) => {
      const run = chainUpgradeRun(destinationOf(record))
      const index = runs.get(run) ?? 0
      runs.set(run, index + 1)
      return {
        run,
        id: `remaining-${index}`,
        recipient: record.sipaAddress,
        amount:
          record.direct!.expected ??
          String(depositAmounts(record, record.tokenDecimals).grossAtomic),
        state: isUnfundedSipaDeposit(record) ? "sent" : "received",
        approved: true,
        startTime: record.startTime,
        inferred: true,
      }
    })
}
