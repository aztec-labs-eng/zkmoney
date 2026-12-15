/** The Card tab's first screens show the state of the Card tab's own store. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { memoryStore } from "@obsidion/front-core"
import { cardUiTransition, initialCardUi, type CardUi, type CardUiEvent } from "@obsidion/wallet-features/card/cardUi"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { CardEligibility } from "../../../src/ui/card/CardEligibility/CardEligibility"
import { CardPending } from "../../../src/ui/card/CardPending/CardPending"

/** The glass buttons measure themselves; jsdom has no ResizeObserver. */
beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

let root: Root | undefined
let host: HTMLDivElement | undefined

/** The part of the flow the first screens use, over the real state transition. */
function fakeFlow(initial: Partial<CardUi> = {}) {
  const state = memoryStore<CardUi>({ ...initialCardUi, ...initial })
  const dispatch = (e: CardUiEvent) => state.set(cardUiTransition(state.get(), e))
  return {
    state: state.readonly,
    dispatch,
    chooseCountry: (country: string | undefined) => dispatch({ type: "country", country }),
    checkCountry: () => dispatch({ type: "checked", offered: ["MX"] }),
    begin: () => dispatch({ type: "start" }),
  } as unknown as CardFlow
}

function show(node: React.ReactNode) {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => root!.render(<MemoryRouter>{node}</MemoryRouter>))
}

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
})

const byId = (id: string) => host!.querySelector(`[data-testid="${id}"]`)

describe("the eligibility screen", () => {
  it("asks for a country first, and offers Start only where cards are available", () => {
    const flow = fakeFlow({ country: "MX" })
    show(<CardEligibility flow={flow} />)
    expect(byId("card-country")).not.toBeNull()
    expect(byId("card-start")).toBeNull()
    act(() => (flow as unknown as { checkCountry(): void }).checkCountry())
    expect(byId("card-start")).not.toBeNull()
    expect(byId("card-country")).toBeNull()
  })

  it("closes a country that is not offered, with no Start", () => {
    const flow = fakeFlow({ country: "US", eligibility: "unavailable" })
    show(<CardEligibility flow={flow} />)
    expect(byId("card-start")).toBeNull()
    expect(byId("card-check")).toBeNull()
  })
})

describe("the application status screen", () => {
  it("shows a pending application and a declined one apart", () => {
    show(<CardPending flow={fakeFlow()} declined={false} />)
    expect(byId("card-pending")).not.toBeNull()
    expect(byId("card-declined")).toBeNull()
    act(() => root!.render(<MemoryRouter><CardPending flow={fakeFlow()} declined /></MemoryRouter>))
    expect(byId("card-declined")).not.toBeNull()
    expect(byId("card-pending")).toBeNull()
  })
})
