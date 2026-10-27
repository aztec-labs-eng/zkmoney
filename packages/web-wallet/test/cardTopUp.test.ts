/**
 * The card top-up's record reading: which burns are top-ups, the asset the next one starts from,
 * what the card row tracks, and when the user's reminder comes due.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import type { WithdrawalRecord } from "@obsidion/front-core"
import {
  TOP_UP_ARRIVED_SHOWN_MS,
  lastTopUpAsset,
  saveTopUpReminder,
  topUpReminderDue,
  topUpStatus,
} from "../src/features/withdraw/cardTopUp"

const stored = vi.hoisted(() => new Map<string, string>())
vi.mock("../src/platform/storage/walletStorage", () => ({
  walletStorage: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  },
}))

const CASH = "0x1111111111111111111111111111111111111111" as const
const OTHER = "0x2222222222222222222222222222222222222222" as const
const DAY = 24 * 60 * 60 * 1000
const NOW = 100 * DAY

const record = (patch: Partial<WithdrawalRecord>): WithdrawalRecord =>
  ({
    localId: `w${Math.random()}`,
    recipient: CASH,
    recipientProvenance: "saved-recipient",
    amount: "50",
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    phase: "done",
    startTime: NOW - DAY,
    ...patch,
  } as WithdrawalRecord)

describe("lastTopUpAsset", () => {
  it("starts from the asset the last top-up to the address paid out", () => {
    const records = [
      record({ swapOutput: "USDC", startTime: NOW - 3 * DAY }),
      record({ swapOutput: "USDT", startTime: NOW - 2 * DAY }),
      record({ swapOutput: "USDC", startTime: NOW - DAY, recipient: OTHER }),
    ]
    expect(lastTopUpAsset(records, CASH)).toBe("USDT")
  })

  it("skips failed burns and outputs ether.fi does not credit, and defaults to USDC", () => {
    expect(lastTopUpAsset([], CASH)).toBe("USDC")
    const records = [
      record({ swapOutput: "USDT", startTime: NOW - 3 * DAY }),
      record({ swapOutput: "USDC", phase: "failed", startTime: NOW - 2 * DAY }),
      record({ swapOutput: "ETH", startTime: NOW - DAY }),
    ]
    expect(lastTopUpAsset(records, CASH)).toBe("USDT")
  })

  it("matches the address whatever its case", () => {
    const records = [record({ swapOutput: "USDT", recipient: CASH.toUpperCase() as never })]
    expect(lastTopUpAsset(records, CASH)).toBe("USDT")
  })
})

describe("topUpStatus", () => {
  it("tracks a top-up on its way", () => {
    const pending = record({ phase: "swapping" })
    expect(topUpStatus([pending], CASH, NOW)).toEqual({ kind: "pending", record: pending })
  })

  it("flags a top-up whose swap cannot deliver", () => {
    expect(topUpStatus([record({ phase: "recoverable" })], CASH, NOW)?.kind).toBe("attention")
  })

  it("shows an arrival for a day, then nothing", () => {
    const done = record({ phase: "done", endTime: NOW - 1000 })
    expect(topUpStatus([done], CASH, NOW)?.kind).toBe("arrived")
    expect(topUpStatus([done], CASH, NOW + TOP_UP_ARRIVED_SHOWN_MS)).toBeUndefined()
  })

  it("ignores failed burns, paylink claims and the wallet's own intents", () => {
    const records = [
      record({ phase: "failed", startTime: NOW }),
      record({ phase: "awaiting_proven", source: "paylink" }),
      record({ phase: "awaiting_proven", intent: "migration" }),
    ]
    expect(topUpStatus(records, CASH, NOW)).toBeUndefined()
  })
})

describe("topUpReminderDue", () => {
  afterEach(() => saveTopUpReminder(undefined))

  it("is never due without a reminder", () => {
    expect(topUpReminderDue(undefined, [], CASH, NOW)).toBe(false)
  })

  it("counts from the later of setting it and the last top-up", () => {
    const reminder = { every: "week" as const, since: NOW - 10 * DAY }
    expect(topUpReminderDue(reminder, [], CASH, NOW)).toBe(true)
    expect(topUpReminderDue(reminder, [record({ startTime: NOW - 3 * DAY })], CASH, NOW)).toBe(
      false,
    )
    expect(
      topUpReminderDue(
        reminder,
        [record({ startTime: NOW - 3 * DAY, phase: "failed" })],
        CASH,
        NOW,
      ),
    ).toBe(true)
  })

  it("keeps the reminder in the wallet database", () => {
    saveTopUpReminder({ every: "month", since: 5 })
    expect(JSON.parse(stored.get("card-top-up-reminder")!)).toEqual({
      every: "month",
      since: 5,
    })
    saveTopUpReminder(undefined)
    expect(stored.has("card-top-up-reminder")).toBe(false)
  })
})
