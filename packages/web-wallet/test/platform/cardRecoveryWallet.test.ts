import { expect, it, vi } from "vitest"
import type { CardFinalizedControlInput } from "@obsidion/sdk/card"
import { readCardRecoveryControl } from "../../src/platform/cardRecoveryWallet"

const input = {} as CardFinalizedControlInput
function context() {
  const store = { close: vi.fn(async () => {}) }
  const reader = { read: vi.fn(async () => null), close: vi.fn(async () => {}) }
  const io = {
    createStore: vi.fn(async () => store),
    openReader: vi.fn(async () => reader),
  }
  return {
    store,
    reader,
    io: io as unknown as NonNullable<Parameters<typeof readCardRecoveryControl>[2]>,
    raw: io,
  }
}
it("opens recovery only when called and closes its owned reader after completion or read failure", async () => {
  const f = context()
  expect(f.raw.createStore).not.toHaveBeenCalled()
  await readCardRecoveryControl(input, undefined, f.io)
  expect(f.reader.close).toHaveBeenCalledOnce()
  expect(f.store.close).not.toHaveBeenCalled()
  const failure = new Error("sync unavailable")
  f.reader.read.mockRejectedValueOnce(failure)
  await expect(readCardRecoveryControl(input, undefined, f.io)).rejects.toBe(failure)
  expect(f.reader.close).toHaveBeenCalledTimes(2)
})
it("closes the separate store after construction failure without touching an active wallet", async () => {
  const f = context()
  const failure = new Error("open unavailable")
  f.raw.openReader.mockRejectedValueOnce(failure)
  await expect(readCardRecoveryControl(input, undefined, f.io)).rejects.toBe(failure)
  expect(f.store.close).toHaveBeenCalledOnce()
  expect(f.reader.close).not.toHaveBeenCalled()
})
it("does not open on prior cancellation and closes after cancellation during a non-abortable open", async () => {
  const f = context()
  await expect(readCardRecoveryControl(input, AbortSignal.abort(), f.io)).rejects.toMatchObject({
    name: "AbortError",
  })
  expect(f.raw.createStore).not.toHaveBeenCalled()
  const controller = new AbortController()
  f.raw.openReader.mockImplementationOnce(async () => {
    controller.abort()
    return f.reader
  })
  await expect(readCardRecoveryControl(input, controller.signal, f.io)).rejects.toMatchObject({
    name: "AbortError",
  })
  expect(f.reader.close).toHaveBeenCalledOnce()
  expect(f.reader.read).not.toHaveBeenCalled()
})
it("closes after cancellation during a non-abortable read", async () => {
  const f = context()
  const controller = new AbortController()
  f.reader.read.mockImplementationOnce(async () => {
    controller.abort()
    return null
  })
  await expect(readCardRecoveryControl(input, controller.signal, f.io)).rejects.toMatchObject({
    name: "AbortError",
  })
  expect(f.reader.close).toHaveBeenCalledOnce()
  expect(f.store.close).not.toHaveBeenCalled()
})
