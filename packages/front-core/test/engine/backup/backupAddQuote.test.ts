import { L1_SETTLED_DEPTH } from "@obsidion/core/constants"
import { MAINNET_DAI } from "@obsidion/l1-contracts/deposit_tokens.js"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import type { Address } from "viem"
import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import {
  BACKUP_ADD_DELAYED_AFTER_MS,
  BACKUP_ADD_TAKES_MS,
  backupAddCharge,
  backupAddCharged,
  backupAddEta,
  backupAddFees,
  backupAddMoved,
  backupAddTakesMs,
  backupAddTiming,
  type BackupAddRelease,
} from "../../../src/engine/backup/backupAddQuote"
import type { BackupFunding, MoveChunkRecord } from "../../../src/engine/backup/backupRotations"
import { operationIndex } from "../../../src/engine/operations/operations"
import {
  PLAN,
  funding,
  fundingOp,
  signedRecord,
  unsentFunding,
} from "../../__test-helpers__/backupRotation"

const DAI = 10n ** 18n
const cents = (n: bigint) => (n * DAI) / 100n
const MIN = 60_000
const NONE = operationIndex([])

/** Funding `n` of an attempt, `over` its fields. */
const nth = (n: number, over: Partial<BackupFunding> = {}) =>
  funding({ attemptId: `attempt-${n}`, operationId: `withdraw-${n}`, ...over })
/** Three fundings: one the chain passed the expiry of, one never sent, and one finalized reverted. */
const LOST = [
  nth(1, { outcome: "dead" }),
  unsentFunding({ attemptId: "attempt-2", operationId: "withdraw-2" }),
  nth(3, { outcome: "reverted" }),
]
const LOST_OPS = operationIndex([
  fundingOp(LOST[0]!, "failed", { cause: "dropped" }),
  fundingOp(LOST[1]!, "failed", { txHash: undefined, cause: "interrupted" }),
  fundingOp(LOST[2]!, "failed"),
])

describe("backupAddFees", () => {
  it.each([
    {
      split: "splits off a row's sweep tip",
      row: { sweepTip: cents(35n), beneficiaryFee: cents(5n) },
      fixed: cents(35n),
    },
    {
      split: "counts every charge of a row with no tip as fixed",
      row: { sweepTip: 0n, beneficiaryFee: cents(40n) },
      fixed: cents(70n),
    },
  ])("charges every fee in the funding, leaves the credit out, and $split", ({ row, fixed }) => {
    const breakdown = { withdrawalFee: cents(20n), proverTip: cents(10n), ...row }
    const credited = 1n
    const amount = cents(70n) + credited
    expect(backupAddFees({ amount, credited, breakdown })).toEqual({
      total: cents(70n),
      fixed,
      network: row.sweepTip,
    })
  })
})

describe("backupAddCharge", () => {
  const AZTEC = 10n ** 18n
  const route = { chainId: 1n, token: MAINNET_DAI.toString() as Address }
  /** Gas at 1 gwei costs 0.0002 AZTEC here. */
  const quote = {
    inputs: {
      baseFee: 10n ** 9n,
      priorityFee: 0n,
      claimBaseFee: 10n ** 9n,
      ethPerFeeAsset: 5_000_000n,
    },
    chainNow: 1_800_000_000n,
  }

  it("covers the funding's release and the passkey's sweep, each at the price it offers", () => {
    const { WITHDRAWAL_DAI, ADD_PASSKEY_DAI } = RELAY_GAS_LIMITS
    // A release offers 1.8 times the base fee, a sweep 1.5 times it, and each a tip of 36 AZTEC.
    const least = (WITHDRAWAL_DAI * 36n + ADD_PASSKEY_DAI * 30n) * 10n ** 13n + 72n * AZTEC
    const charge = backupAddCharge(quote, route)
    expect(charge).toBeGreaterThan(least)
    expect(charge).toBeLessThan((least * 6n) / 5n)
  })

  it("adds a faster add's latency tip and its claim's gas once", () => {
    // The claim takes 100,000 gas more, at 1.5 times its base fee: 30 AZTEC beside the tip.
    const added = backupAddCharge(quote, route, 40n * AZTEC) - backupAddCharge(quote, route)
    expect(added).toBeGreaterThanOrEqual(70n * AZTEC)
    expect(added).toBeLessThan(80n * AZTEC)
  })
})

