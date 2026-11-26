import type { IStorageAdapter } from "@obsidion/front-core"

// The one fake authenticator lives beside the passkey tests, with the ceremony it fakes.
export {
  FakePasskeyCeremony,
  type FakeCeremonyOptions,
  type FakeManager,
  type FakeRoute,
  contextualiseLocal,
  fakePrf,
  sha256,
} from "../platform/auth/passkey/support/fakePasskeyCeremony"

export class MemoryStorage implements IStorageAdapter {
  private map = new Map<string, string>()
  async getItem(key: string) {
    return this.map.get(key) ?? null
  }
  async setItem(key: string, value: string) {
    this.map.set(key, value)
  }
  async removeItem(key: string) {
    this.map.delete(key)
  }
  async clear() {
    this.map.clear()
  }
}
