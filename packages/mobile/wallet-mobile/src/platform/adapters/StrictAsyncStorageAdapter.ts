import AsyncStorage from "@react-native-async-storage/async-storage"
import type { IStorageAdapter } from "@obsidion/front-core"

/**
 * Like `AsyncStorageAdapter` but propagates storage errors to callers instead
 * of silently falling back to in-memory state. Use for privacy-material writes
 * where the caller must observe persistence failures (e.g. the discoverability
 * toggle in the Profile tab — a silent fallback would leave the backend and
 * the UI in disagreement about whether the user opted out).
 */
export class StrictAsyncStorageAdapter implements IStorageAdapter {
  async getItem(key: string): Promise<string | null> {
    return AsyncStorage.getItem(key)
  }

  async setItem(key: string, value: string): Promise<void> {
    await AsyncStorage.setItem(key, value)
  }

  async removeItem(key: string): Promise<void> {
    await AsyncStorage.removeItem(key)
  }

  async clear(): Promise<void> {
    await AsyncStorage.clear()
  }
}

export const strictAsyncStorageAdapter = new StrictAsyncStorageAdapter()
