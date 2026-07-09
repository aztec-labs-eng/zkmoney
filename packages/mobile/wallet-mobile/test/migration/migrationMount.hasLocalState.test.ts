// makeHasLocalState — prefixed-first probe with a legacy fallback for the
// pre-prefix lineage generation, existence-checked so probing never creates
// DB files (a probe-created prefixed file would block adoption's retry).
import { beforeEach, describe, expect, it, vi } from "vitest"
import { GENERATIONS } from "@obsidion/core/constants"
import type { GenerationManifestEntry } from "@obsidion/core/types"

// Per-file fs/sqlite fakes: `files` maps existing db names → row count of the
// `data` table (undefined count = exists but no data table → execute throws).
// vi.hoisted: vi.mock factories are hoisted above top-level consts.
const { LIB_DIR, files, opened } = vi.hoisted(() => ({
  LIB_DIR: "/lib",
  files: new Map<string, number | undefined>(),
  opened: [] as string[],
}))

vi.mock("react-native-fs", () => ({
  default: {
    LibraryDirectoryPath: LIB_DIR,
    exists: vi.fn(async (path: string) => files.has(path.replace(`${LIB_DIR}/`, ""))),
  },
}))

vi.mock("@op-engineering/op-sqlite", () => ({
  open: vi.fn(({ name }: { name: string }) => {
    opened.push(name)
    return {
      execute: async () => {
        const n = files.get(name)
        if (n === undefined) throw new Error("no such table: data")
        return { rows: [{ n }] }
      },
      close: () => {},
    }
  }),
}))

import { makeHasLocalState } from "../../src/migration/hasLocalState"

// The pre-prefix lineage is GENERATIONS' first entry (the frozen v4 one).
const lineage = GENERATIONS[0] as GenerationManifestEntry
const nonLineageFrozen: GenerationManifestEntry = { version: 999, status: "frozen" }
const NET = "sandbox"
const prefixedName = `v${lineage.version}_${NET}_pxe_data`
const legacyName = `${NET}_pxe_data`

beforeEach(() => {
  files.clear()
  opened.length = 0
})

describe("makeHasLocalState", () => {
  const hasLocalState = makeHasLocalState(NET)

  it("prefixed store has rows → true, legacy fallback not consulted", async () => {
    files.set(prefixedName, 3)
    files.set(legacyName, 5)
    await expect(hasLocalState(lineage)).resolves.toBe(true)
    expect(opened).toEqual([prefixedName])
  })

  it("prefixed missing, legacy has rows → true (fallback hit)", async () => {
    files.set(legacyName, 2)
    await expect(hasLocalState(lineage)).resolves.toBe(true)
    expect(opened).toEqual([legacyName])
  })

  it("both missing → false, and probing creates no files", async () => {
    await expect(hasLocalState(lineage)).resolves.toBe(false)
    // existence-checked before open: nothing was opened, nothing created
    expect(opened).toEqual([])
    expect(files.size).toBe(0)
  })

  it("prefixed empty, legacy empty → false", async () => {
    files.set(prefixedName, 0)
    files.set(legacyName, 0)
    await expect(hasLocalState(lineage)).resolves.toBe(false)
  })

  it("store without a data table → false for that name, falls through", async () => {
    files.set(prefixedName, undefined) // exists, execute throws
    files.set(legacyName, 1)
    await expect(hasLocalState(lineage)).resolves.toBe(true)
  })

  it("both throwing → false, never rejects", async () => {
    files.set(prefixedName, undefined)
    files.set(legacyName, undefined)
    await expect(hasLocalState(lineage)).resolves.toBe(false)
  })

  it("non-lineage frozen generation → no legacy fallback attempted", async () => {
    files.set(legacyName, 7)
    await expect(hasLocalState(nonLineageFrozen)).resolves.toBe(false)
    expect(opened).toEqual([])
  })
})
