import { describe, it, expect, vi } from "vitest"

import {
  importHistory,
  startArchivePublisher,
  startHistoryImporter,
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

describe("startArchivePublisher", () => {
  it("pushes at start and on each interval until stopped", async () => {
    vi.useFakeTimers()
    try {
      const { port, calls } = fakePort()
      const stop = startArchivePublisher(port, 1_000)
      await vi.advanceTimersByTimeAsync(0)
      expect(calls).toEqual(["archive"])
      await vi.advanceTimersByTimeAsync(2_000)
      expect(calls).toEqual(["archive", "archive", "archive"])
      stop()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(calls).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it("survives a failing push", async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      const down = new Error("server down")
      const { port } = fakePort({
        sendSyncArchive: async () => {
          throw down
        },
      })
      const stop = startArchivePublisher(port, 1_000)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(warn.mock.calls).toEqual([
        ["[messaging.failed]", down],
        ["[messaging.failed]", down],
      ])
      stop()
    } finally {
      warn.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe("startHistoryImporter", () => {
  it("syncs the device sync groups every interval, past a failed sync", async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      const transient = new Error("transient")
      let attempt = 0
      const { port, calls } = fakePort({
        syncAllDeviceSyncGroups: async () => {
          attempt += 1
          calls.push("syncGroups")
          if (attempt === 1) throw transient
        },
      })
      const stop = startHistoryImporter(port, 1_000)
      await vi.advanceTimersByTimeAsync(5_500)
      expect(calls.filter((call) => call === "syncGroups")).toHaveLength(6)
      expect(warn.mock.calls).toEqual([["[messaging.failed]", transient]])
      expect(calls).not.toContain("process")
      stop()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(calls.filter((call) => call === "syncGroups")).toHaveLength(6)
    } finally {
      warn.mockRestore()
      vi.useRealTimers()
    }
  })
})
