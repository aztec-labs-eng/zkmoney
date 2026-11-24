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
const VISITOR: DonateLimits = { terms: false, maxAtomic: dai("4999") }
const OK: DonateLimits = {
  ...VISITOR,
  account: { feeAtomic: dai("0.5"), balanceAtomic: dai("1000") },
}
const OVER: DonateLimits = { ...OK, maxAtomic: dai("10") }

const idle = donateStart(undefined, 18)
const STATES: Record<string, DonateState> = {
  idle,
  noAmount: { ...idle, choice: { kind: "other", text: "" } },
  confirming: { ...idle, confirming: true },
  building: { ...idle, confirming: true, stage: "building" },
  failed: { ...idle, failure: { code: "unknown" } },
  donated: { ...idle, donated: dai("50") },
}

const PRESET = { kind: "preset", atomic: dai("10") } as const
const OTHER = { kind: "other", text: "75", atomic: dai("75") } as const
const EVENTS: Record<string, DonateEvent> = {
  preset: { type: "pick", choice: PRESET },
  other: { type: "pick", choice: OTHER },
  accept: { type: "accept", accepted: true },
  confirm: { type: "confirm", limits: OK },
  confirmAsVisitor: { type: "confirm", limits: VISITOR },
  confirmOver: { type: "confirm", limits: OVER },
  close: { type: "close" },
  send: { type: "send", limits: OK },
  sendOver: { type: "send", limits: OVER },
  sendAsVisitor: { type: "send", limits: VISITOR },
  staged: { type: "staged", stage: "submitting" },
  donated: { type: "donated", atomic: dai("50") },
  failed: { type: "failed", failure: { code: "timeout" } },
  cancelled: { type: "cancelled" },
}

/** What the amount and the terms box change while nothing is under way. */
const EDITS = { preset: { choice: PRESET }, other: { choice: OTHER }, accept: { accepted: true } }
const OPENS = { confirm: { confirming: true }, confirmAsVisitor: { confirming: true } }

/** What each event changes in each state; absent means it leaves the state as it is. */
const CHANGES: Record<string, Partial<Record<string, Partial<DonateState>>>> = {
  idle: { ...EDITS, ...OPENS },
  noAmount: EDITS,
  confirming: { ...EDITS, ...OPENS, close: { confirming: false }, send: { stage: "building" } },
  building: {
    staged: { stage: "submitting", confirming: false },
    donated: { stage: undefined, confirming: false, donated: dai("50") },
    failed: { stage: undefined, confirming: false, failure: { code: "timeout" } },
    cancelled: { stage: undefined, confirming: true },
  },
  failed: {
    ...EDITS,
    confirm: { confirming: true, failure: undefined },
    confirmAsVisitor: { confirming: true, failure: undefined },
  },
  donated: {},
}

describe("donateTransition", () => {
  for (const [stateName, state] of Object.entries(STATES))
    for (const [eventName, event] of Object.entries(EVENTS))
      it(`${eventName} in ${stateName}`, () => {
        const next = donateTransition(state, event)
        const change = CHANGES[stateName]![eventName]
        if (!change) expect(next).toBe(state)
        else expect(next).toEqual({ ...state, ...change })
      })

  it("opens on the preset or the Other amount a link names", () => {
    expect(donateStart(100n, 18).choice).toEqual({ kind: "preset", atomic: dai("100") })
    expect(donateStart(75n, 18).choice).toEqual({ kind: "other", text: "75", atomic: dai("75") })
    expect(donateStart(undefined, 6).choice).toEqual({ kind: "preset", atomic: 50_000_000n })
  })
})
