import { describe, it, expect, vi } from "vitest"

import {
  importHistory,
  publishArchive,
  refreshHistory,
  type DeviceSyncPort,
} from "../../src/xmtp/deviceSync"

function fakePort(overrides: Partial<DeviceSyncPort> = {}) {
  const calls: string[] = []
  const port: DeviceSyncPort = {
    sendSyncRequest: async () => void calls.push("request"),
    sendSyncArchive: async () => void calls.push("archive"),
    processSyncArchive: async () => void calls.push("process"),
    syncAllDeviceSyncGroups: async () => void calls.push("syncGroups"),
    ...overrides,
  }
  return { port, calls }
}

describe("importHistory", () => {
  it("syncs the sync group, imports the newest archive, then requests a live sync", async () => {
    const { port, calls } = fakePort()
    await importHistory(port)
    expect(calls).toEqual(["syncGroups", "process", "request"])
  })

  it("still sends the sync request when no archive is available", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const none = new Error("no archive")
    const { port, calls } = fakePort({
      processSyncArchive: async () => {
        throw none
      },
    })
    await importHistory(port)
    expect(calls).toEqual(["syncGroups", "request"])
    expect(warn.mock.calls).toEqual([["[messaging.failed]", none]])
    warn.mockRestore()
  })

  it("never throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const boom = async () => {
      throw new Error("offline")
    }
    const { port } = fakePort({
      syncAllDeviceSyncGroups: boom,
      processSyncArchive: boom,
      sendSyncRequest: boom,
    })
    await expect(importHistory(port)).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })
})

describe("publishArchive", () => {
  it("pushes one archive, pinned with the time it was published", async () => {
    const pins: string[] = []
    const { port } = fakePort({ sendSyncArchive: async (pin) => void pins.push(pin) })
    await publishArchive(port, () => 1_700_000_000_000)
    expect(pins).toHaveLength(1)
    expect(pins[0]!.endsWith("1700000000000")).toBe(true)
  })

  it("logs a failing push under its code and never throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      const down = new Error("server down")
      const { port } = fakePort({
        sendSyncArchive: async () => {
          throw down
        },
      })
      await expect(publishArchive(port, () => 0)).resolves.toBeUndefined()
      expect(warn.mock.calls).toEqual([["[messaging.failed]", down]])
    } finally {
      warn.mockRestore()
    }
  })
})

describe("refreshHistory", () => {
  it("syncs the device sync groups once and imports no archive", async () => {
    const { port, calls } = fakePort()
    await refreshHistory(port)
    expect(calls).toEqual(["syncGroups"])
  })

  it("logs a failed sync and never throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      const transient = new Error("transient")
      const { port } = fakePort({
        syncAllDeviceSyncGroups: async () => {
          throw transient
        },
      })
      await expect(refreshHistory(port)).resolves.toBeUndefined()
      expect(warn.mock.calls).toEqual([["[messaging.failed]", transient]])
    } finally {
      warn.mockRestore()
    }
  })
})
