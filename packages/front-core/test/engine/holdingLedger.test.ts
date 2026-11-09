// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "../../src/core/services/bridge/types"
import {
  savingsEarned,
  savingsEarningsPending,
  savingsLedger,
} from "../../src/core/services/savings/savingsBasis"
import type { SavingsMoveRecord } from "../../src/core/services/savings/types"
import {
  holdingEarned,
  holdingEarnedPending,
  holdingLedger,
  shareDust,
} from "../../src/engine/holdingLedger"
import type { LedgerMove } from "../../src/engine/holdingLedger"

const ONE = 10n ** 18n
/** Shares at a 1.07 share price: what `usds` buys. */
const sharesFor = (usds: bigint) => (usds * 100n) / 107n

/**
 * One Sky move, written once and built as both a Savings record and a move record. `at`: when a
 * move in was claimed, or a move out's burn mined.
 */
interface Step {
  direction: "in" | "out"
  /** Moving in, the shares that landed; moving out, the shares burned. */
  shares: bigint
  /** The USDS a move in put into the vault. */
  cost?: bigint
  /** A move in's claim, or a move out's burn. */
  state: "claimed" | "unclaimed" | "mined" | "sent" | "proving" | "failed"
  startTime: number
  at?: number
}

const into = (cost: bigint, shares: bigint, over: Partial<Step> = {}): Step => ({
  direction: "in",
  shares,
  cost,
  state: "claimed",
  startTime: 0,
  ...over,
})
const outOf = (shares: bigint, over: Partial<Step> = {}): Step => ({
  direction: "out",
  shares,
  state: "mined",
  startTime: 0,
  ...over,
})

const BURN_PHASE = { mined: "done", sent: "submitting", proving: "submitting", failed: "failed" }

function burnsOf(steps: readonly Step[]): Map<string, WithdrawalRecord> {
  return new Map(
    steps.flatMap((step, i) =>
      step.direction === "out"
        ? [
            [
              `w${i}`,
              {
                localId: `w${i}`,
                phase: BURN_PHASE[step.state as keyof typeof BURN_PHASE],
                startTime: step.startTime,
                ...(step.at === undefined ? {} : { minedAt: step.at }),
                ...(step.state === "sent" ? { l2TxHash: "0x5e" } : {}),
              } as WithdrawalRecord,
            ] as const,
          ]
        : [],
    ),
  )
}

const savingsMove = (step: Step, i: number): SavingsMoveRecord =>
  ({
    direction: step.direction,
    withdrawalLocalId: `w${i}`,
    escrow: "0x00000000000000000000000000000000000000ee",
    nonce: "0x01",
    recipientCommitment: "0x02",
    amount: String(step.direction === "in" ? step.cost! + 3n * ONE : step.shares),
    startTime: step.startTime,
    ...(step.direction === "in"
      ? {
          net: String(step.cost),
          deposit: {
            inboxIndex: String(i),
            amount: String(step.shares),
            claimed: step.state === "claimed",
            ...(step.at === undefined ? {} : { at: step.at }),
          },
        }
      : {}),
  } as SavingsMoveRecord)

const ledgerMove = (step: Step, i: number): LedgerMove => ({
  id: `m${i}`,
  holdingId: "fea-sky-v6",
  direction: step.direction,
  amount: step.direction === "in" ? step.cost! + 3n * ONE : step.shares,
  phase:
    step.direction === "out"
      ? step.state === "mined"
        ? "burned"
        : "burning"
      : step.state === "claimed"
      ? "claimed"
      : "depositSeen",
  withdrawalLocalId: `w${i}`,
  startTime: step.startTime,
  ...(step.direction === "in"
    ? { quote: { conversionOut: step.cost! }, deposit: { amount: step.shares } }
    : {}),
  ...(step.state === "claimed" && step.at !== undefined ? { endTime: step.at } : {}),
})

/** The ledger and earned figure Savings and the holding ledger give for `steps`. */
function both(steps: readonly Step[], value: bigint, held: bigint) {
  const burns = burnsOf(steps)
  const savings = savingsLedger(steps.map(savingsMove), burns)
  const holding = holdingLedger(steps.map(ledgerMove), burns)
  const figures = {
    savings: {
      basis: savings.basis,
      shares: savings.shares,
      counted: savings.counted,
      excluded: savings.excluded.length,
      earned: savingsEarned(savings, value, held),
      pending: savingsEarningsPending(savings),
    },
    holding: {
      basis: holding.basis,
      shares: holding.shares,
      counted: holding.counted,
      excluded: holding.excluded.length,
      earned: holdingEarned(holding, value, held, 18),
      pending: holdingEarnedPending(holding),
    },
  }
  expect(figures.holding).toEqual(figures.savings)
  return figures.holding
}

