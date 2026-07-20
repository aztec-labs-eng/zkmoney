import AsyncStorage from "@react-native-async-storage/async-storage"
import type { IStorageAdapter } from "@obsidion/front-core"
import { logger } from "@obsidion/front-core"

export class AsyncStorageAdapter implements IStorageAdapter {
  private memoryFallback = new Map<string, string>()
  private useMemoryFallback = false
  private initialized = false

  private async ensureInitialized() {
    if (this.initialized) return

    try {
      // Test if AsyncStorage is working by trying to set a test key
      await AsyncStorage.setItem("@obsidion:test", "test")
      await AsyncStorage.removeItem("@obsidion:test")
      this.initialized = true
    } catch (error) {
      // console.warn("AsyncStorage not available, using in-memory fallback:", error)
      this.useMemoryFallback = true
      this.initialized = true
    }
  }

  async getItem(key: string): Promise<string | null> {
    await this.ensureInitialized()

    if (this.useMemoryFallback) {
      return this.memoryFallback.get(key) ?? null
    }

    try {
      return await AsyncStorage.getItem(key)
    } catch (error) {
      logger.error("AsyncStorage getItem error:", error)
      // Fall back to memory
      this.useMemoryFallback = true
      return this.memoryFallback.get(key) ?? null
    }
  }

  async setItem(key: string, value: string): Promise<void> {
    await this.ensureInitialized()

    if (this.useMemoryFallback) {
      this.memoryFallback.set(key, value)
      return
    }

    try {
      await AsyncStorage.setItem(key, value)
    } catch (error) {
      logger.error("AsyncStorage setItem error, falling back to memory:", error)
      // Fall back to memory
      this.useMemoryFallback = true
      this.memoryFallback.set(key, value)
    }
  }

  async removeItem(key: string): Promise<void> {
    await this.ensureInitialized()

    if (this.useMemoryFallback) {
      this.memoryFallback.delete(key)
      return
    }

    try {
      await AsyncStorage.removeItem(key)
    } catch (error) {
      logger.error("AsyncStorage removeItem error, falling back to memory:", error)
      this.useMemoryFallback = true
      this.memoryFallback.delete(key)
    }
  }

  async clear(): Promise<void> {
    await this.ensureInitialized()

    if (this.useMemoryFallback) {
      this.memoryFallback.clear()
      return
    }

    try {
      await AsyncStorage.clear()
      this.memoryFallback.clear()
    } catch (error) {
      logger.error("AsyncStorage clear error, falling back to memory:", error)
      this.useMemoryFallback = true
      this.memoryFallback.clear()
    }
  }
}

// Create a singleton instance
export const asyncStorageAdapter = new AsyncStorageAdapter()
