import { beforeEach, describe, expect, it, vi } from "vitest"

// In-memory fake of the SQLite file surface RNFS sees.
const files = new Set<string>()
vi.mock("react-native-fs", () => ({
  default: {
    LibraryDirectoryPath: "/lib",
    exists: vi.fn(async (p: string) => files.has(p)),
    moveFile: vi.fn(async (from: string, to: string) => {
      if (!files.has(from)) throw new Error(`ENOENT ${from}`)
      files.delete(from)
      files.add(to)
    }),
  },
}))

import { adoptLegacyPxeStore } from "../src/utils/adoptLegacyPxeStore"

beforeEach(() => files.clear())

describe("adoptLegacyPxeStore", () => {
  it("renames the legacy unprefixed store (base + wal + shm) to the generation prefix", async () => {
    files.add("/lib/testnet_pxe_data")
    files.add("/lib/testnet_pxe_data-wal")
    files.add("/lib/testnet_pxe_data-shm")

    await adoptLegacyPxeStore("testnet", "v5_testnet")

    expect(files.has("/lib/v5_testnet_pxe_data")).toBe(true)
    expect(files.has("/lib/v5_testnet_pxe_data-wal")).toBe(true)
    expect(files.has("/lib/v5_testnet_pxe_data-shm")).toBe(true)
    expect(files.has("/lib/testnet_pxe_data")).toBe(false)
  })

  it("no-ops on fresh installs (no legacy store)", async () => {
    await adoptLegacyPxeStore("testnet", "v5_testnet")
    expect(files.size).toBe(0)
  })

  it("no-ops when the prefixed store already exists — never clobbers an adopted store", async () => {
    files.add("/lib/v5_testnet_pxe_data")
    files.add("/lib/testnet_pxe_data") // stale leftover must be left alone

    await adoptLegacyPxeStore("testnet", "v5_testnet")

    expect(files.has("/lib/v5_testnet_pxe_data")).toBe(true)
    expect(files.has("/lib/testnet_pxe_data")).toBe(true)
  })

  it("handles a store without wal/shm sidecars", async () => {
    files.add("/lib/sandbox_pxe_data")
    await adoptLegacyPxeStore("sandbox", "v5_sandbox")
    expect(files.has("/lib/v5_sandbox_pxe_data")).toBe(true)
    expect(files.has("/lib/sandbox_pxe_data")).toBe(false)
  })

  // Sidecars move before the main file (the done-check), so a crash mid-adoption leaves the
  // main file at the legacy name and the next boot finishes the job.
  it("resumes a crashed adoption (sidecar moved, main file still legacy)", async () => {
    files.add("/lib/testnet_pxe_data")
    files.add("/lib/testnet_pxe_data-shm")
    files.add("/lib/v5_testnet_pxe_data-wal") // moved by the crashed attempt

    await adoptLegacyPxeStore("testnet", "v5_testnet")

    expect(files.has("/lib/v5_testnet_pxe_data")).toBe(true)
    expect(files.has("/lib/v5_testnet_pxe_data-wal")).toBe(true)
    expect(files.has("/lib/v5_testnet_pxe_data-shm")).toBe(true)
    expect(files.has("/lib/testnet_pxe_data")).toBe(false)
    expect(files.has("/lib/testnet_pxe_data-shm")).toBe(false)
  })

  it("fails open: an RNFS error does not throw out of boot", async () => {
    const rnfs = (await import("react-native-fs")).default
    files.add("/lib/testnet_pxe_data")
    vi.mocked(rnfs.moveFile).mockRejectedValueOnce(new Error("disk full"))
    await expect(adoptLegacyPxeStore("testnet", "v5_testnet")).resolves.toBeUndefined()
  })
})
