/** One announce per request: a tap while it publishes joins it, and a failed one re-keys the link. */
import { createPace } from "@obsidion/core/cadence"
import { fixed, memoryStore, queries } from "@obsidion/front-core/headless"
import type { LinkAnnouncer, LinkKey } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { shortLinks } from "../../../src/flows/requests/shortLinks"

const BYTES = new Uint8Array([1, 2, 3])

/** The part over an announce the case lands or fails, recording each announce and save. */
function links() {
  const announced: LinkKey[] = []
  const saved: LinkKey[] = []
  let land = (): void => undefined
  let fail = (_e: Error): void => undefined
  const part = shortLinks(
    queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() }),
    {
      contractService: fixed("contractService", {} as LinkAnnouncer),
      announce: (_requestId, key) => {
        announced.push(key)
        return new Promise<void>((resolve, reject) => {
          land = resolve
          fail = reject
        })
      },
      save: async (_requestId, key) => void saved.push(key),
    },
  )
  return { part, announced, saved, land: () => land(), fail: (e: Error) => fail(e) }
}

describe("shortLinks", () => {
  it("publishes the key it first handed out, once", async () => {
    const { part, announced, saved, land } = links()
    const { key } = part.of("r1").get()
    expect(part.of("r1").get()).toEqual({ key, status: "idle" })
    const published = part.publish("r1", BYTES, 0)
    land()
    await published
    await part.publish("r1", BYTES, 0)
    expect(part.of("r1").get()).toEqual({ key, status: "ready" })
    expect(announced).toEqual([key])
    expect(saved).toEqual([key])
  })

  it("a second tap while publishing joins the announce in flight", async () => {
    const { part, announced, land } = links()
    const first = part.publish("r1", BYTES, 0)
    expect(part.of("r1").get().status).toBe("publishing")
    const second = part.publish("r1", BYTES, 0)
    land()
    await Promise.all([first, second])
    expect(announced).toHaveLength(1)
    expect(part.of("r1").get().status).toBe("ready")
  })

  it("a failed announce leaves a fresh key, which the next hand-out publishes", async () => {
    const { part, announced, saved, land, fail } = links()
    const { key } = part.of("r1").get()
    const failed = part.publish("r1", BYTES, 0)
    fail(new Error("rejected"))
    await failed
    const fresh = part.of("r1").get()
    expect(fresh.status).toBe("failed")
    expect(fresh.key).not.toEqual(key)
    const retried = part.publish("r1", BYTES, 0)
    land()
    await retried
    expect(announced).toEqual([key, fresh.key])
    expect(part.of("r1").get()).toEqual({ key: fresh.key, status: "ready" })
    expect(saved).toEqual([fresh.key])
  })
})
