import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import {
  savingsEarned,
  savingsEarningsPending,
  savingsLedger,
  savingsMoveBasis,
} from "../../../src/core/services/savings/savingsBasis"
import type { SavingsMoveRecord } from "../../../src/core/services/savings/types"

const ONE = 10n ** 18n
/** Shares at a 1.07 share price: what `usds` buys. */
const sharesFor = (usds: bigint) => (usds * 100n) / 107n

let n = 0
const move = (direction: "in" | "out", extra: Partial<SavingsMoveRecord>): SavingsMoveRecord =>
  ({
    direction,
    withdrawalLocalId: `w${++n}`,
    escrow: "0x00000000000000000000000000000000000000ee",
    nonce: "0x01",
    recipientCommitment: "0x02",
    amount: "0",
    escrowTip: "1",
    startTime: n,
    ...extra,
  } as SavingsMoveRecord)
/** A move in made by the flow: its quote's net is what entered the vault. */
const landed = (usds: bigint) =>
  move("in", {
    amount: (usds + 3n * ONE).toString(),
    net: usds.toString(),
    deposit: { inboxIndex: "1", amount: sharesFor(usds).toString(), claimed: true },
  })
/** A move out made by the flow: `value` is what its shares were worth when they left. */
const left = (shares: bigint, phase: WithdrawalRecord["phase"] = "done", value?: bigint) => {
  const out = move("out", {
    amount: shares.toString(),
    ...(value === undefined ? {} : { value: value.toString() }),
  })
  return { out, burn: { localId: out.withdrawalLocalId, phase } as WithdrawalRecord }
}
const burns = (...records: WithdrawalRecord[]) => new Map(records.map((r) => [r.localId, r]))

describe("savingsMoveBasis", () => {
  it("is the quote's net, as on a move claimed before any landed price was kept", () => {
    expect(savingsMoveBasis({ net: (254_71n * ONE) / 100n + "" }, undefined)).toBe(
      (254_71n * ONE) / 100n,
    )
  })

  it("sums a rebuilt move's burn fields: what burned less the source cut and both tips", () => {
    const burn = {
      rawAmount: (260n * ONE).toString(),
      fpcFundingCut: (ONE / 4n).toString(),
      relayerTip: (ONE / 2n).toString(),
      skyMove: { relayerTip: (114n * ONE) / 100n + "" } as WithdrawalRecord["skyMove"],
    }
    expect(savingsMoveBasis({}, burn as never)).toBe(
      260n * ONE - ONE / 4n - ONE / 2n - (114n * ONE) / 100n,
    )
    expect(savingsMoveBasis({}, undefined)).toBeUndefined()
    expect(savingsMoveBasis({}, { ...burn, rawAmount: undefined } as never)).toBeUndefined()
    expect(savingsMoveBasis({}, { ...burn, skyMove: undefined } as never)).toBeUndefined()
  })
})

