/** Every donate event against every state: one table pins each guard. */
import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import {
  donateStart,
  donateTransition,
  type DonateEvent,
  type DonateLimits,
  type DonateState,
} from "../../../src/flows/donate/donateTransition"

const dai = (amount: string) => parseUnits(amount, 18)
const OK: DonateLimits = { terms: false, maxAtomic: dai("4999") }
const OVER: DonateLimits = { ...OK, maxAtomic: dai("10") }
const UNPRICED: DonateLimits = { ...OK, maxAtomic: undefined }
const TERMS: DonateLimits = { ...OK, terms: true }

const idle = donateStart(undefined, 18)
const STATES: Record<string, DonateState> = {
  idle,
  noAmount: { ...idle, choice: { kind: "other", text: "" } },
  accepted: { ...idle, accepted: true },
  confirming: { ...idle, confirming: true },
}

const PRESET = { kind: "preset", atomic: dai("10") } as const
const OTHER = { kind: "other", text: "75", atomic: dai("75") } as const
const EVENTS: Record<string, DonateEvent> = {
  preset: { type: "pick", choice: PRESET },
  other: { type: "pick", choice: OTHER },
  accept: { type: "accept", accepted: true },
  confirm: { type: "confirm", limits: OK },
  confirmOver: { type: "confirm", limits: OVER },
  confirmUnpriced: { type: "confirm", limits: UNPRICED },
  confirmTerms: { type: "confirm", limits: TERMS },
  close: { type: "close" },
}

const EDITS = { preset: { choice: PRESET }, other: { choice: OTHER }, accept: { accepted: true } }

/** What each event changes in each state; absent means it leaves the state as it is. */
const CHANGES: Record<string, Partial<Record<string, Partial<DonateState>>>> = {
  idle: { ...EDITS, confirm: { confirming: true } },
  noAmount: EDITS,
  accepted: {
    ...EDITS,
    confirm: { confirming: true },
    confirmTerms: { confirming: true },
  },
  confirming: { ...EDITS, close: { confirming: false } },
}

describe("donateTransition", () => {
  for (const [stateName, state] of Object.entries(STATES))
    for (const [eventName, event] of Object.entries(EVENTS))
      it(`${eventName} in ${stateName}`, () => {
        const next = donateTransition(state, event)
        const change = CHANGES[stateName]![eventName]
        if (!change) expect(next).toEqual(state)
        else expect(next).toEqual({ ...state, ...change })
      })

  it("opens on the preset or the Other amount a link names", () => {
    expect(donateStart(100n, 18).choice).toEqual({ kind: "preset", atomic: dai("100") })
    expect(donateStart(75n, 18).choice).toEqual({ kind: "other", text: "75", atomic: dai("75") })
    expect(donateStart(undefined, 6).choice).toEqual({ kind: "preset", atomic: 50_000_000n })
  })
})
