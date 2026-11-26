import { batch, memoryStore } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import type { Bridged } from "../src/app/storeBridge"
import { storeBridge } from "../src/app/storeBridge"

const op = (operationId: string, state: "local" | "sent" | "settled" | "failed") => ({
  operationId,
  flow: "send",
  summary: "$1 to @ana",
  state,
  startedAt: 1,
})

function session() {
  const operations = memoryStore({ records: [op("a", "local")], loaded: true, failed: false })
  const running = memoryStore<readonly ReturnType<typeof op>[]>([op("a", "local")])
  const bridged: Bridged = {
    stores: { operations: operations.readonly, running: running.readonly },
    actions: { sendToContact: async () => ({ txHash: "0x1" }) },
  }
  return { operations, running, bridged }
}

/** Lets the bridge's microtask post what it queued. */
const settle = () => new Promise((resolve) => setTimeout(resolve))

describe("storeBridge", () => {
  it("posts a Store's value on subscribe and after each change, until unsubscribed", async () => {
    const { running, bridged } = session()
    const posted: unknown[] = []
    const bridge = storeBridge(
      () => bridged,
      (values) => posted.push(JSON.parse(values)),
    )
    bridge.subscribe({ id: "r", store: "running" })
    await settle()
    running.set([op("a", "sent")])
    await settle()
    bridge.unsubscribe({ id: "r" })
    running.set([])
    await settle()
    expect(posted).toEqual([{ r: [op("a", "local")] }, { r: [op("a", "sent")] }])
  })

  it("posts the changes of one batch as one message", async () => {
    const { operations, running, bridged } = session()
    const posted: unknown[] = []
    const bridge = storeBridge(
      () => bridged,
      (values) => posted.push(JSON.parse(values)),
    )
    bridge.subscribe({ id: "o", store: "operations" })
    bridge.subscribe({ id: "r", store: "running" })
    await settle()
    batch(() => {
      operations.set({ records: [op("a", "settled")], loaded: true, failed: false })
      running.set([])
    })
    await settle()
    expect(posted).toHaveLength(2)
    expect(posted[1]).toEqual({
      o: { records: [op("a", "settled")], loaded: true, failed: false },
      r: [],
    })
  })

  it("refuses a Store it does not list, and any Store with no account", () => {
    const { bridged } = session()
    const refused = { code: "invariant" }
    expect(() =>
      storeBridge(
        () => bridged,
        () => {},
      ).subscribe({ id: "x", store: "auth" }),
    ).toThrow(expect.objectContaining(refused))
    expect(() =>
      storeBridge(
        () => undefined,
        () => {},
      ).subscribe({ id: "r", store: "running" }),
    ).toThrow(expect.objectContaining(refused))
  })

  it("finds an action by name, and nothing for a name the Session does not list", async () => {
    const { bridged } = session()
    const bridge = storeBridge(
      () => bridged,
      () => {},
    )
    await expect(bridge.action("sendToContact")?.({} as never)).resolves.toEqual({ txHash: "0x1" })
    expect(bridge.action("toString")).toBeUndefined()
  })
})
