import { describe, expect, it } from "vitest"
import { cardFigures } from "../../src/card/cardFigures"

const funds = { finalAvailable: 100n, latestAvailable: 100n, cardCredit: 0n, pendingWithdrawal: 0n }

describe("cardFigures", () => {
  it("never counts card credit as withdrawable", () => {
    expect(cardFigures({ ...funds, cardCredit: 30n }, [])).toMatchObject({
      withdrawable: 100n,
      spendable: 130n,
      cardCredit: 30n,
    })
  })

  it("subtracts pending authorizations from both figures", () => {
    expect(cardFigures(funds, [{ id: "a", amount: 40n }])).toMatchObject({
      withdrawable: 60n,
      spendable: 60n,
      pending: 40n,
    })
  })

  it("shows a deposit that is not final as arriving, not spendable", () => {
    expect(cardFigures({ ...funds, latestAvailable: 150n }, [])).toMatchObject({
      spendable: 100n,
      arriving: 50n,
    })
  })

  it("counts a debit that landed after the final block at once", () => {
    expect(cardFigures({ ...funds, latestAvailable: 70n }, [])).toMatchObject({ withdrawable: 70n })
  })

  it("subtracts a pending independent withdrawal and never goes below zero", () => {
    expect(
      cardFigures({ ...funds, pendingWithdrawal: 90n }, [{ id: "a", amount: 40n }]),
    ).toMatchObject({ withdrawable: 0n, spendable: 0n })
  })
})
