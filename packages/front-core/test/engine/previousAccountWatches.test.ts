// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  WalletError,
  createPreviousAccountWatches,
  loadRecords,
  memoryBackend,
  openDatabase,
  type PreviousAccountMove,
  type PreviousAccountWatch,
  type PreviousAccountWatches,
} from "../../src/index.js"

const NS = "obsidion.acct."
const LEGACY = `${NS}obsidion_previous_account_watch`
const ADDRESS = `0x${"aB".repeat(32)}`
const KEY = ADDRESS.toLowerCase()
const RECORD = `${NS}acct/previousAccountWatches/${KEY}`
const MOVE: PreviousAccountMove = {
  source: ADDRESS,
  destination: `0x${"22".repeat(32)}`,
  txHash: `0x${"33".repeat(32)}`,
  expiresAtMs: 5_000,
  amount: "700",
}
const watch = (over: Partial<PreviousAccountWatch> = {}): PreviousAccountWatch => ({
  address: ADDRESS,
  watchUntilMs: 1_000,
  ...over,
})

/** The account's watches over `entries`: a reopen over the same entries is a reload. */
function watchesOver(entries = new Map<string, string>()) {
  const backend = memoryBackend(entries)
  return {
    entries,
    backend,
    store: createPreviousAccountWatches({ db: openDatabase(backend).scoped(NS) }),
  }
}

/** Values that fail the watch check, one per field the check reads. */
const DAMAGED: unknown[] = [
  null,
  { address: 5, watchUntilMs: 1 },
  { ...watch(), watchUntilMs: "1000" },
  { ...watch(), closed: false },
  { ...watch(), closedAtMs: "soon" },
  { ...watch(), lastCheckAtMs: "soon" },
  { ...watch(), move: { ...MOVE, txHash: "0x33" } },
  { ...watch(), move: { ...MOVE, amount: "7.5" } },
  { ...watch(), move: { ...MOVE, expiresAtMs: undefined } },
  { ...watch(), move: { ...MOVE, destination: undefined } },
]

/** Every read and write of a store that failed closed rejects; its view is failed, never empty. */
async function expectClosed(store: PreviousAccountWatches) {
  await expect(loadRecords(store.view)).rejects.toBeInstanceOf(WalletError)
  expect(store.view.get().failed).toBe(true)
  await expect(store.get(ADDRESS)).rejects.toBeDefined()
  await expect(store.update(ADDRESS, () => watch())).rejects.toBeDefined()
}

describe("createPreviousAccountWatches", () => {
  it("writes a watch and reads it back by its address in any case", async () => {
    const { store } = watchesOver()
    expect(await store.get(ADDRESS)).toBeNull()
    expect(await store.update(KEY, () => watch())).toEqual(watch())
    expect(await store.get(ADDRESS.toUpperCase().replace("0X", "0x"))).toEqual(watch())
  })

  it("reads every field back after a reload", async () => {
    const { entries, store } = watchesOver()
    const full = watch({ closed: true, closedAtMs: 800, lastCheckAtMs: 900, move: MOVE })
    await store.update(ADDRESS, () => full)
    expect(await watchesOver(entries).store.get(ADDRESS)).toEqual(full)
  })

  it("writes and clears the chunk in flight over what it holds", async () => {
    const { store } = watchesOver()
    await store.update(ADDRESS, () => watch())
    await store.update(ADDRESS, (current) => current && { ...current, move: MOVE })
    expect((await store.get(ADDRESS))?.move).toEqual(MOVE)
    await store.update(ADDRESS, (current) => {
      if (!current) return null
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the field dropped
      const { move: _, ...rest } = current
      return rest
    })
    expect(await store.get(ADDRESS)).toEqual(watch())
  })

  it("leaves the record when the change returns null", async () => {
    const { store } = watchesOver()
    await store.update(ADDRESS, () => watch())
    expect(await store.update(ADDRESS, () => null)).toEqual(watch())
    expect(await store.update(`0x${"99".repeat(32)}`, () => null)).toBeNull()
  })

  it("lands two updates made at once", async () => {
    const { store } = watchesOver()
    await store.update(ADDRESS, () => watch())
    await Promise.all([
      store.update(ADDRESS, (current) => current && { ...current, move: MOVE }),
      store.update(ADDRESS, (current) => current && { ...current, watchUntilMs: 2_000 }),
    ])
    expect(await store.get(ADDRESS)).toEqual(watch({ move: MOVE, watchUntilMs: 2_000 }))
  })

  it("refuses to save a watch the next load could not read", async () => {
    const { entries, store } = watchesOver()
    await store.update(ADDRESS, () => watch())
    const bad = watch({ watchUntilMs: 2n } as unknown as Partial<PreviousAccountWatch>)
    await expect(store.update(ADDRESS, () => bad)).rejects.toBeInstanceOf(WalletError)
    expect(await watchesOver(entries).store.get(ADDRESS)).toEqual(watch())
  })

  it("rejects a write the database refuses, and keeps nothing of it", async () => {
    const { backend, store } = watchesOver()
    await store.update(ADDRESS, () => watch())
    backend.failing.commits = true
    await expect(
      store.update(ADDRESS, (current) => current && { ...current, move: MOVE }),
    ).rejects.toBeInstanceOf(WalletError)
    backend.failing.commits = false
    expect(await store.get(ADDRESS)).toEqual(watch())
  })

  it("fails closed over a saved watch that does not read, never as nothing to watch", async () => {
    for (const value of DAMAGED) {
      const { entries, store } = watchesOver()
      await store.update(ADDRESS, () => watch({ move: MOVE }))
      entries.set(RECORD, JSON.stringify(value))
      await expectClosed(watchesOver(entries).store)
      expect(entries.get(RECORD)).toBe(JSON.stringify(value))
    }
  })
})

describe("the previous-account watch storage migration", () => {
  it("carries nothing without a blob", async () => {
    const { entries, store } = watchesOver()
    expect(await loadRecords(store.view)).toEqual([])
    expect(entries.has(RECORD)).toBe(false)
  })

  it("carries every watch with its chunk in flight, and keeps the blob", async () => {
    const full = watch({ closed: true, closedAtMs: 800, lastCheckAtMs: 900, move: MOVE })
    const text = JSON.stringify({ [KEY]: full })
    const { entries, store } = watchesOver(new Map([[LEGACY, text]]))
    expect(await loadRecords(store.view)).toEqual([full])
    expect(await store.get(ADDRESS)).toEqual(full)
    expect(entries.get(LEGACY)).toBe(text)
  })

  it.each([
    ["does not parse", '{"0x11": {"address": "0x'],
    ["is empty", ""],
    ["is a list", "[]"],
  ])("fails the open, writing nothing and keeping the bytes, when the blob %s", async (_, text) => {
    const { entries, store } = watchesOver(new Map([[LEGACY, text]]))
    await expect(store.ready).rejects.toBeDefined()
    await expectClosed(store)
    expect([...entries]).toEqual([[LEGACY, text]])
  })

  it("fails the open, writing nothing, over one watch that does not read", async () => {
    const other = `0x${"cd".repeat(32)}`
    for (const value of [...DAMAGED, watch({ address: other })]) {
      const text = JSON.stringify({ [other]: watch({ address: other }), [KEY]: value })
      const { entries, store } = watchesOver(new Map([[LEGACY, text]]))
      await expect(store.ready).rejects.toBeDefined()
      await expectClosed(store)
      expect([...entries]).toEqual([[LEGACY, text]])
    }
  })
})
