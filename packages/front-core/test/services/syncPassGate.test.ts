import { describe, expect, it, vi } from "vitest"
import { SyncPassGate } from "../../src/core/services/syncPassGate"

const settle = () => new Promise<void>((r) => setTimeout(r, 0))

describe("SyncPassGate", () => {
  it("quiesce waits for the pass in flight and refuses new passes until resume", async () => {
    const gate = new SyncPassGate()
    let release!: (value: string) => void
    const pass = vi.fn(() => new Promise<string>((r) => (release = r)))
    const running = gate.run(pass)

    let quiesced = false
    const quiesce = gate.quiesce().then(() => (quiesced = true))
    await settle()
    expect(quiesced).toBe(false)
    expect(await gate.run(pass)).toBeNull()
    expect(pass).toHaveBeenCalledTimes(1)

    release("done")
    expect(await running).toBe("done")
    await quiesce
    expect(quiesced).toBe(true)

    gate.resume()
    expect(await gate.run(async () => 7)).toBe(7)
  })

  it("a rejected pass rejects its caller and still lets quiesce resolve", async () => {
    const gate = new SyncPassGate()
    let fail!: (err: Error) => void
    const running = gate.run(() => new Promise<never>((_, reject) => (fail = reject)))
    const quiesce = gate.quiesce()

    fail(new Error("rpc down"))
    await expect(running).rejects.toThrow("rpc down")
    await expect(quiesce).resolves.toBeUndefined()
  })

  it("quiesce with nothing in flight resolves at once", async () => {
    const gate = new SyncPassGate()
    await expect(gate.quiesce()).resolves.toBeUndefined()
    expect(await gate.run(async () => 1)).toBeNull()
  })
})
