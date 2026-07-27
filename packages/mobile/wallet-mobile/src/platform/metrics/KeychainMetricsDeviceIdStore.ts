import type { IAnonymousDeviceIdStore } from "@obsidion/front-core"
import {
  SecureMetricsDeviceId,
  type ISecureKeysMetricsDeviceIdAPI,
} from "@obsidion/react-native-keys"

/**
 * Keychain-backed store for the anonymous metrics device id. There is no
 * fallback store: if the Keychain is unavailable this throws and the metrics
 * service fails closed. The injectable backend keeps tests off the real
 * Keychain (mirrors PasskeyIdentityMapStore).
 */
export class KeychainMetricsDeviceIdStore implements IAnonymousDeviceIdStore {
  constructor(private readonly backend: ISecureKeysMetricsDeviceIdAPI = SecureMetricsDeviceId) {}

  get(): Promise<string | null> {
    return this.backend.loadMetricsDeviceId()
  }

  async set(id: string): Promise<void> {
    await this.backend.storeMetricsDeviceId(id)
  }
}
