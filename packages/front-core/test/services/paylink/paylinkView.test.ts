// @vitest-environment node
// The link codec's byte checks need one realm, which jsdom splits.
import { describe, expect, it } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { NOTE_RETRIES, type LinkReadStash } from "../../../src/core/services/paylink/linkStatus"
import type { LinkView } from "../../../src/core/services/paylink/linkView"
import { paylinkView } from "../../../src/core/services/paylink/paylinkView"
import { queries } from "../../../src/engine/query"
import { memoryStore } from "../../../src/engine/store"
import { FACTS, fragmentOf, memoryStash } from "./linkFixtures"

const NOW = 1_800_000_000
const NOTE = { amount: "25", claimableFrom: NOW - 100, txHash: "0xfund" }

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * The view over a chain that answers each read with the next of `answers`, the last one standing.
 * Signalled, as in a test world: a poll reads only on a wake.
 */
function viewOver(answers: Partial<LinkView>[], stash: LinkReadStash = memoryStash()) {
  const pace = createPace({ signalled: true })
  const query = queries({ pace, visible: memoryStore(true).readonly, now: () => Date.now() })
  const chain = { reads: 0 }
  const view = paylinkView(query, {
    facts: FACTS,
    stash,
    view: async (fragment) => {
      const answer = answers[Math.min(chain.reads++, answers.length - 1)]
      return { fragment, status: "unclaimed", flavor: "direct", ...answer }
    },
    chainSeconds: async () => NOW,
  })
  return { pace, chain, view }
}

describe("paylinkView", () => {
  it.each([
    ["unclaimed, its note read", fragmentOf(), [NOTE], "unclaimed"],
    ["claimed", fragmentOf(), [{ status: "claimed" as const }], "claimed"],
    [
      "expired by the chain's clock",
      fragmentOf(),
      [{ ...NOTE, claimableUntil: NOW - 1 }],
      "expired",
    ],
    ["retired", fragmentOf({ rollupVersion: 2 }), [{ status: "retired" as const }], "retired"],
    ["malformed", "not-a-link", [], "malformed"],
    ["refused, as an email-locked link", fragmentOf({ email: true }), [], "refused"],
  ])("shows a link %s, and reads it no more", async (_, fragment, answers, status) => {
    const { pace, chain, view } = viewOver(answers)
    const entry = view(fragment)
    const off = entry.subscribe(() => {})
    await settle()
    const state = entry.get()
    expect(state.status === "ready" && state.value.status).toBe(status)
    const reads = chain.reads
    pace.wake()
    await settle()
    expect(chain.reads).toBe(reads)
    off()
  })

  it("names its entry by the link's identity, never its fragment", () => {
    const fragment = fragmentOf()
    const { view } = viewOver([NOTE])
    expect(view(fragment).name).not.toContain(fragment)
    expect(view(fragment).name).toBe(view(fragment).name)
    expect(view(fragmentOf({ secret: 8n })).name).not.toBe(view(fragment).name)
  })

  it("reads a note it keeps missing ${NOTE_RETRIES} times more, then holds", async () => {
    const { pace, chain, view } = viewOver([{}])
    const entry = view(fragmentOf())
    const off = entry.subscribe(() => {})
    await settle()
    for (let wake = 0; wake < NOTE_RETRIES + 3; wake++) {
      pace.wake()
      await settle()
    }
    expect(chain.reads).toBe(NOTE_RETRIES + 1)
    const state = entry.get()
    expect(state.status === "ready" && state.value).toMatchObject({
      status: "unclaimed",
      noteRead: false,
      attempt: NOTE_RETRIES,
    })
    off()
  })

  it("keeps the note an earlier read found through a read that misses it", async () => {
    const stash = memoryStash()
    const fragment = fragmentOf()
    const first = viewOver([NOTE], stash)
    const offFirst = first.view(fragment).subscribe(() => {})
    await settle()
    offFirst()

    const { pace, view } = viewOver([{}, NOTE], stash)
    const entry = view(fragment)
    const seen: unknown[] = []
    const off = entry.subscribe(() => {
      const state = entry.get()
      if (state.status === "ready") seen.push(state.value)
    })
    await settle()
    expect(seen.at(-1)).toMatchObject({ ...NOTE, noteRead: false, attempt: 0 })
    pace.wake()
    await settle()
    expect(seen.at(-1)).toMatchObject({ ...NOTE, noteRead: true, attempt: 1 })
    off()
  })

  it("reads a settled link again on refresh", async () => {
    const { chain, view } = viewOver([NOTE, { status: "claimed" }])
    const entry = view(fragmentOf())
    const off = entry.subscribe(() => {})
    await settle()
    entry.refresh()
    await settle()
    const state = entry.get()
    expect(state.status === "ready" && state.value.status).toBe("claimed")
    expect(chain.reads).toBe(2)
    off()
  })
})
