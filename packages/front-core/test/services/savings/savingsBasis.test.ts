import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { savingsCostBasis, savingsMoveBasis } from "../../../src/core/services/savings/savingsBasis"
import type { SavingsMoveRecord } from "../../../src/core/services/savings/types"

const ONE = 10n ** 18n
/** Shares at a 1.07 share price: what `usds` buys. */
const sharesFor = (usds: bigint) => (usds * 100n) / 107n

// Records are created in the order they happened; the replay sorts by start time regardless.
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
const burnt = (shares: bigint, phase: WithdrawalRecord["phase"] = "done") => {
  const out = move("out", { amount: shares.toString() })
  return { out, burn: { localId: out.withdrawalLocalId, phase } as WithdrawalRecord }
}
const burns = (...records: WithdrawalRecord[]) => new Map(records.map((r) => [r.localId, r]))

describe("savingsMoveBasis", () => {
  it("is the quote's net, as on a move claimed before any landed price was kept", () => {
    expect(savingsMoveBasis({ net: (254_71n * ONE) / 100n }, undefined)).toBe(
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

describe("savingsCostBasis", () => {
  it("adds a move in at what it put in and removes a partial move out in proportion to its shares", () => {
    // In: $107 of USDS, 100 shares at 1.07. Out: 40 of them, taking 40% of the basis with them.
    const first = landed(107n * ONE)
    const { out, burn } = burnt(40n * ONE)
    expect(savingsCostBasis([out, first], burns(burn), 60n * ONE)).toBe((107n * ONE * 60n) / 100n)
    // The Add funds path is a move in like any other: alone, the basis is what it put in.
    expect(savingsCostBasis([landed(107n * ONE)], burns(), 100n * ONE)).toBe(107n * ONE)
  })

  it("keeps a partial move out's remaining basis and counts a second move in on top", () => {
    const first = landed(107n * ONE)
    const { out, burn } = burnt(25n * ONE)
    const second = landed((535n * ONE) / 10n)
    expect(savingsCostBasis([second, out, first], burns(burn), 125n * ONE)).toBe(
      (107n * ONE * 75n) / 100n + (535n * ONE) / 10n,
    )
  })

  it("takes a move rebuilt from its burn at the burn's fields, and knows nothing without them", () => {
    const rebuilt = move("in", {
      amount: (260n * ONE).toString(),
      deposit: { inboxIndex: "1", amount: sharesFor(258n * ONE).toString(), claimed: true },
    })
    const burn = {
      localId: rebuilt.withdrawalLocalId,
      phase: "done",
      rawAmount: (260n * ONE).toString(),
      fpcFundingCut: (ONE / 2n).toString(),
      relayerTip: (ONE / 2n).toString(),
      skyMove: { relayerTip: ONE.toString() },
    } as WithdrawalRecord
    expect(savingsCostBasis([rebuilt], burns(burn), sharesFor(258n * ONE))).toBe(258n * ONE)
    expect(savingsCostBasis([rebuilt], burns(), sharesFor(258n * ONE))).toBeUndefined()
  })

  it("knows no basis for shares it cannot see, and leaves pending moves for later", () => {
    const first = landed(107n * ONE)
    expect(savingsCostBasis([first], burns(), 150n * ONE)).toBeUndefined()
    const held = landed(107n * ONE)
    const over = burnt(120n * ONE)
    expect(savingsCostBasis([held, over.out], burns(over.burn), 0n)).toBeUndefined()
    const base = landed(107n * ONE)
    const pending = move("in", {
      net: (10n * ONE).toString(),
      deposit: { inboxIndex: "1", amount: (10n * ONE).toString(), claimed: false },
    })
    const { out, burn } = burnt(40n * ONE, "submitting")
    expect(savingsCostBasis([base, pending, out], burns(burn), 100n * ONE)).toBe(107n * ONE)
    expect(savingsCostBasis([], burns(), 0n)).toBe(0n)
  })
})
