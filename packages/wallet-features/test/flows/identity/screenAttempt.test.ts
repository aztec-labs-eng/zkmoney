/**
 * A screen's attempt lasts as long as its showing: the end aborts the command, marks the passkey
 * attempt it ran as unmounted and cancels the screen's gate, and a newer command aborts the one
 * before.
 */
import { describe, expect, it } from "vitest"
import { openScreenAttempt } from "../../../src/flows/identity/screenAttempt"

describe("the screen attempt", () => {
  it("ends the command, the passkey attempt and the gate with the showing", () => {
    const ended: string[] = []
    const attempt = { current: { unmounted: () => ended.push("unmounted") } }
    const screen = openScreenAttempt(() => ({ attempt, cancel: () => ended.push("cancelled") }))
    const showing = new AbortController()
    screen.start(showing.signal)
    const command = screen.begin()
    showing.abort()
    expect(command.aborted).toBe(true)
    expect(ended).toEqual(["unmounted", "cancelled"])
  })

  it("aborts a command when a newer one begins, and leaves the newer one running", () => {
    const screen = openScreenAttempt(() => ({}))
    screen.start(new AbortController().signal)
    const first = screen.begin()
    const second = screen.begin()
    expect(first.aborted).toBe(true)
    expect(second.aborted).toBe(false)
    screen.abort()
    expect(second.aborted).toBe(true)
  })
})
