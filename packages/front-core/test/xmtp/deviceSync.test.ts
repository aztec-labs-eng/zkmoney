import { describe, it, expect, vi } from "vitest"

import {
  ARCHIVE_LIST_FAILURE_LIMIT,
  importHistory,
  startArchivePublisher,
  startHistoryImporter,
  type DeviceSyncPort,
  type HistorySyncPort,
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
    expect(await importHistory(port, log)).toEqual({ imported: true })
    expect(calls).toEqual(["syncGroups", "process", "request"])
  })

  it("still sends the sync request when no archive is available", async () => {
    const { port, calls } = fakePort({
      processSyncArchive: async () => {
        throw new Error("no archive")
      },
    })
    expect(await importHistory(port, log)).toEqual({ imported: false })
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
    await expect(importHistory(port, log)).resolves.toEqual({ imported: false })
  })
})

describe("startHistoryImporter without an archive listing", () => {
  it("polls the pin-less import until it first succeeds, replays once, then stops", async () => {
    vi.useFakeTimers()
    try {
      let replies = 0
      const { port, calls } = fakePort({
        processSyncArchive: async () => {
          calls.push("process")
          if (replies++ < 2) throw new Error("no payload")
        },
      })
      const onImported = vi.fn()
      const stop = startHistoryImporter(port, log, onImported, 1_000)
      await vi.advanceTimersByTimeAsync(0)
      expect(onImported).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(2_000)
      expect(onImported).toHaveBeenCalledTimes(1)
      expect(calls.filter((c) => c === "process")).toHaveLength(3)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(calls.filter((c) => c === "process")).toHaveLength(3)
      stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it("imports by pin when the port can list archives", async () => {
    vi.useFakeTimers()
    try {
      const pins = ["wallet:other:2", "wallet:other:1"]
      const processed: (string | undefined)[] = []
      const { port } = fakePort({
        processSyncArchive: async (pin?: string) => void processed.push(pin),
      })
      const listing = { ...port, installationId: "me", listSyncArchivePins: async () => pins }
      const onImported = vi.fn()
      const stop = startHistoryImporter(listing, log, onImported, 1_000)
      await vi.advanceTimersByTimeAsync(0)
      // Newest only on the first pass; the older one is treated as already handled.
      expect(processed).toEqual(["wallet:other:2"])
      expect(onImported).toHaveBeenCalledTimes(1)
      pins.unshift("wallet:other:3")
      await vi.advanceTimersByTimeAsync(1_000)
      expect(processed).toEqual(["wallet:other:2", "wallet:other:3"])
      stop()
    } finally {
      vi.useRealTimers()
    }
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

describe("startHistoryImporter", () => {
  function failingListPort(listSyncArchivePins: () => Promise<string[]>) {
    const calls: string[] = []
    const port: HistorySyncPort = {
      installationId: "self",
      sendSyncRequest: async () => void calls.push("request"),
      sendSyncArchive: async () => void calls.push("archive"),
      processSyncArchive: async () => void calls.push("process"),
      syncAllDeviceSyncGroups: async () => void calls.push("syncGroups"),
      listSyncArchivePins: async () => {
        calls.push("list")
        return listSyncArchivePins()
      },
    }
    return { port, calls }
  }

  it("stops listing archives once the SDK keeps rejecting, and keeps syncing", async () => {
    vi.useFakeTimers()
    try {
      const warn = vi.fn()
      const { port, calls } = failingListPort(async () => {
        throw new Error("1789704007741000000 can't be represented as a JavaScript number")
      })
      const stop = startHistoryImporter(port, { warn }, () => undefined, 1_000)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(calls.filter((call) => call === "list")).toHaveLength(ARCHIVE_LIST_FAILURE_LIMIT)
      expect(warn).toHaveBeenCalledTimes(ARCHIVE_LIST_FAILURE_LIMIT)
      expect(calls.filter((call) => call === "syncGroups").length).toBeGreaterThan(
        ARCHIVE_LIST_FAILURE_LIMIT,
      )
      stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps listing when a failure is transient", async () => {
    vi.useFakeTimers()
    try {
      let attempt = 0
      const { port, calls } = failingListPort(async () => {
        attempt += 1
        if (attempt === 1) throw new Error("transient")
        return []
      })
      const stop = startHistoryImporter(port, { warn: () => undefined }, () => undefined, 1_000)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(calls.filter((call) => call === "list").length).toBeGreaterThan(
        ARCHIVE_LIST_FAILURE_LIMIT,
      )
      stop()
    } finally {
      vi.useRealTimers()
    }
  })
})
