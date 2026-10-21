import { ActivityListRow, type StatusLabel } from "@obsidion/web-ds"
import type { UnstakeLeg, UnstakeRecord } from "@obsidion/front-core"
import { rowTimestamp, usdAtomic } from "../../ui/format"
import type { ActivityEntry } from "../../ui/screens/useActivityEntries"
import type { UnstakeView } from "./unstakeGateway"

/** One part of an unstake as the activity list shows it: the part paid now, or one queued part. */
export interface UnstakePart {
  id: string
  record: UnstakeRecord
  leg: UnstakeLeg
  queued: boolean
  /** 1-based, among the record's queued parts. */
  index: number
  of: number
}

const deposited = (leg: UnstakeLeg) => leg.deposits.reduce((sum, d) => sum + BigInt(d.amount), 0n)

/** A failed unstake moved nothing, unless an earlier attempt already paid a part. */
const recordFailed = (record: UnstakeRecord) =>
  record.phase === "failed" && !record.legs.some((leg) => leg.settled)

/** The paid call is a fee, not a part: a record shows its now part and each queued part. */
export function unstakeParts(record: UnstakeRecord): UnstakePart[] {
  const queued = record.legs.filter((leg) => leg.kind === "finish")
  const now = record.legs.find((leg) => leg.kind === "now")
  const parts: UnstakePart[] = []
  if (now)
    parts.push({ id: `unstake:${record.id}:now`, record, leg: now, queued: false, index: 1, of: 1 })
  queued.forEach((leg, i) =>
    parts.push({
      id: `unstake:${record.id}:${leg.escrow}`,
      record,
      leg,
      queued: true,
      index: i + 1,
      of: queued.length,
    }),
  )
  // A failed unstake queued nothing: one row for all of it.
  return recordFailed(record) ? parts.slice(0, 1) : parts
}

/** What reached the balance, once any of it did; until then, what the part was priced at. */
export function partAmount(part: UnstakePart): bigint {
  if (recordFailed(part.record))
    return part.record.legs.reduce((sum, leg) => sum + BigInt(leg.quotedDai), 0n)
  const arrived = deposited(part.leg)
  return arrived > 0n ? arrived : BigInt(part.leg.quotedDai)
}

export function partStatus(part: UnstakePart): StatusLabel | undefined {
  if (recordFailed(part.record)) return "Failed"
  return part.leg.settled ? undefined : "Pending"
}

export const partBadge = (part: UnstakePart) =>
  part.queued
    ? part.of > 1
      ? `Queued unstake ${part.index}/${part.of}`
      : "Queued unstake"
    : "Unstake"

/** The burns that paid a queued unstake's call: the unstake's own rows stand for them. */
export const unstakeBurnIds = (views: UnstakeView[]): Set<string> =>
  new Set(views.flatMap((v) => v.record.withdrawalLocalId ?? []))

/** One row per part, from send until it is in the balance. */
export function unstakeEntries(
  views: UnstakeView[],
  onOpen: (part: UnstakePart) => void,
): ActivityEntry[] {
  return views.flatMap(({ record }) =>
    unstakeParts(record).map((part) => {
      const status = partStatus(part)
      return {
        id: part.id,
        ts: record.startTime,
        direction: "in" as const,
        pending: status === "Pending",
        node: (
          <ActivityListRow
            key={part.id}
            counterparty="Staking"
            counterpartyBadge={partBadge(part)}
            timestamp={rowTimestamp(record.startTime)}
            amount={`+${usdAtomic(partAmount(part))}`}
            statusLabel={status}
            avatarIcon="earn"
            onClick={() => onOpen(part)}
            ariaLabel="Open unstake details"
          />
        ),
      }
    }),
  )
}
