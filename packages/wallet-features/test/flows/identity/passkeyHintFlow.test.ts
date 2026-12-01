/** The passkey hint: which prompts count a showing, and when the line goes. */
import { describe, expect, it } from "vitest"
import { createProver } from "@obsidion/front-core/headless"
import { HINT_SHOWINGS, openPasskeyHintFlow } from "../../../src/flows/identity/passkeyHintFlow"

/** A started hint over the page's prover, its showings counted as the device keys count them. */
function world({ shown = true, counted = 0, upFirst = false } = {}) {
  const prover = createProver({ now: () => 0 })
  if (upFirst) prover.signing.start()
  let count = counted
  let dismissed = 0
  const flow = openPasskeyHintFlow(shown, () => ({
    progress: prover.progress,
    countShowing: async () => (count < HINT_SHOWINGS ? count++ : count),
    saveDismissed: () => void dismissed++,
  }))
  const shownNow = new AbortController()
  flow.start(shownNow.signal)
  /** One passkey prompt, then the counts it started land. */
  const prompt = async () => {
    prover.signing.start()
    prover.signing.end()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return {
    flow,
    shownNow,
    prover,
    prompt,
    counted: () => count,
    dismissed: () => dismissed,
  }
}

describe("the passkey hint", () => {
  it("counts each later prompt and goes once the showings are spent", async () => {
    const w = world({ counted: 1 })
    await w.prompt()
    await w.prompt()
    expect(w.counted()).toBe(3)
    expect(w.flow.show.get()).toBe(true)
    await w.prompt()
    expect(w.flow.show.get()).toBe(false)
  })

  it("leaves the prompt already up when the line appeared uncounted", async () => {
    const w = world({ upFirst: true })
    w.prover.signing.end()
    await w.prompt()
    expect(w.counted()).toBe(1)
  })

  it("counts nothing while hidden, after a dismissal, or once its screen goes", async () => {
    const hidden = world({ shown: false })
    await hidden.prompt()
    expect(hidden.counted()).toBe(0)
    const dismissed = world()
    dismissed.flow.dismiss()
    await dismissed.prompt()
    expect([dismissed.counted(), dismissed.dismissed()]).toEqual([0, 1])
    expect(dismissed.flow.show.get()).toBe(false)
    const gone = world()
    gone.shownNow.abort()
    await gone.prompt()
    expect(gone.counted()).toBe(0)
  })
})
