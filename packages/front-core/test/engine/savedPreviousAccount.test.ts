import { describe, expect, it, vi } from "vitest"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { createSavedPreviousAccount } from "../../src/engine/savedPreviousAccount"

const PREVIOUS = `0x${"0d".repeat(32)}`

/** The address a session opened on `backend` reads once its load lands. */
async function reopened(backend: ReturnType<typeof memoryBackend>) {
  const { address } = createSavedPreviousAccount(openDatabase(backend))
  const off = address.subscribe(() => {})
  await vi.waitFor(() => expect(address.get()).not.toBeUndefined())
  off()
  return address.get()
}

describe("createSavedPreviousAccount", () => {
  it("keeps the found address for the next session, and forgets it when told", async () => {
    const backend = memoryBackend()
    const saved = createSavedPreviousAccount(openDatabase(backend))
    const off = saved.address.subscribe(() => {})
    await saved.save(PREVIOUS)
    expect(await reopened(backend)).toBe(PREVIOUS)
    await vi.waitFor(() => expect(saved.address.get()).toBe(PREVIOUS))

    await saved.save(undefined)
    await vi.waitFor(() => expect(saved.address.get()).toBeUndefined())
    off()
  })
})