describe("holdingLedger, against Savings' figures for Sky", () => {
  it("in only: earnings are the value above what was put in, a loss below zero", () => {
    const steps = [into(107n * ONE, sharesFor(107n * ONE))]
    const held = sharesFor(107n * ONE)
    expect(both(steps, 110n * ONE, held)).toMatchObject({ basis: 107n * ONE, earned: 3n * ONE })
    expect(both(steps, 107n * ONE + 1n, held).earned).toBe(1n)
    expect(both(steps, 100n * ONE, held).earned).toBe(-7n * ONE)
  })

  it("a full move out leaves nothing to earn on", () => {
    const steps = [into(107n * ONE, sharesFor(107n * ONE)), outOf(sharesFor(107n * ONE))]
    expect(both(steps, 0n, 0n)).toMatchObject({ basis: 0n, shares: 0n, counted: 2, earned: 0n })
  })

  it("in, earn, then half out: what is left earns half the gain", () => {
    const steps = [into(100n * ONE, 100n * ONE), outOf(50n * ONE)]
    expect(both(steps, 55n * ONE, 50n * ONE)).toMatchObject({ basis: 50n * ONE, earned: 5n * ONE })
  })

  it("replays in the order shares moved, whatever order the store lists them", () => {
    // A move out mined before a top-up landed takes none of the top-up's cost.
    const first = into(100n * ONE, 100n * ONE, { at: 100 })
    const topUp = into(60n * ONE, 50n * ONE, { startTime: 1, at: 300 })
    const out = outOf(50n * ONE, { startTime: 2, at: 200 })
    expect(both([topUp, out, first], 110n * ONE, 100n * ONE)).toMatchObject({
      basis: 110n * ONE,
      shares: 100n * ONE,
    })
  })

  it("counts neither a failed or unsent burn nor an unclaimed move in", () => {
    const steps = [
      into(107n * ONE, sharesFor(107n * ONE)),
      outOf(40n * ONE, { state: "failed" }),
      outOf(10n * ONE, { state: "proving" }),
      into(10n * ONE, 9n * ONE, { state: "unclaimed" }),
    ]
    expect(both(steps, 108n * ONE, sharesFor(107n * ONE))).toMatchObject({
      basis: 107n * ONE,
      counted: 1,
      earned: ONE,
    })
  })

  it("waits on a burn sent but not yet mined rather than read a loss", () => {
    const steps = [into(107n * ONE, sharesFor(107n * ONE)), outOf(40n * ONE, { state: "sent" })]
    expect(both(steps, 70n * ONE, sharesFor(107n * ONE) - 40n * ONE)).toMatchObject({
      excluded: 1,
      earned: undefined,
      pending: true,
    })
  })

  it("reads the shares held within dust of the replay, and no figure beyond it", () => {
    const steps = [into(107n * ONE, sharesFor(107n * ONE))]
    const shares = sharesFor(107n * ONE)
    expect(both(steps, 108n * ONE, shares + 3n).earned).toBe(ONE)
    expect(both(steps, 108n * ONE, shares - 3n).earned).toBe(ONE)
    // A fresh device before its moves are replayed: the balance would read as earnings.
    expect(both([], 108n * ONE, shares).earned).toBeUndefined()
  })
})

describe("holdingLedger", () => {
  const replayedIn: LedgerMove = {
    id: "r",
    holdingId: "fea-sky-v6",
    direction: "in",
    amount: 260n * ONE,
    phase: "claimed",
    deposit: { amount: 240n * ONE },
    startTime: 0,
    endTime: 1,
  }

  it("leaves the figure unknown for good after a claimed move in with no quote, burns pending or not", () => {
    const sent: LedgerMove = {
      id: "o",
      holdingId: "fea-sky-v6",
      direction: "out",
      amount: 40n * ONE,
      phase: "burning",
      withdrawalLocalId: "w",
      startTime: 2,
    }
    const burns = new Map([["w", { phase: "submitting", l2TxHash: "0x5e", startTime: 2 } as const]])
    const ledger = holdingLedger([replayedIn, sent], burns)
    expect(ledger.excluded).toEqual([
      { moveId: "r", reason: "noCost" },
      { moveId: "o", reason: "burnUnmined" },
    ])
    expect(holdingEarned(ledger, 260n * ONE, 240n * ONE, 18)).toBeUndefined()
    expect(holdingEarnedPending(ledger)).toBe(false)
  })

  it("replays a move out with no burn record as mined, in time order", () => {
    const out: LedgerMove = {
      id: "o",
      holdingId: "fea-sky-v6",
      direction: "out",
      amount: 60n * ONE,
      phase: "burned",
      startTime: 2,
    }
    const ledger = holdingLedger(
      [out, { ...replayedIn, quote: { conversionOut: 250n * ONE } }],
      new Map(),
    )
    expect(ledger).toMatchObject({ counted: 2, shares: 180n * ONE, basis: (250n * ONE * 3n) / 4n })
    expect(holdingEarned(ledger, 200n * ONE, 180n * ONE, 18)).toBe(200n * ONE - (750n * ONE) / 4n)
  })

  it("takes a millionth of a share as dust, whatever the share's decimals", () => {
    expect(shareDust(18)).toBe(10n ** 12n)
    expect(shareDust(6)).toBe(1n)
  })
})
