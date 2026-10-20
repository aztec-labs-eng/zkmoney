/**
 * What happened in a group's pots, as the group feed lists it. The chain keeps no times for adds or
 * for a pot ending, so each is timed by the first read that saw it, in a log kept per device.
 */
import type { SplitLinkEnded } from "@obsidion/core/types"
import type { DraftStorage } from "../paylink/linkRecords"

interface PotEventBase {
  key: string
  at: number
  fragment: string
  name: string
}

export type GroupPotEvent =
  | (PotEventBase & { kind: "started"; by: string; goal?: bigint })
  | (PotEventBase & { kind: "add"; tag?: string; amount: bigint })
  | (PotEventBase & { kind: "approved"; label: string })
  | (PotEventBase & { kind: "ended"; ended: SplitLinkEnded })

export const GROUP_POT_LOG_KEY = "groupPotLog.v1"

/** One pot as this device has read it: each member's last total and every rise in it. */
export interface PotLog {
  seen: string[]
  adds: { member: number; amount: string; at: number }[]
  ended?: { as: SplitLinkEnded; at: number }
}

export interface PotRead {
  /** Each member's computed total, roster order. */
  perMember: bigint[]
  ended: SplitLinkEnded | null
  at: number
}

/** A member whose total rose since the last read added the difference. */
export function foldPotRead(log: PotLog | undefined, read: PotRead): PotLog {
  const adds = [...(log?.adds ?? [])]
  read.perMember.forEach((total, member) => {
    const before = BigInt(log?.seen[member] ?? "0")
    if (total > before) adds.push({ member, amount: (total - before).toString(), at: read.at })
  })
  const ended = log?.ended ?? (read.ended ? { as: read.ended, at: read.at } : undefined)
  return { seen: read.perMember.map(String), adds, ...(ended ? { ended } : {}) }
}

function readAll(storage: DraftStorage): Record<string, PotLog> {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(GROUP_POT_LOG_KEY) ?? "{}")
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, PotLog>)
      : {}
  } catch {
    return {}
  }
}

/** Folds `read` into the log of the pot at `pot` and returns the log. */
export function observePot(storage: DraftStorage, pot: string, read: PotRead): PotLog {
  const all = readAll(storage)
  const key = pot.toLowerCase()
  const next = foldPotRead(all[key], read)
  if (JSON.stringify(next) !== JSON.stringify(all[key])) {
    storage.setItem(GROUP_POT_LOG_KEY, JSON.stringify({ ...all, [key]: next }))
  }
  return next
}

/** When a proposal reached its approvals: the signature that met the rule. */
export function approvedAt(
  rows: readonly { memberIndex: number; receivedAt: number }[],
  need: number,
  creatorOnly: boolean,
): number | undefined {
  const sorted = [...rows].sort((a, b) => a.receivedAt - b.receivedAt)
  if (creatorOnly) return sorted.find((r) => r.memberIndex === 0)?.receivedAt
  const signers = new Set<number>()
  for (const row of sorted) {
    signers.add(row.memberIndex)
    if (signers.size >= need) return row.receivedAt
  }
  return undefined
}
