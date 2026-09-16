import { describe, it, expect, vi } from "vitest"

import {
  importHistory,
  startArchivePublisher,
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

const log = { warn: () => undefined }

describe("importHistory", () => {
  it("syncs the sync group, imports the newest archive, then requests a live sync", async () => {
    const { port, calls } = fakePort()
    await importHistory(port, log)
    expect(calls).toEqual(["syncGroups", "process", "request"])
  })

  it("still sends the sync request when no archive is available", async () => {
    const { port, calls } = fakePort({
      processSyncArchive: async () => {
        throw new Error("no archive")
      },
    })
    await importHistory(port, log)
    expect(calls).toEqual(["syncGroups", "request"])
  })

  it("never throws", async () => {
    const boom = async () => {
      throw new Error("offline")
    }
    const { port } = fakePort({
      syncAllDeviceSyncGroups: boom,
      processSyncArchive: boom,
      sendSyncRequest: boom,
    })
    await expect(importHistory(port, log)).resolves.toBeUndefined()
  })
})

describe("startArchivePublisher", () => {
  it("pushes at start and on each interval until stopped", async () => {
    vi.useFakeTimers()
    try {
      const { port, calls } = fakePort()
      const stop = startArchivePublisher(port, log, 1_000)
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
    try {
      const warn = vi.fn()
      const { port } = fakePort({
        sendSyncArchive: async () => {
          throw new Error("server down")
        },
      })
      const stop = startArchivePublisher(port, { warn }, 1_000)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(warn).toHaveBeenCalledTimes(2)
      stop()
    } finally {
      vi.useRealTimers()
    }
  })
})