describe("savingsLedger", () => {
  it("in only: earnings are the value above what was put in", () => {
    const ledger = savingsLedger([landed(107n * ONE)], burns())
    expect(ledger).toMatchObject({ putIn: 107n * ONE, takenOut: 0n, counted: 1, excluded: [] })
    expect(ledger.shares).toBe(sharesFor(107n * ONE))
    expect(savingsEarned(ledger, 110n * ONE)).toBe(3n * ONE)
    // A tiny gain still counts, and a position worth less than it cost reads below zero.
    expect(savingsEarned(ledger, 107n * ONE + 1n)).toBe(1n)
    expect(savingsEarned(ledger, 100n * ONE)).toBe(-7n * ONE)
  })

  it("in then a partial out: what left counts at the value it had when it left", () => {
    const first = landed(107n * ONE)
    const { out, burn } = left(40n * ONE, "done", (428n * ONE) / 10n)
    const ledger = savingsLedger([first, out], burns(burn))
    expect(ledger).toMatchObject({ putIn: 107n * ONE, takenOut: (428n * ONE) / 10n, counted: 2 })
    expect(ledger.shares).toBe(sharesFor(107n * ONE) - 40n * ONE)
    // 60 shares left, worth 64.2 at 1.07: lifetime earnings are 64.2 + 42.8 - 107 = 0.
    expect(savingsEarned(ledger, (642n * ONE) / 10n)).toBe(0n)
    // At a higher price the shares left are worth more: the gain shows.
    expect(savingsEarned(ledger, 66n * ONE)).toBe((18n * ONE) / 10n)
  })

  it("in then a MAX out: the whole position left, earnings are what it was worth less what went in", () => {
    const first = landed(107n * ONE)
    const { out, burn } = left(sharesFor(107n * ONE), "done", 110n * ONE)
    const ledger = savingsLedger([first, out], burns(burn))
    expect(ledger.shares).toBe(0n)
    expect(savingsEarned(ledger, 0n)).toBe(3n * ONE)
  })

  it("leaves a failed or in-flight move out uncounted, and a pending move in too", () => {
    const first = landed(107n * ONE)
    const failed = left(40n * ONE, "failed", 50n * ONE)
    const proving = left(10n * ONE, "submitting", 10n * ONE)
    const pending = move("in", {
      net: (10n * ONE).toString(),
      deposit: { inboxIndex: "2", amount: (9n * ONE).toString(), claimed: false },
    })
    const ledger = savingsLedger(
      [first, failed.out, proving.out, pending],
      burns(failed.burn, proving.burn),
    )
    expect(ledger).toMatchObject({ putIn: 107n * ONE, takenOut: 0n, counted: 1, excluded: [] })
    expect(ledger.shares).toBe(sharesFor(107n * ONE))
  })

  it("names a rebuilt move out with no value when it left, and the total is then unknown, never the full value", () => {
    const first = landed(107n * ONE)
    const { out, burn } = left(40n * ONE, "done")
    const ledger = savingsLedger([first, out], burns(burn))
    expect(ledger.counted).toBe(2)
    expect(ledger.excluded).toEqual([
      {
        withdrawalLocalId: out.withdrawalLocalId,
        reason: "no value when it left",
        backfilling: true,
      },
    ])
    expect(savingsEarned(ledger, 70n * ONE)).toBeUndefined()
    // Still being read from its escrow run: the figure is pending, not gone.
    expect(savingsEarningsPending(ledger)).toBe(true)
    expect(ledger.shares).toBe(sharesFor(107n * ONE) - 40n * ONE)
    // A move out whose burn has no record counts as mined.
    expect(savingsLedger([first, left(1n * ONE, "done", ONE).out], burns()).takenOut).toBe(ONE)
  })

  it("still adds up when the shares held differ from the records by dust", () => {
    const ledger = savingsLedger([landed(107n * ONE)], burns())
    const held = ledger.shares + 3n
    expect(held).not.toBe(ledger.shares)
    expect(savingsEarned(ledger, 108n * ONE)).toBe(1n * ONE)
  })

  it("names a claimed move in whose figures cannot be derived; the total is unknown, never the value now", () => {
    const rebuilt = move("in", {
      amount: (260n * ONE).toString(),
      deposit: { inboxIndex: "1", amount: sharesFor(258n * ONE).toString(), claimed: true },
    })
    const ledger = savingsLedger([rebuilt], burns())
    expect(ledger.excluded).toEqual([
      {
        withdrawalLocalId: rebuilt.withdrawalLocalId,
        reason: "no net or burn figures",
        backfilling: true,
      },
    ])
    expect(savingsEarned(ledger, 752n * ONE)).toBeUndefined()
    // Once its escrow run turned out to hold no vault event, the figure is gone for good, with the reason.
    const unknown = savingsLedger(
      [{ ...rebuilt, vaultUnknown: "no vault Deposit for its shares in 0xab", vaultLookup: 2 }],
      burns(),
    )
    expect(unknown.excluded).toEqual([
      {
        withdrawalLocalId: rebuilt.withdrawalLocalId,
        reason: "no vault Deposit for its shares in 0xab",
        backfilling: false,
      },
    ])
    expect(savingsEarningsPending(unknown)).toBe(false)
    expect(savingsEarned(unknown, 752n * ONE)).toBeUndefined()
    expect(savingsLedger([], burns())).toEqual({
      putIn: 0n,
      takenOut: 0n,
      counted: 0,
      shares: 0n,
      excluded: [],
    })
  })

  it("takes the vault's own figures from the escrow runs first: rebuilt in and out backfilled from receipts", () => {
    const TX = `0x${"ab".repeat(32)}` as const
    const rebuiltIn = move("in", {
      amount: (260n * ONE).toString(),
      deposit: {
        inboxIndex: "1",
        amount: sharesFor(254n * ONE).toString(),
        claimed: true,
        txHash: TX,
      },
      vault: {
        txHash: TX,
        assets: ((25471n * ONE) / 100n).toString(),
        shares: sharesFor(254n * ONE).toString(),
      },
    })
    const rebuiltOut = move("out", {
      amount: (100n * ONE).toString(),
      deposit: { inboxIndex: "2", amount: (106n * ONE).toString(), claimed: true, txHash: TX },
      vault: { txHash: TX, assets: (107n * ONE).toString(), shares: (100n * ONE).toString() },
    })
    // A flow-made move in whose quote said 50 but whose vault figure says 49.9: the vault wins.
    const quoted = move("in", {
      amount: (51n * ONE).toString(),
      net: (50n * ONE).toString(),
      deposit: { inboxIndex: "3", amount: (47n * ONE).toString(), claimed: true },
      vault: {
        txHash: TX,
        assets: ((499n * ONE) / 10n).toString(),
        shares: (47n * ONE).toString(),
      },
    })
    const ledger = savingsLedger([rebuiltIn, rebuiltOut, quoted], burns())
    expect(ledger.excluded).toEqual([])
    expect(ledger.putIn).toBe((25471n * ONE) / 100n + (499n * ONE) / 10n)
    expect(ledger.takenOut).toBe(107n * ONE)
    // Earned = value now + out - in.
    expect(savingsEarned(ledger, 200n * ONE)).toBe(
      200n * ONE + 107n * ONE - (25471n * ONE) / 100n - (499n * ONE) / 10n,
    )
    expect(savingsMoveBasis(quoted, undefined)).toBe((499n * ONE) / 10n)
  })

  it("shows a figure at once from the quote while the vault's figures are still to come", () => {
    // A phone-built move out: its quote's value is there, the vault's Withdraw is not yet read.
    const first = landed(107n * ONE)
    const { out, burn } = left(40n * ONE, "done", (428n * ONE) / 10n)
    const ledger = savingsLedger([first, out], burns({ ...burn, finalizeTxHash: undefined }))
    expect(ledger.excluded).toEqual([])
    expect(savingsEarned(ledger, (642n * ONE) / 10n)).toBe(0n)
  })

  it("waits for a rebuilt move out's figures only while a lookup may still find them", () => {
    const first = landed(107n * ONE)
    const { out, burn } = left(40n * ONE, "done")
    const pending = savingsLedger([first, out], burns(burn))
    expect(pending.excluded[0]?.backfilling).toBe(true)
    expect(savingsEarningsPending(pending)).toBe(true)
    // An unknown from an older lookup does not stick: still pending.
    const stale = savingsLedger(
      [first, { ...out, vaultUnknown: "no vault event on the escrow run" }],
      burns(burn),
    )
    expect(stale.excluded[0]?.backfilling).toBe(true)
    // This lookup's unknown is for good.
    const gone = savingsLedger(
      [
        first,
        { ...out, vaultUnknown: "no release paying its escrow up to block 61", vaultLookup: 2 },
      ],
      burns(burn),
    )
    expect(gone.excluded[0]).toMatchObject({
      backfilling: false,
      reason: "no release paying its escrow up to block 61",
    })
    expect(savingsEarningsPending(gone)).toBe(false)
  })

  it("holds a move out sent but not yet seen mined as pending, so the total waits rather than reads a loss", () => {
    const first = landed(107n * ONE)
    const { out, burn } = left(100n * ONE, "submitting", 107n * ONE)
    const ledger = savingsLedger([first, out], burns({ ...burn, l2TxHash: `0x${"5a".repeat(32)}` }))
    expect(ledger.counted).toBe(2)
    expect(ledger.excluded).toEqual([
      {
        withdrawalLocalId: out.withdrawalLocalId,
        reason: "burn sent, not yet mined",
        backfilling: true,
      },
    ])
    expect(savingsEarningsPending(ledger)).toBe(true)
  })
})
