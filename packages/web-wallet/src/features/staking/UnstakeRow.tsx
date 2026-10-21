import { ActivityListRow, type StatusLabel } from "@obsidion/web-ds"
import type { UnstakeRecord } from "@obsidion/front-core"
import { rowTimestamp, usdAtomic } from "../../ui/format"
import type { ActivityEntry } from "../../ui/screens/useActivityEntries"
import type { UnstakeView } from "./unstakeGateway"

/** Every part reached the balance. */
export const isUnstakeSettled = (record: UnstakeRecord) =>
  record.phase === "done" || (record.legs.length > 0 && record.legs.every((leg) => leg.settled))

/** A failed unstake moved nothing, unless an earlier attempt already paid a part. */
const isUnstakeFailed = (record: UnstakeRecord) =>
  record.phase === "failed" && !record.legs.some((leg) => leg.settled)

/** What reached the balance once settled; until then, what the parts were priced at. */
export function unstakeAmount(record: UnstakeRecord): bigint {
  if (isUnstakeSettled(record))
    return record.legs.reduce(
      (sum, leg) => sum + leg.deposits.reduce((s, d) => s + BigInt(d.amount), 0n),
      0n,
    )
  return record.legs.reduce((sum, leg) => sum + BigInt(leg.quotedDai), 0n)
}

export function unstakeStatus(record: UnstakeRecord): StatusLabel | undefined {
  if (isUnstakeFailed(record)) return "Failed"
  return isUnstakeSettled(record) ? undefined : "Pending"
}

/** The burns that paid a queued unstake's call: the unstake's own row stands for them. */
export const unstakeBurnIds = (views: UnstakeView[]): Set<string> =>
  new Set(views.flatMap((v) => v.record.withdrawalLocalId ?? []))

/** One row per unstake, from send until every part is in the balance. */
export function unstakeEntries(views: UnstakeView[]): ActivityEntry[] {
  return views.map(({ record }) => {
    const status = unstakeStatus(record)
    return {
      id: `unstake:${record.id}`,
      ts: record.startTime,
      direction: "in",
      pending: status === "Pending",
      node: (
        <ActivityListRow
          key={record.id}
          counterparty="Staking"
          counterpartyBadge="Unstake"
          timestamp={rowTimestamp(record.startTime)}
          amount={`+${usdAtomic(unstakeAmount(record))}`}
          statusLabel={status}
          avatarIcon="earn"
        />
      ),
    }
  })
}
