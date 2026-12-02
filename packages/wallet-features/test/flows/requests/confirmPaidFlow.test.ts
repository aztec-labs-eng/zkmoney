// @vitest-environment node
/** A requester confirming a payment a request link's payer said they made another way. */
import { describe, expect, it } from "vitest"
import { openConfirmPaidFlow } from "../../../src/flows/requests/confirmPaidFlow"

const ID = `0x${"0a".repeat(32)}`

/** A confirm sheet whose each save waits until the test answers or fails it. */
function sheet() {
  const saves: { id: string; answer(): void; fail(e: unknown): void }[] = []
  let done = 0
  const flow = openConfirmPaidFlow(
    {
      requests: {
        markPaidOutside: (id) =>
          new Promise((answer, fail) =>
            saves.push({ id, answer: () => answer({ applied: true }), fail }),
          ),
      },
      id: ID,
    },
    () => ({ done: () => void done++ }),
  )
  const shown = new AbortController()
  flow.start(shown.signal)
  return { flow, saves, shown, closed: () => done }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("confirming a payment made another way", () => {
  it("saves the request paid once, however often it is tapped, then closes", async () => {
    const { flow, saves, closed } = sheet()
    void flow.confirm()
    void flow.confirm()
    expect(saves.map((s) => s.id)).toEqual([ID])
    expect(flow.state.get()).toEqual({ busy: true, failed: false })
    saves[0]!.answer()
    await settle()
    expect(closed()).toBe(1)
  })

  it("stays open when the save fails, to confirm again", async () => {
    const { flow, saves, closed } = sheet()
    void flow.confirm()
    saves[0]!.fail(new Error("database closed"))
    await settle()
    expect(flow.state.get()).toEqual({ busy: false, failed: true })
    expect(closed()).toBe(0)
    void flow.confirm()
    saves[1]!.answer()
    await settle()
    expect(closed()).toBe(1)
  })

  it("closes nothing once the sheet has gone", async () => {
    const { flow, saves, shown, closed } = sheet()
    void flow.confirm()
    shown.abort()
    saves[0]!.answer()
    await settle()
    expect(closed()).toBe(0)
  })
})
