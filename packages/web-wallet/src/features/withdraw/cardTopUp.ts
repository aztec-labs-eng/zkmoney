import { useSyncExternalStore } from "react"
import type { WithdrawalRecord } from "@obsidion/front-core"
import type { Address } from "viem"
import { walletStorage } from "../../platform/storage/walletStorage"
import { ETHERFI_DEFAULT_ASSET, ETHERFI_RECEIVE_ASSETS } from "./etherfi"
import type { WithdrawalReceiveAsset } from "./withdrawAssets"

/** Amounts the top-up sheet offers, in dollars. */
export const CARD_TOP_UP_PRESETS = [25, 50, 100, 250] as const

/** How long an arrived top-up stays on the card row. */
export const TOP_UP_ARRIVED_SHOWN_MS = 24 * 60 * 60 * 1000

/** Burns from the balance to the address, newest first. */
export function cardTopUps(records: readonly WithdrawalRecord[], address: Address) {
  const target = address.toLowerCase()
  return records
    .filter((r) => r.recipient.toLowerCase() === target && !r.source && !r.intent)
    .sort((a, b) => b.startTime - a.startTime)
}

/** The asset the last top-up paid out, so the next one starts from it. */
export function lastTopUpAsset(
  records: readonly WithdrawalRecord[],
  address: Address,
): WithdrawalReceiveAsset {
  const asset = cardTopUps(records, address).find(
    (r) => r.phase !== "failed" && r.swapOutput && ETHERFI_RECEIVE_ASSETS.includes(r.swapOutput),
  )?.swapOutput
  return asset ?? ETHERFI_DEFAULT_ASSET
}

export type TopUpStatus =
  | { kind: "pending"; record: WithdrawalRecord }
  // The escrow holds DAI its swap cannot deliver; the activity row has the way out.
  | { kind: "attention"; record: WithdrawalRecord }
  | { kind: "arrived"; record: WithdrawalRecord }

/** What the card row says about the latest top-up; undefined once there is nothing to track. */
export function topUpStatus(
  records: readonly WithdrawalRecord[],
  address: Address,
  now: number,
): TopUpStatus | undefined {
  const [record] = cardTopUps(records, address).filter((r) => r.phase !== "failed")
  if (!record) return undefined
  if (record.phase === "recoverable") return { kind: "attention", record }
  if (record.phase === "done") {
    const at = record.endTime ?? record.startTime
    return now - at < TOP_UP_ARRIVED_SHOWN_MS ? { kind: "arrived", record } : undefined
  }
  if (record.phase === "recovered") return undefined
  return { kind: "pending", record }
}

export type TopUpReminderEvery = "week" | "two-weeks" | "month"

export const TOP_UP_REMINDER_DAYS: Record<TopUpReminderEvery, number> = {
  "week": 7,
  "two-weeks": 14,
  "month": 30,
}

/** A reminder the user sets: ether.fi offers no read of the Cash balance, so it runs on time. */
export interface TopUpReminder {
  every: TopUpReminderEvery
  /** When it was set; the count starts here until a top-up lands. */
  since: number
}

const REMINDER_KEY = "card-top-up-reminder"
const listeners = new Set<() => void>()

function readReminder(raw: string | null): TopUpReminder | undefined {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as Partial<TopUpReminder>
    if (parsed.every && parsed.every in TOP_UP_REMINDER_DAYS && typeof parsed.since === "number")
      return { every: parsed.every, since: parsed.since }
  } catch {
    // an unreadable value reads as no reminder
  }
  return undefined
}

export function saveTopUpReminder(reminder: TopUpReminder | undefined): void {
  if (reminder) walletStorage.setItem(REMINDER_KEY, JSON.stringify(reminder))
  else walletStorage.removeItem(REMINDER_KEY)
  for (const listener of [...listeners]) listener()
}

export function useTopUpReminder(): TopUpReminder | undefined {
  const raw = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => walletStorage.getItem(REMINDER_KEY),
  )
  return readReminder(raw)
}

/** Whether the reminder is due: its interval has passed since the later of setting it and the last top-up. */
export function topUpReminderDue(
  reminder: TopUpReminder | undefined,
  records: readonly WithdrawalRecord[],
  address: Address,
  now: number,
): boolean {
  if (!reminder) return false
  const [last] = cardTopUps(records, address).filter((r) => r.phase !== "failed")
  const from = Math.max(reminder.since, last?.startTime ?? 0)
  return now - from >= TOP_UP_REMINDER_DAYS[reminder.every] * 24 * 60 * 60 * 1000
}
