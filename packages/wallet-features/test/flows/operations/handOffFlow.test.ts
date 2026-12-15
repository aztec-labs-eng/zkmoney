/** The hand-off: when a flow's working beat leaves, over a real Operations Store and the page's prover. */
import { describe, expect, it } from "vitest"
import {
  createOperations,
  createProver,
  memoryBackend,
  openDatabase,
} from "@obsidion/front-core/headless"
import {
  openHandOffFlow,
  type HandOffBeat,
  type HandOffUntil,
} from "../../../src/flows/operations/handOffFlow"

const NOW = 1_800_000_000_000
const hash = `0x${"ab".repeat(32)}`

/** A started hand-off over a session's operations and the page's prover and clock. */
async function world(until: HandOffUntil, running?: string, { started = true } = {}) {
  let now = NOW
  const operations = createOperations({ db: openDatabase(memoryBackend()), now: () => now })
  await operations.ready
  const prover = createProver({ now: () => now })
  const begin = (operationId: string, parent?: string) =>
    operations.begin({ operationId, flow: "send", summary: "$25 to @alice", parent })
  if (running) await begin(running)
  let leaves = 0
  const beats: HandOffBeat[] = []
  const session = { operations, page: { now: () => now, prover } }
  const flow = openHandOffFlow(() => ({
    session,
    until,
    onLeave: () => leaves++,
    onBeat: (beat) => beats.push(beat),
  }))
  const shown = new AbortController()
  if (started) flow.start(shown.signal)
  const record = (operationId: string) =>
    operations.view.get().records.find((r) => r.operationId === operationId)
  return {
    flow,
    shown,
    operations,
    signing: prover.signing,
    begin,
    record,
    beats,
    leaves: () => leaves,
    pass: (ms: number) => void (now += ms),
  }
}

describe("the hand-off", () => {
  it("leaves once the passkey prompt ends, and stays through a failed one", async () => {
    const w = await world("handoff", "op-1")
    w.signing.start()
    expect(w.flow.state.get().beat).toBe("signing")
    w.signing.end(true)
    expect(w.leaves()).toBe(0)
    w.signing.start()
    w.signing.end()
    expect(w.leaves()).toBe(1)
    expect(w.beats).toEqual(["signing"])
  })

  it("opens on the signing beat when a passkey prompt is already up", async () => {
    const w = await world("handoff", "op-1", { started: false })
    w.signing.start()
    w.flow.start(w.shown.signal)
    expect(w.flow.state.get().beat).toBe("signing")
    w.signing.end()
    expect(w.leaves()).toBe(1)
  })

  it("leaves at proving start when the flow has no ceremony, and marks the operation handed off", async () => {
    const w = await world("handoff", "op-1")
    w.pass(5_000)
    await w.operations.apply("op-1", { type: "proving", at: NOW })
    expect(w.leaves()).toBe(1)
    await expect.poll(() => w.record("op-1")?.handedOffAt).toBe(NOW + 5_000)
  })

  it("holds through the proof until the operation is sent, under `sent`", async () => {
    const w = await world("sent", "op-1")
    w.signing.start()
    w.signing.end()
    expect(w.flow.state.get().beat).toBe("proving")
    await w.operations.apply("op-1", { type: "proving", at: NOW })
    expect(w.leaves()).toBe(0)
    await w.operations.apply("op-1", { type: "sent", txHash: hash })
    expect(w.leaves()).toBe(1)
    expect(w.beats).toEqual(["signing", "proving"])
  })

  it("holds under `prepared` until the sent operation leaves the page", async () => {
    const w = await world("prepared", "op-1")
    w.signing.start()
    w.signing.end()
    await w.operations.apply("op-1", { type: "proving", at: NOW })
    await w.operations.apply("op-1", { type: "sent", txHash: hash })
    expect(w.leaves()).toBe(0)
    w.operations.release("op-1")
    expect(w.leaves()).toBe(1)
  })

  it("follows the operation running at the start, or the first to start after", async () => {
    const w = await world("handoff")
    await w.begin("op-1")
    await w.begin("op-2")
    await w.operations.apply("op-2", { type: "proving", at: NOW })
    expect(w.leaves()).toBe(0)
    expect(w.flow.state.get().root).toBe("op-1")
    await w.operations.apply("op-1", { type: "proving", at: NOW })
    expect(w.leaves()).toBe(1)
  })

  it("stays on its own failed operation when another starts after", async () => {
    const w = await world("handoff", "op-1")
    await w.operations.apply("op-1", { type: "failed", at: NOW })
    await w.begin("op-2")
    await w.operations.apply("op-2", { type: "proving", at: NOW })
    expect(w.leaves()).toBe(0)
    expect(w.flow.state.get().root).toBe("op-1")
  })

  it("marks the running operation handed off when it leaves before its screen starts it", async () => {
    const w = await world("prepared", "op-1", { started: false })
    w.flow.leave()
    expect(w.leaves()).toBe(1)
    await expect.poll(() => w.record("op-1")?.handedOffAt).toBe(NOW)
  })

  it("leaves once, whichever way it is asked to", async () => {
    const w = await world("prepared", "op-1")
    w.flow.leave()
    w.flow.leave()
    w.operations.release("op-1")
    expect(w.leaves()).toBe(1)
  })

  it("stops following once its screen goes", async () => {
    const w = await world("handoff", "op-1")
    w.shown.abort()
    w.signing.start()
    await w.operations.apply("op-1", { type: "proving", at: NOW })
    expect(w.leaves()).toBe(0)
    expect(w.flow.state.get().beat).toBe("preparing")
  })
})
