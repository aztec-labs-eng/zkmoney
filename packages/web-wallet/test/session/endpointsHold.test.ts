/** The endpoints hold: one per showing of the screen that holds, whatever else holds. */
import { describe, expect, it } from "vitest"
import { memoryStore } from "@obsidion/front-core"
import { openEndpointsHold } from "../../src/session/endpointsHold"

describe("the endpoints hold", () => {
  it("holds while its screen shows, once per showing, and lets go when the screen goes", () => {
    const holds = memoryStore(0)
    const other = new AbortController()
    openEndpointsHold(() => ({ holds })).start(other.signal)
    const hold = openEndpointsHold(() => ({ holds }))
    // StrictMode shows the screen, ends that showing and shows it again.
    const replayed = new AbortController()
    hold.start(replayed.signal)
    replayed.abort()
    const shown = new AbortController()
    hold.start(shown.signal)
    expect(holds.get()).toBe(2)
    shown.abort()
    expect(holds.get()).toBe(1)
    other.abort()
    expect(holds.get()).toBe(0)
  })
})