describe("backupAddTakesMs", () => {
  it("bounds the burn's landing, a whole epoch, a full proof and Ethereum's settling", () => {
    // 600 s + 32 slots of 36 s + 900 s, then 15 min.
    expect(backupAddTakesMs(600, { epochDuration: 32, slotDuration: 36 }, 900)).toBe(3_552_000)
  })
})

describe("backupAddTiming", () => {
  const sentAt = 1_000_000
  const takesMs = 20 * MIN
  const paid = (over: Parameters<typeof signedRecord>[1] = {}) =>
    signedRecord("funded", {
      plan: { ...PLAN, takesMs },
      fundings: [funding()],
      ...over,
    })
  /** The paid funding's withdraw Operation, started at `sentAt`. */
  const ops = operationIndex([fundingOp(funding(), "sent", { startedAt: sentAt })])

  it("is delayed once past the quoted time by the grace, counted from the latest funding", () => {
    const resent = [
      nth(1),
      nth(2),
      unsentFunding({ attemptId: "attempt-3", operationId: "withdraw-3" }),
    ]
    const tries = operationIndex([
      fundingOp(resent[0]!, "failed", { cause: "dropped", startedAt: 0 }),
      fundingOp(resent[1]!, "sent", { startedAt: sentAt }),
      fundingOp(resent[2]!, "local", { startedAt: sentAt + MIN }),
    ])
    const late = sentAt + takesMs + BACKUP_ADD_DELAYED_AFTER_MS
    expect(backupAddTiming(paid({ fundings: resent }), tries, late - 1)).toEqual({ delayed: false })
    expect(backupAddTiming(paid({ fundings: resent }), tries, late)).toEqual({ delayed: true })
  })

  it("is delayed when the latest funding sent has no Operation left to time it from", () => {
    expect(backupAddTiming(paid(), NONE, sentAt)).toEqual({ delayed: true })
  })

  it("is delayed while a route park holds a paid add", () => {
    const parked = paid({ phase: "attention", attention: "route", suspended: "swept" })
    expect(backupAddTiming(parked, ops, sentAt)?.delayed).toBe(true)
  })

  it("takes the default time for a plan saved without one", () => {
    const late = sentAt + BACKUP_ADD_TAKES_MS + BACKUP_ADD_DELAYED_AFTER_MS
    expect(backupAddTiming(paid({ plan: PLAN }), ops, late - 1)?.delayed).toBe(false)
    expect(backupAddTiming(paid({ plan: PLAN }), ops, late)?.delayed).toBe(true)
  })

  it("has none before paying, or once the add waits on the user rather than the chain", () => {
    expect(backupAddTiming(paid({ phase: "published" }), ops, sentAt)).toBeUndefined()
    expect(backupAddTiming(paid({ phase: "rerooted" }), ops, sentAt)).toBeUndefined()
    const beforePaying = paid({ phase: "attention", attention: "route", suspended: "published" })
    expect(backupAddTiming(beforePaying, ops, sentAt)).toBeUndefined()
    expect(backupAddTiming(paid({ phase: "installed", fundings: [] }), ops, sentAt)).toBeUndefined()
    const unsent = paid({ fundings: [unsentFunding({ session: "life-1" })] })
    expect(
      backupAddTiming(unsent, operationIndex([fundingOp(funding(), "local")]), sentAt),
    ).toBeUndefined()
  })
})

