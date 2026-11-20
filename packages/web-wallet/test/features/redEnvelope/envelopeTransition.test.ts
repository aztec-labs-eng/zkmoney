import { describe, expect, it } from "vitest"
import {
  envelopeTransition,
  INITIAL_ENVELOPE,
  type EnvelopeEvent,
  type EnvelopeFlowState,
} from "../../../src/features/redEnvelope/EnvelopeScreen/envelopeTransition"

const run = (events: EnvelopeEvent[], from: EnvelopeFlowState = INITIAL_ENVELOPE) =>
  events.reduce(envelopeTransition, from)
const share = { type: "opened", amount: 150n, best: true } as const

describe("envelopeTransition", () => {
  it("reveals a share read while the screen watched the claim", () => {
    const steps = [{ type: "claim" }, { type: "claimSent" }, { type: "pending" }, share] as const
    expect(run([...steps])).toMatchObject({
      phase: "revealing",
      share: { amount: 150n, best: true },
    })
    expect(run([...steps, { type: "revealed" }]).phase).toBe("revealed")
  })

  it("shows a share read on arrival open at once", () => {
    expect(run([share])).toMatchObject({ phase: "revealed", share: { amount: 150n } })
  })

  it("keeps the first share it read", () => {
    expect(run([share, { type: "opened", amount: 1n, best: false }]).share).toEqual({
      amount: 150n,
      best: true,
    })
  })

  it("returns to idle with the code when the claim fails, and with none when it is cancelled", () => {
    expect(
      run([{ type: "claim" }, { type: "claimFailed", code: "redEnvelope.empty" }]),
    ).toMatchObject({ phase: "idle", sent: false, error: "redEnvelope.empty" })
    expect(run([{ type: "claim" }, { type: "cancelled" }])).toMatchObject({ phase: "idle" })
    expect(run([{ type: "claim" }, { type: "cancelled" }]).error).toBeUndefined()
  })

  it("claims once: a second tap while claiming or after the share changes nothing", () => {
    const claiming = run([{ type: "claim" }, { type: "claimSent" }])
    expect(run([{ type: "claim" }], claiming)).toBe(claiming)
    const opened = run([share])
    expect(run([{ type: "claim" }], opened)).toBe(opened)
  })

  it("follows a claim found waiting on arrival", () => {
    expect(run([{ type: "pending" }])).toMatchObject({ phase: "waiting", sent: true })
  })

  it("holds one refund at a time and keeps its failure's code", () => {
    const refunding = run([{ type: "refund" }])
    expect(refunding.refunding).toBe(true)
    expect(run([{ type: "refund" }], refunding)).toBe(refunding)
    expect(run([{ type: "refundFailed", code: "redEnvelope.stillOpen" }], refunding)).toMatchObject(
      {
        refunding: false,
        refundError: "redEnvelope.stillOpen",
      },
    )
    expect(run([{ type: "refunded" }], refunding).refunding).toBe(false)
  })
})
