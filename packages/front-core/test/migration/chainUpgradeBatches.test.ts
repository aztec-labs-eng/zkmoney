import { describe, expect, it } from "vitest"
import type { Hex } from "viem"
import type { SIPADepositRecord } from "../../src/core/services/deposits/SIPADepositStore"
import type { ActivityItem } from "../../src/core/services/bridge/BridgeActivityFeed"
import {
  CHAIN_UPGRADE_RUN,
  chainUpgradeBatches,
} from "../../src/core/migration/chainUpgradeBatches"
import { upgradeRunsOf } from "../../src/core/migration/upgradeRuns"

const DAI = 10n ** 18n
const direct = { recipientCommitment: ("0x" + "ab".repeat(32)) as Hex }

const record = (key: string, over: Partial<SIPADepositRecord> = {}) =>
  ({
    sipaAddress: key,
    phase: "claimed",
    amount: "9.9",
    netAmount: ((99n * DAI) / 10n).toString(),
    fee: "0",
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    direct,
    inboxIndex: "1",
    startTime: 1_000,
    endTime: 1_100,
    ...over,
  } as SIPADepositRecord)

describe("chain upgrade batches", () => {
  it("lists each direct deposit as a batch of one run, oldest first", () => {
    const batches = chainUpgradeBatches(
      [
        record("0xB", { startTime: 3_000 }),
        record("0xA", { startTime: 2_000 }),
        record("0xSIPA", { direct: undefined }),
      ],
      new Set(),
    )

    expect(batches.map((b) => [b.run, b.id, b.recipient, b.state, b.inferred])).toEqual([
      [CHAIN_UPGRADE_RUN, "remaining-0", "0xA", "received", true],
      [CHAIN_UPGRADE_RUN, "remaining-1", "0xB", "received", true],
    ])
    expect(batches[0]).toMatchObject({
      amount: ((99n * DAI) / 10n).toString(),
      approved: true,
      startTime: 2_000,
    })
  })

  it("holds an announced deposit not yet seen as sent, at the batch's amount once known", () => {
    const [announced, expected] = chainUpgradeBatches(
      [
        record("0xA", {
          phase: "broadcast",
          amount: "0",
          netAmount: undefined,
          inboxIndex: undefined,
        }),
        record("0xB", {
          startTime: 2_000,
          direct: { ...direct, expected: (5n * DAI).toString() },
        }),
      ],
      new Set(),
    )

    expect(announced).toMatchObject({ state: "sent", amount: "0" })
    expect(expected).toMatchObject({ state: "received", amount: (5n * DAI).toString() })
  })

  it("leaves a deposit one of this device's own runs pays to that run", () => {
    expect(chainUpgradeBatches([record("0xA")], new Set(["0xa"]))).toEqual([])
  })

  it("groups the deposits into one complete run that credits what they landed", () => {
    const records = [record("0xA"), record("0xB")]
    const items: ActivityItem[] = [
      ...records.map((r) => ({ kind: "bridge.sipaDeposit" as const, record: r })),
      ...chainUpgradeBatches(records, new Set()).map((batch) => ({
        kind: "upgrade.batch" as const,
        batch,
      })),
    ]

    const [run, ...rest] = upgradeRunsOf(items)

    expect(rest).toEqual([])
    expect(run).toMatchObject({
      run: CHAIN_UPGRADE_RUN,
      arrived: 2,
      complete: true,
      settled: true,
      inferred: true,
    })
    expect(run!.total).toBe((2n * 99n * DAI) / 10n)
  })
})
