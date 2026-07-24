// makeHasLocalState — prefixed-first probe with a legacy fallback for the
// pre-prefix lineage generation. File-presence only (no sqlite open): op-sqlite
// allows one connection per DB and the exit runtime holds that handle.
import { beforeEach, describe, expect, it, vi } from "vitest"
import { GENERATIONS } from "@obsidion/core/constants"
import type { GenerationManifestEntry } from "@obsidion/core/types"

const { LIB_DIR, files, isMigrationCompletedMock, hasRestoreMarkerMock } = vi.hoisted(() => ({
  LIB_DIR: "/lib",
  files: new Set<string>(),
  isMigrationCompletedMock: vi.fn(async () => false),
  hasRestoreMarkerMock: vi.fn(async () => false),
}))

vi.mock("react-native-fs", () => ({
  default: {
    LibraryDirectoryPath: LIB_DIR,
    exists: vi.fn(async (path: string) => files.has(path.replace(`${LIB_DIR}/`, ""))),
  },
}))

vi.mock("../../src/migration/migrationCompleted", () => ({
  isMigrationCompleted: isMigrationCompletedMock,
}))
vi.mock("../../src/migration/restoreMarker", () => ({
  hasRestoreMarkerForVersion: hasRestoreMarkerMock,
}))

import { makeHasLocalState } from "../../src/migration/hasLocalState"

// The pre-prefix lineage is GENERATIONS' first entry (the frozen v4 one).
const lineage = GENERATIONS[0] as GenerationManifestEntry
const nonLineageFrozen: GenerationManifestEntry = { version: 999, status: "frozen" }
const NET = "sandbox"
const ACCT = "0xacct"
const prefixedName = `v${lineage.version}_${NET}_pxe_data`
const legacyName = `${NET}_pxe_data`

beforeEach(() => {
  files.clear()
  hasRestoreMarkerMock.mockResolvedValue(false)
  isMigrationCompletedMock.mockResolvedValue(false)
})

describe("makeHasLocalState", () => {
  const hasLocalState = makeHasLocalState(NET, ACCT)

  it("prefixed store exists → true, legacy fallback not required", async () => {
    files.add(prefixedName)
    files.add(legacyName)
    await expect(hasLocalState(lineage)).resolves.toBe(true)
  })

  it("prefixed missing, legacy exists → true (fallback hit)", async () => {
    files.add(legacyName)
    await expect(hasLocalState(lineage)).resolves.toBe(true)
  })

  it("both missing → false", async () => {
    await expect(hasLocalState(lineage)).resolves.toBe(false)
  })

  it("non-lineage frozen generation → no legacy fallback attempted", async () => {
    files.add(legacyName)
    await expect(hasLocalState(nonLineageFrozen)).resolves.toBe(false)
  })

  it("no account (cold-boot window) → false even when a store file exists", async () => {
    files.add(prefixedName)
    await expect(makeHasLocalState(NET)(lineage)).resolves.toBe(false)
  })

  it("restore marker present → true even without a store file", async () => {
    hasRestoreMarkerMock.mockResolvedValue(true)
    await expect(hasLocalState(lineage)).resolves.toBe(true)
  })

  it("already migrated → false even when a store file exists", async () => {
    files.add(prefixedName)
    isMigrationCompletedMock.mockResolvedValue(true)
    await expect(hasLocalState(lineage)).resolves.toBe(false)
  })
})

describe("makeHasLocalState — on-chain record fallback", () => {
  const onChain = vi.fn<(g: GenerationManifestEntry) => Promise<boolean | null>>()
  const hasLocalState = makeHasLocalState(NET, ACCT, onChain)

  beforeEach(() => {
    onChain.mockReset()
    onChain.mockResolvedValue(null)
  })

  it("no local signal + record on frozen rollup → true", async () => {
    onChain.mockResolvedValue(true)
    await expect(hasLocalState(lineage)).resolves.toBe(true)
    expect(onChain).toHaveBeenCalledWith(lineage)
  })

  it("record on canonical (false) → local verdict (false)", async () => {
    onChain.mockResolvedValue(false)
    await expect(hasLocalState(lineage)).resolves.toBe(false)
  })

  it("unknown (null) → local verdict (false)", async () => {
    await expect(hasLocalState(lineage)).resolves.toBe(false)
  })

  it("on-chain read throws → local verdict (false), never propagates", async () => {
    onChain.mockRejectedValue(new Error("RPC down"))
    await expect(hasLocalState(lineage)).resolves.toBe(false)
  })

  it("completed migration short-circuits BEFORE the on-chain fallback", async () => {
    isMigrationCompletedMock.mockResolvedValue(true)
    onChain.mockResolvedValue(true)
    await expect(hasLocalState(lineage)).resolves.toBe(false)
    expect(onChain).not.toHaveBeenCalled()
  })

  it("local signal (marker) wins without consulting the chain", async () => {
    hasRestoreMarkerMock.mockResolvedValue(true)
    await expect(hasLocalState(lineage)).resolves.toBe(true)
    expect(onChain).not.toHaveBeenCalled()
  })

  it("store file wins without consulting the chain", async () => {
    files.add(prefixedName)
    await expect(hasLocalState(lineage)).resolves.toBe(true)
    expect(onChain).not.toHaveBeenCalled()
  })

  it("cold-boot window (no account) → false, chain not consulted", async () => {
    onChain.mockResolvedValue(true)
    await expect(makeHasLocalState(NET, undefined, onChain)(lineage)).resolves.toBe(false)
    expect(onChain).not.toHaveBeenCalled()
  })
})
