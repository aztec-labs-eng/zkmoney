import { describe, expect, it } from "vitest"
import type { SIPADepositRecord } from "../../src/core/services/deposits/SIPADepositStore"
import type { ActivityItem } from "../../src/core/services/bridge/BridgeActivityFeed"
import { chainUpgradeBatches, upgradeFunders } from "../../src/core/migration/chainUpgradeBatches"
import { upgradeRunsOf } from "../../src/core/migration/upgradeRuns"

const DAI = 10n ** 18n
const V5_PORTAL = "0x5555555555555555555555555555555555555555"
const V5_EXECUTOR = "0xEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE"
const STRANGER = "0x1111111111111111111111111111111111111111"
const RUN = `chain-upgrade/${V5_PORTAL}`

const funders = upgradeFunders([
  { portal: V5_PORTAL, plainWithdrawalExecutor: V5_EXECUTOR },
  { portal: "0x6666666666666666666666666666666666666666" },
] as never)

const record = (sipa: string, over: Partial<SIPADepositRecord> = {}) =>
  ({
    sipaAddress: sipa,
    phase: "claimed",
    amount: "9.9",
    netAmount: ((99n * DAI) / 10n).toString(),
    fee: (DAI / 10n).toString(),
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    fundingFromAddress: V5_EXECUTOR,
    startTime: 1_000,
    endTime: 1_100,
    ...over,
  } as SIPADepositRecord)

describe("chain upgrade batches", () => {
  it("keys a retired executor to its portal's run and skips a deployment without one", () => {
    expect([...funders]).toEqual([[V5_EXECUTOR.toLowerCase(), RUN]])
  })

  it("lists each deposit a retired executor funded as a received batch, the metadata SIPA first", () => {
    const batches = chainUpgradeBatches(
      [
        record("0xB", { startTime: 3_000 }),
        record("0xA", { startTime: 2_000 }),
        record("0xMETA", { intent: "metadata", startTime: 4_000 }),
        record("0xOWN", { fundingFromAddress: STRANGER }),
        record("0xOP", { intent: "user-op" }),
        record("0xUNATTRIBUTED", { fundingFromAddress: undefined }),
      ],
      funders,
      new Set(),
    )

    expect(batches.map((b) => [b.run, b.id, b.first, b.recipient, b.state])).toEqual([
      [RUN, "remaining-0", false, "0xA", "received"],
      [RUN, "remaining-1", false, "0xB", "received"],
      [RUN, "first-0xmeta", true, "0xMETA", "received"],
    ])
    expect(batches[0]).toMatchObject({
      amount: (10n * DAI).toString(),
      exitFee: "0",
      depositFee: (DAI / 10n).toString(),
      approved: true,
      startTime: 2_000,
    })
  })

  it("leaves a deposit one of this device's own runs pays to that run", () => {
    expect(chainUpgradeBatches([record("0xA")], funders, new Set(["0xa"]))).toEqual([])
  })

  it("groups the deposits into one complete run that credits what they landed", () => {
    const records = [record("0xA"), record("0xB"), record("0xMETA", { intent: "metadata" })]
    const items: ActivityItem[] = [
      ...records.map((r) => ({ kind: "bridge.sipaDeposit" as const, record: r })),
      ...chainUpgradeBatches(records, funders, new Set()).map((batch) => ({
        kind: "upgrade.batch" as const,
        batch,
      })),
    ]

    const [run, ...rest] = upgradeRunsOf(items)

    expect(rest).toEqual([])
    expect(run).toMatchObject({ run: RUN, arrived: 3, complete: true, settled: true })
    expect(run!.legs[0]!.batch.first).toBe(true)
    expect(run!.total).toBe((3n * 99n * DAI) / 10n)
  })
})
