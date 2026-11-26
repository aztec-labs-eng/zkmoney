import { memoryStore, type OperationRecord, type RecordSet } from "@obsidion/front-core/headless"
import { afterEach, describe, expect, it, vi } from "vitest"
import { bridgedSession, FEE_READ_MS, type BridgedDeps } from "../src/app/bridged"
import { feeCap } from "./support/feeCap"

const record = (over: Partial<OperationRecord>) =>
  ({ operationId: "a", flow: "send", state: "sent", startedAt: 1, ...over } as OperationRecord)

const sessionOf = (records: OperationRecord[] = []) => {
  const view = memoryStore<RecordSet<OperationRecord>>({ records, loaded: true, failed: false })
  return { operations: { view: view.readonly } } as never
}

const bridgedWith = (over: Partial<BridgedDeps> = {}, records?: OperationRecord[]) =>
  bridgedSession(sessionOf(records), {
    prepare: async () => {},
    feesTooHigh: feeCap(false),
    tag: "ada",
    networkId: "1",
    ...over,
  })

it("bridges the Session's user Operations without their flows' payloads", () => {
  const { stores } = bridgedWith({}, [
    record({ txHash: "0x1", summary: "$1 to @ana", payload: { secret: 1 } } as never),
    record({ operationId: "b", flow: "refuel", background: true }),
  ])
  expect(stores.operations.get()).toEqual({
    records: [{ operationId: "a", flow: "send", state: "sent", startedAt: 1, txHash: "0x1" }],
    loaded: true,
    failed: false,
  })
})

afterEach(() => vi.useRealTimers())

describe("a payment while network fees are high", () => {
  it("refuses it before its TEE signer and passkey while fees are above the ClaimFPC's cap", async () => {
    const prepare = vi.fn(() => Promise.resolve())
    const made = bridgedWith({ feesTooHigh: feeCap(true), prepare })
    await expect(made.prepare()).rejects.toMatchObject({ code: "sponsorship.feesTooHigh" })
    expect(prepare).not.toHaveBeenCalled()
  })

  it("reads the fees again rather than trusting the last minute's read", async () => {
    const fees = feeCap(false, true)
    expect(await fees.read()).toBe(false)
    await expect(bridgedWith({ feesTooHigh: fees }).prepare()).rejects.toMatchObject({
      code: "sponsorship.feesTooHigh",
    })
  })

  it.each([
    { fees: "are below the cap", read: false },
    { fees: "fail to read", read: new Error("node unreachable") },
  ])("readies the payment when fees $fees", async ({ read }) => {
    const prepare = vi.fn(() => Promise.resolve("signer"))
    await expect(bridgedWith({ feesTooHigh: feeCap(read), prepare }).prepare()).resolves.toBe(
      "signer",
    )
    expect(prepare).toHaveBeenCalledOnce()
  })

  it("leaves a payment to the node when the fee read does not answer", async () => {
    vi.useFakeTimers()
    const made = bridgedWith({
      feesTooHigh: feeCap("unanswered"),
      prepare: () => Promise.resolve("signer"),
    })
    const readied = expect(made.prepare()).resolves.toBe("signer")
    await vi.advanceTimersByTimeAsync(FEE_READ_MS)
    await readied
  })
})
