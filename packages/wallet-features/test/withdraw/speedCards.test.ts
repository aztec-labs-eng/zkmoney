import { describe, expect, it } from "vitest"
import { fmt } from "../../src/fmt"
import { selectSpeedCards } from "../../src/withdraw/speedCards"
import { etaLabel } from "../../src/withdraw/withdrawalSpeed"
import speedCopy from "../../src/withdraw/WithdrawalSpeedPicker.copy"
import cardsCopy from "../../src/withdraw/WithdrawFlow/SpeedCards/SpeedCards.copy"

describe("selectSpeedCards", () => {
  it("disables both cards while loading without an offer", () => {
    const view = selectSpeedCards({
      loading: true,
      selected: undefined,
      settled: false,
    })
    expect(view.selected).toBeUndefined()
    expect(view.cards).toEqual([
      { id: "faster", title: cardsCopy.fast, eta: speedCopy.checking, disabled: true },
      {
        id: "standard",
        title: cardsCopy.standard,
        eta: speedCopy.checking,
        detail: undefined,
        spokenEta: undefined,
        disabled: true,
      },
    ])
  })

  it("shows the known standard ETA while Fast is still loading", () => {
    const standardEta = etaLabel(2_400)
    const view = selectSpeedCards({
      loading: true,
      selected: undefined,
      settled: false,
      standardEtaSeconds: 2_400,
    })
    expect(view.cards[1]).toEqual({
      id: "standard",
      title: cardsCopy.standard,
      eta: standardEta,
      detail: cardsCopy.onceConfirmed,
      spokenEta: fmt(speedCopy.eta, { eta: standardEta }),
      disabled: true,
    })
  })

  it("disables Fast and selects Standard when no fast offer stands", () => {
    const standardEta = etaLabel(2_400)
    const view = selectSpeedCards({
      loading: false,
      selected: "faster",
      settled: false,
      standardEtaSeconds: 2_400,
    })
    expect(view.selected).toBe("standard")
    expect(view.cards[0]).toEqual({
      id: "faster",
      title: cardsCopy.fast,
      eta: cardsCopy.unavailable,
      disabled: true,
    })
    expect(view.cards[1]).toMatchObject({
      id: "standard",
      eta: standardEta,
      detail: cardsCopy.onceConfirmed,
      disabled: false,
    })
  })

  it("formats Fast with tip and Standard with once-confirmed when an offer stands", () => {
    const fastEta = etaLabel(180)
    const standardEta = etaLabel(2_400)
    const tip = "$0.50"
    const view = selectSpeedCards({
      loading: false,
      selected: "faster",
      settled: false,
      standardEtaSeconds: 2_400,
      fasterEtaSeconds: 180,
      tipLabel: tip,
    })
    expect(view.selected).toBe("faster")
    expect(view.settledNote).toBeUndefined()
    expect(view.blockedNote).toBeUndefined()
    expect(view.cards).toEqual([
      {
        id: "faster",
        title: cardsCopy.fast,
        eta: fastEta,
        detail: fmt(cardsCopy.tip, { tip }),
        note: undefined,
        disabled: false,
      },
      {
        id: "standard",
        title: cardsCopy.standard,
        eta: standardEta,
        detail: cardsCopy.onceConfirmed,
        spokenEta: fmt(speedCopy.eta, { eta: standardEta }),
        disabled: false,
      },
    ])
  })

  it("disables both cards and omits the tip and any refusal when the offer is settled", () => {
    const view = selectSpeedCards({
      loading: false,
      selected: "standard",
      settled: true,
      blocked: speedCopy.balanceBlocked,
      standardEtaSeconds: 200,
      fasterEtaSeconds: 180,
      tipLabel: "$0.50",
    })
    expect(view.selected).toBe("faster")
    expect(view.settledNote).toBe(speedCopy.settledNote)
    expect(view.blockedNote).toBeUndefined()
    expect(view.cards[0]).toMatchObject({ detail: undefined, note: undefined, disabled: true })
    expect(view.cards[1]).toMatchObject({ disabled: true })
  })

  it("disables Fast and surfaces the blocked reason when refused", () => {
    const view = selectSpeedCards({
      loading: false,
      selected: "standard",
      settled: false,
      blocked: speedCopy.balanceBlocked,
      standardEtaSeconds: 2_400,
      fasterEtaSeconds: 180,
      tipLabel: "$0.50",
    })
    expect(view.selected).toBe("standard")
    expect(view.blockedNote).toBe(speedCopy.balanceBlocked)
    expect(view.cards[0]).toMatchObject({ note: speedCopy.balanceBlocked, disabled: true })
    expect(view.cards[1]).toMatchObject({ disabled: false })
  })
})