describe("backupAddEta", () => {
  const NOW = 1_700_000_000_000
  const release: BackupAddRelease = {
    landingSeconds: 120,
    standardEtaSeconds: 600,
    tippedEtaSeconds: 180,
    l1SlotSeconds: 12,
  }
  const settle = Number(L1_SETTLED_DEPTH) * release.l1SlotSeconds
  /** A relayer step: two Ethereum slots. */
  const pickup = 2 * release.l1SlotSeconds
  /** The relayer's release and sweep, then the sweep settled. */
  const tail = 2 * pickup + settle
  const paid = signedRecord("funded")
  const row = (phase: WithdrawalRecord["phase"], extra: Partial<WithdrawalRecord> = {}) =>
    ({ phase, startTime: NOW - 20 * MIN, ...extra } as WithdrawalRecord)
  const standard = { tipped: false }
  const faster = { tipped: true }

  it("gives the typical wait from now before the funding lands, by the speed asked", () => {
    expect(backupAddEta(undefined, undefined, release, NOW, standard)).toEqual({
      seconds: 120 + 600 + tail,
      remaining: false,
    })
    expect(backupAddEta(undefined, undefined, release, NOW, faster)).toEqual({
      seconds: 120 + 180 + tail,
      remaining: false,
    })
  })

  it("lets the row's own tip pick the release once there is a row", () => {
    const sending = row("submitting", { proverTip: "5" })
    expect(backupAddEta(paid, sending, release, NOW, standard)?.seconds).toBe(120 + 180 + tail)
    const untipped = row("awaiting_proven", { minedAt: NOW - 4 * MIN })
    const tipped = row("awaiting_proven", { minedAt: NOW - 4 * MIN, proverTip: "5" })
    expect(backupAddEta(paid, untipped, release, NOW, faster)?.seconds).toBe(
      (NOW - 4 * MIN) / 1000 + 600 + tail - NOW / 1000,
    )
    expect(backupAddEta(paid, tipped, release, NOW, standard)?.seconds).toBe(
      (NOW - 4 * MIN) / 1000 + 180 + tail - NOW / 1000,
    )
  })

  it.each([
    ["l2_mined", { minedAt: NOW - 4 * MIN, phaseEnteredAt: NOW - MIN }],
    ["awaiting_proven", { minedAt: NOW - 4 * MIN, phaseEnteredAt: NOW - MIN }],
    ["awaiting_proven", { startTime: NOW - 4 * MIN, rebuilt: true }],
  ] as const)(
    "counts down from a %s row's landing, by minedAt or a rebuilt startTime, not the phase entry",
    (phase, extra) => {
      expect(backupAddEta(paid, row(phase, extra), release, NOW, standard)).toEqual({
        seconds: (NOW - 4 * MIN) / 1000 + 600 + tail - NOW / 1000,
        remaining: true,
      })
    },
  )

  it("counts down from the burn's block time once read, not the device's later sighting", () => {
    const seenLate = row("awaiting_proven", { minedAt: NOW - MIN })
    const landed = { ...release, landingSeconds: 0, landedAt: (NOW - 4 * MIN) / 1000 }
    expect(backupAddEta(paid, seenLate, landed, NOW, standard)?.seconds).toBe(
      (NOW - 4 * MIN) / 1000 + 600 + tail - NOW / 1000,
    )
  })

  it("counts the tail from the proof's sighting, and the sweep and settle from the release", () => {
    const provenAt = NOW - 30_000
    const proven = row("finalizing_l1", { minedAt: NOW - 10 * MIN, phaseEnteredAt: provenAt })
    expect(backupAddEta(paid, proven, release, NOW, standard)).toEqual({
      seconds: provenAt / 1000 + tail - NOW / 1000,
      remaining: true,
    })
    const releasedAt = NOW - 10_000
    const released = row("done", { phaseEnteredAt: NOW - 3 * MIN, endTime: releasedAt })
    expect(backupAddEta(paid, released, release, NOW, standard)).toEqual({
      seconds: releasedAt / 1000 + pickup + settle - NOW / 1000,
      remaining: true,
    })
  })

  it("is a countdown at zero once run out or once the sweep is seen", () => {
    const zero = { seconds: 0, remaining: true }
    const longAgo = row("awaiting_proven", { minedAt: NOW - 60 * MIN })
    expect(backupAddEta(paid, longAgo, release, NOW, standard)).toEqual(zero)
    const swept = signedRecord("swept")
    expect(backupAddEta(swept, row("done", { endTime: NOW }), release, NOW, standard)).toEqual(zero)
    expect(backupAddEta(signedRecord("installed"), undefined, release, NOW, standard)).toEqual(zero)
    const parked = signedRecord("attention", { attention: "route", suspended: "swept" })
    expect(backupAddEta(parked, row("done", { endTime: NOW }), release, NOW, standard)).toEqual(
      zero,
    )
  })

  it("has nothing for a failed burn or a phase the add never passes through", () => {
    expect(backupAddEta(paid, row("failed"), release, NOW, standard)).toBeUndefined()
    expect(backupAddEta(paid, row("bridging"), release, NOW, standard)).toBeUndefined()
  })

  it("counts the relayer steps and the settled depth in slots of the length given", () => {
    const narrow = backupAddEta(undefined, undefined, release, NOW, standard)!.seconds
    const wide = backupAddEta(
      undefined,
      undefined,
      { ...release, l1SlotSeconds: 24 },
      NOW,
      standard,
    )!.seconds
    // Twice the slot adds the tail once more: two relayer steps of two slots, then the depth.
    expect(wide - narrow).toBe((2 * 2 + Number(L1_SETTLED_DEPTH)) * 12)
  })
})

