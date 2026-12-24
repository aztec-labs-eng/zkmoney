/** One announce per request, under an index no other request takes. */
import { memoryStore, type IndexedLinkKey, type QueryState } from "@obsidion/front-core/headless"
import { randomLinkKey, type LinkKey } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { shortLinks, type LinkKeys } from "../../../src/flows/requests/shortLinks"

const BYTES = new Uint8Array([1, 2, 3])
/** An any-amount request. */
const ANY = { atomic: 0n, decimals: 18 }

const FREE: IndexedLinkKey[] = [4, 5, 6].map((index) => ({ index, key: randomLinkKey() }))
const [FIRST, SECOND, THIRD] = FREE as [IndexedLinkKey, IndexedLinkKey, IndexedLinkKey]

/** The part over an announce the case lands or fails, recording what it saves and sends, in order. */
function links(value: Partial<LinkKeys> = {}) {
  const log: [step: "take" | "announce" | "save", requestId: string, index?: number][] = []
  /** The request each key's link opens on chain; null for one that does not read. */
  const chain = new Map<LinkKey, string | null>()
  let land = (): void => undefined
  let fail = (_e: Error): void => undefined
  const indexOf = (key: LinkKey) => FREE.find((link) => link.key === key)?.index
  const keys = memoryStore<QueryState<LinkKeys>>({
    status: "ready",
    value: { free: FREE, taken: new Map(), ...value },
    refreshing: false,
  })
  const part = shortLinks({
    keys: keys.readonly,
    take: async (requestId, index) => void log.push(["take", requestId, index]),
    opens: async (key) => chain.get(key),
    announce: async (requestId, key, _bytes, _amount, unpublished) => {
      if (!(await unpublished())) return
      log.push(["announce", requestId, indexOf(key)])
      return new Promise<void>((resolve, reject) => {
        land = resolve
        fail = reject
      })
    },
    save: async (requestId, key) => void log.push(["save", requestId, indexOf(key)]),
  })
  /** Hands `requestId` out: `sent` once its announce is out. */
  const start = (requestId: string) => {
    const published = part.publish(requestId, BYTES, ANY)
    return { published, sent: new Promise((resolve) => setTimeout(resolve, 0)) }
  }
  return { part, log, chain, start, land: () => land(), fail: () => fail(new Error("rejected")) }
}

describe("shortLinks", () => {
  it("saves the index before it announces the link it showed, once", async () => {
    const { part, log, start, land } = links()
    expect(part.of("r1").get()).toEqual({ ...FIRST, status: "idle" })
    const { published, sent } = start("r1")
    await sent
    land()
    await published
    await part.publish("r1", BYTES, ANY)
    expect(part.of("r1").get()).toEqual({ ...FIRST, status: "ready" })
    expect(log).toEqual([
      ["take", "r1", 4],
      ["announce", "r1", 4],
      ["save", "r1", 4],
    ])
  })

  it("moves every other request to the next index as soon as one is handed out", () => {
    const { part, start } = links()
    expect(part.of("r2").get()).toEqual({ ...FIRST, status: "idle" })
    start("r1")
    expect(part.of("r2").get()).toEqual({ ...SECOND, status: "idle" })
    start("r2")
    expect(part.of("r1").get()).toEqual({ ...FIRST, status: "publishing" })
    expect(part.of("r2").get()).toEqual({ ...SECOND, status: "publishing" })
    expect(part.of("r3").get()).toEqual({ ...THIRD, status: "idle" })
  })

  it("a failed announce keeps the link, which the next hand-out publishes", async () => {
    const { part, log, start, land, fail } = links()
    const failed = start("r1")
    await failed.sent
    fail()
    await failed.published
    expect(part.of("r1").get()).toEqual({ ...FIRST, status: "failed" })
    const retried = start("r1")
    await retried.sent
    land()
    await retried.published
    expect(part.of("r1").get()).toEqual({ ...FIRST, status: "ready" })
    expect(log.filter(([step]) => step === "announce")).toEqual([
      ["announce", "r1", 4],
      ["announce", "r1", 4],
    ])
  })

  it("sends nothing for a link an earlier page published", async () => {
    const taken = new Map([["r1", { ...FIRST, status: "ready" as const }]])
    const { part, log } = links({ free: [SECOND], taken })
    await part.publish("r1", BYTES, ANY)
    expect(part.of("r1").get()).toEqual({ ...FIRST, status: "ready" })
    expect(log).toEqual([])
  })

  it("sends nothing for a link the chain already holds", async () => {
    const { part, log, chain } = links()
    chain.set(FIRST.key, "r1")
    await part.publish("r1", BYTES, ANY)
    expect(part.of("r1").get()?.status).toBe("ready")
    expect(log).toEqual([
      ["take", "r1", 4],
      ["save", "r1", 4],
    ])
  })

  it.each([
    ["another request's", "r9"],
    ["one that does not read", null],
  ])(
    "lets go of a link that is %s, and the next hand-out takes a free one",
    async (_label, opens) => {
      const { part, log, chain, start, land } = links()
      chain.set(FIRST.key, opens)
      await part.publish("r1", BYTES, ANY)
      expect(part.of("r1").get()).toEqual({ ...SECOND, status: "failed" })
      const { published, sent } = start("r1")
      await sent
      land()
      await published
      expect(part.of("r1").get()).toEqual({ ...SECOND, status: "ready" })
      expect(log).toEqual([
        ["take", "r1", 4],
        ["take", "r1", undefined],
        ["take", "r1", 5],
        ["announce", "r1", 5],
        ["save", "r1", 5],
      ])
    },
  )
})
