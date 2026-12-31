import { describe, expect, it } from "vitest"
import { selectSpeedCards } from "../../src/withdraw/speedCards"

type Input = Parameters<typeof selectSpeedCards>[0]
const offer = { standardEtaSeconds: 2_400, fasterEtaSeconds: 180, tipLabel: "$0.50" }
/** The words a refusal shows: the view passes them through, so any text stands in. */
const REFUSED = "refused"

/** What a card view decides, without its words. */
const state = (input: Input) => {
  const view = selectSpeedCards(input)
  const [fast, standard] = view.cards
  return {
    order: view.cards.map((card) => card.id),
    selected: view.selected,
    disabled: [fast!.disabled, standard!.disabled],
    fastEta: fast!.eta !== undefined,
    tip: fast!.detail !== undefined,
    standardDetail: standard!.detail !== undefined,
    settledNote: view.settledNote !== undefined,
    blocked: view.blockedNote === REFUSED && fast!.note === REFUSED,
  }
}

describe("selectSpeedCards", () => {
  it.each<[string, Input, Partial<ReturnType<typeof state>>]>([
    [
      "selects nothing and disables both cards while the first offer loads",
      { loading: true, selected: undefined, settled: false },
      { selected: undefined, disabled: [true, true], tip: false, standardDetail: false },
    ],
    [
      "shows Standard's time once known, while Fast still loads",
      { loading: true, selected: undefined, settled: false, standardEtaSeconds: 2_400 },
      { disabled: [true, true], standardDetail: true },
    ],
    [
      "falls back to Standard when no fast offer stands",
      { loading: false, selected: "faster", settled: false, standardEtaSeconds: 2_400 },
      { selected: "standard", disabled: [true, false], tip: false },
    ],
    [
      "shows Fast's time and tip when an offer stands",
      { loading: false, selected: "faster", settled: false, ...offer },
      { selected: "faster", disabled: [false, false], fastEta: true, tip: true, blocked: false },
    ],
    [
      "picks Fast with no tip and disables both cards when no tip would help",
      { loading: false, selected: "standard", settled: true, blocked: REFUSED, ...offer },
      { selected: "faster", disabled: [true, true], tip: false, settledNote: true, blocked: false },
    ],
    [
      "disables Fast and says why when it is refused",
      { loading: false, selected: "standard", settled: false, blocked: REFUSED, ...offer },
      { selected: "standard", disabled: [true, false], blocked: true },
    ],
  ])("%s", (_, input, expected) => {
    expect(state(input)).toMatchObject({ order: ["faster", "standard"], ...expected })
  })
})
