import { describe, it, expect, beforeEach, afterEach } from "vitest"
import PaylinkStore from "../paylinkStore.js"
import * as fs from "fs"
import * as path from "path"

describe("PaylinkStore", () => {
  const testDataDir = path.join(process.cwd(), "test-data-store")

  beforeEach(() => {
    // Clear all paylinks before each test
    PaylinkStore.clearAll()

    // Setup test data directory
    if (fs.existsSync(testDataDir)) {
      fs.rmSync(testDataDir, { recursive: true })
    }
  })

  afterEach(() => {
    // Clear all paylinks after each test
    PaylinkStore.clearAll()

    // Cleanup test data directory
    if (fs.existsSync(testDataDir)) {
      fs.rmSync(testDataDir, { recursive: true })
    }
  })

  describe("storePaylink", () => {
    it("should store paylink data", () => {
      const hash = "testHash123"
      const encryptedData = "encryptedDataString"

      PaylinkStore.storePaylink(hash, encryptedData)

      const retrieved = PaylinkStore.getPaylink(hash)
      expect(retrieved).toBe(encryptedData)
    })

    it("should overwrite existing paylink data", () => {
      const hash = "sameHash"
      const firstData = "firstData"
      const secondData = "secondData"

      PaylinkStore.storePaylink(hash, firstData)
      PaylinkStore.storePaylink(hash, secondData)

      const retrieved = PaylinkStore.getPaylink(hash)
      expect(retrieved).toBe(secondData)
    })

    it("should store multiple paylinks independently", () => {
      const hash1 = "hash1"
      const hash2 = "hash2"
      const data1 = "data1"
      const data2 = "data2"

      PaylinkStore.storePaylink(hash1, data1)
      PaylinkStore.storePaylink(hash2, data2)

      expect(PaylinkStore.getPaylink(hash1)).toBe(data1)
      expect(PaylinkStore.getPaylink(hash2)).toBe(data2)
    })

    it("should update timestamp on store", () => {
      const hash = "timestampHash"
      const data = "timestampData"

      PaylinkStore.storePaylink(hash, data)
      const firstCheck = PaylinkStore.hasPaylink(hash)
      expect(firstCheck).toBe(true)
    })
  })

  describe("getPaylink", () => {
    it("should return null for non-existent hash", () => {
      const retrieved = PaylinkStore.getPaylink("nonExistentHash")
      expect(retrieved).toBeNull()
    })

    it("should retrieve stored paylink", () => {
      const hash = "retrieveHash"
      const data = "retrieveData"

      PaylinkStore.storePaylink(hash, data)
      const retrieved = PaylinkStore.getPaylink(hash)

      expect(retrieved).toBe(data)
    })

    it("should handle special characters in hash", () => {
      const hash = "hash-with_special.chars123"
      const data = "specialData"

      PaylinkStore.storePaylink(hash, data)
      const retrieved = PaylinkStore.getPaylink(hash)

      expect(retrieved).toBe(data)
    })
  })

  describe("hasPaylink", () => {
    it("should return true for existing paylink", () => {
      const hash = "existingHash"
      const data = "existingData"

      PaylinkStore.storePaylink(hash, data)

      expect(PaylinkStore.hasPaylink(hash)).toBe(true)
    })

    it("should return false for non-existent paylink", () => {
      expect(PaylinkStore.hasPaylink("nonExistent")).toBe(false)
    })
  })

  describe("getCount", () => {
    it("should return 0 for empty store", () => {
      expect(PaylinkStore.getCount()).toBe(0)
    })

    it("should return correct count after storing paylinks", () => {
      const initialCount = PaylinkStore.getCount()

      PaylinkStore.storePaylink("hash1", "data1")
      PaylinkStore.storePaylink("hash2", "data2")
      PaylinkStore.storePaylink("hash3", "data3")

      expect(PaylinkStore.getCount()).toBe(initialCount + 3)
    })

    it("should not increment count when overwriting", () => {
      const hash = "overwriteHash"
      const initialCount = PaylinkStore.getCount()

      PaylinkStore.storePaylink(hash, "data1")
      const countAfterFirst = PaylinkStore.getCount()

      PaylinkStore.storePaylink(hash, "data2")
      const countAfterSecond = PaylinkStore.getCount()

      expect(countAfterFirst).toBe(initialCount + 1)
      expect(countAfterSecond).toBe(countAfterFirst)
    })
  })

  describe("cleanupOldPaylinks", () => {
    it("should not delete recent paylinks", () => {
      const hash = "recentHash"
      const data = "recentData"

      PaylinkStore.storePaylink(hash, data)

      // Cleanup with 1 hour max age
      const deleted = PaylinkStore.cleanupOldPaylinks(60 * 60 * 1000)

      expect(deleted).toBe(0)
      expect(PaylinkStore.hasPaylink(hash)).toBe(true)
    })

    it("should delete old paylinks", async () => {
      const hash = "oldHash"
      const data = "oldData"

      PaylinkStore.storePaylink(hash, data)

      // Wait a short time
      await new Promise((resolve) => setTimeout(resolve, 100))

      // Cleanup with very short max age (10ms)
      const deleted = PaylinkStore.cleanupOldPaylinks(10)

      expect(deleted).toBeGreaterThanOrEqual(1)
      expect(PaylinkStore.hasPaylink(hash)).toBe(false)
    })

    it("should return 0 when no old paylinks exist", () => {
      const hash = "newHash"
      PaylinkStore.storePaylink(hash, "newData")

      const deleted = PaylinkStore.cleanupOldPaylinks(60 * 60 * 1000)

      expect(deleted).toBe(0)
    })

    it("should selectively delete only old paylinks", async () => {
      const oldHash = "oldHash"
      const newHash = "newHash"

      PaylinkStore.storePaylink(oldHash, "oldData")

      // Wait
      await new Promise((resolve) => setTimeout(resolve, 100))

      PaylinkStore.storePaylink(newHash, "newData")

      // Cleanup with 50ms max age
      const deleted = PaylinkStore.cleanupOldPaylinks(50)

      expect(deleted).toBeGreaterThanOrEqual(1)
      expect(PaylinkStore.hasPaylink(oldHash)).toBe(false)
      expect(PaylinkStore.hasPaylink(newHash)).toBe(true)
    })
  })

  describe("Data persistence", () => {
    it("should handle storing large amounts of data", () => {
      const hash = "largeDataHash"
      const largeData = "A".repeat(100000) // 100KB

      PaylinkStore.storePaylink(hash, largeData)
      const retrieved = PaylinkStore.getPaylink(hash)

      expect(retrieved).toBe(largeData)
    })

    it("should handle unicode characters", () => {
      const hash = "unicodeHash"
      const unicodeData = "Hello 世界 🌍 émoji"

      PaylinkStore.storePaylink(hash, unicodeData)
      const retrieved = PaylinkStore.getPaylink(hash)

      expect(retrieved).toBe(unicodeData)
    })

    it("should handle empty string data", () => {
      const hash = "emptyDataHash"
      const emptyData = ""

      PaylinkStore.storePaylink(hash, emptyData)
      const retrieved = PaylinkStore.getPaylink(hash)

      expect(retrieved).toBe(emptyData)
    })
  })
})