describe("backupAddCharged", () => {
  it("is the plan's funding and its credit, once a funding went out", () => {
    const split = { sent: 2000n, credited: 1400n }
    expect(backupAddCharged({ plan: PLAN, fundings: [funding()] }, NONE)).toEqual(split)
    expect(
      backupAddCharged({ plan: PLAN, fundings: [funding({ outcome: "swept" })] }, NONE),
    ).toEqual(split)
  })

  it("is nothing while no funding went out or every one was lost", () => {
    expect(backupAddCharged({ plan: PLAN, fundings: [] }, NONE)).toBeUndefined()
    expect(backupAddCharged({ plan: PLAN, fundings: LOST }, LOST_OPS)).toBeUndefined()
    expect(backupAddCharged({ fundings: [funding()] }, NONE)).toBeUndefined()
  })
})

describe("backupAddMoved", () => {
  /** A chunk an L1 checkpoint holds, unless `over` says otherwise. */
  const chunk = (token: string, amount: bigint, over: Partial<MoveChunkRecord> = {}) => ({
    token,
    amount: amount.toString(),
    operationId: "op-1",
    expiresAtMs: 99,
    inclusion: { blockNumber: 9, blockHash: "0xb9" },
    checkpointed: true as const,
    ...over,
  })

  it("sums each token's sends that landed, across runs, leaving out the unsent and the reverted", () => {
    const run = (chunks: MoveChunkRecord[]) => ({ plannedAt: 1, m: 2, depositBound: false, chunks })
    const moved = backupAddMoved({
      move: {
        runs: [
          run([
            chunk("main", 2n * DAI),
            chunk("main", DAI, { checkpointed: undefined, effect: "reverted" }),
          ]),
          run([
            chunk("main", DAI, { checkpointed: undefined }),
            chunk("savings", 3n * DAI),
            chunk("main", 5n * DAI, { inclusion: undefined, checkpointed: undefined }),
          ]),
        ],
      },
    })
    expect([...moved]).toEqual([
      ["main", 3n * DAI],
      ["savings", 3n * DAI],
    ])
    expect(backupAddMoved({}).size).toBe(0)
  })
})
