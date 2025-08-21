import { ZK_ID_STORAGE_KEY } from "./constants"
import { IStorageAdapter } from "./adapter"

interface IdentityEntry {
  hasZkID: boolean
  zkIDValue?: string
  timestamp: number
}

export class IdentityStorage {
  private static instance: IdentityStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): IdentityStorage {
    if (!IdentityStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      IdentityStorage.instance = new IdentityStorage(storage)
      console.log("IdentityStorage instance created")
    }
    return IdentityStorage.instance
  }

  public async getIdentity(address: string): Promise<IdentityEntry | null> {
    try {
      const storageKey = `${ZK_ID_STORAGE_KEY}${address}`
      const storedZkIDStatus = await this.storage.getItem(storageKey)

      if (storedZkIDStatus) {
        return JSON.parse(storedZkIDStatus)
      }

      return null
    } catch (e) {
      console.error("Error getting identity from storage:", e)
      return null
    }
  }

  public async saveIdentityToCache(
    address: string,
    hasZkID: boolean,
    zkIDValue?: bigint,
  ): Promise<void> {
    try {
      const storageKey = `${ZK_ID_STORAGE_KEY}${address}`

      await this.storage.setItem(
        storageKey,
        JSON.stringify({
          hasZkID,
          zkIDValue: zkIDValue ? zkIDValue.toString() : null,
          timestamp: Date.now(),
        }),
      )

      console.log(
        `Saved zkID status for ${address}: hasZkID=${hasZkID}, zkIDValue=${
          zkIDValue?.toString() || "null"
        }`,
      )
    } catch (e) {
      console.error("Failed to set storage:", e)
    }
  }

  public async clearIdentityCache(address: string): Promise<void> {
    try {
      const storageKey = `${ZK_ID_STORAGE_KEY}${address}`
      const existingValue = await this.storage.getItem(storageKey)

      if (existingValue !== null) {
        await this.storage.removeItem(storageKey)
        console.log(`Cleared zkID status for ${address}`)
      }
    } catch (e) {
      console.error("Failed to clear storage:", e)
    }
  }

  public async hasIdentity(address: string): Promise<boolean> {
    try {
      const storageKey = `${ZK_ID_STORAGE_KEY}${address}`
      const storedZkIDStatus = await this.storage.getItem(storageKey)

      return !!storedZkIDStatus
    } catch (e) {
      console.error("Error checking identity in storage:", e)
      return false
    }
  }

  public async getZkIDValue(address: string): Promise<string | null> {
    try {
      const storageKey = `${ZK_ID_STORAGE_KEY}${address}`
      const storedZkIDStatus = await this.storage.getItem(storageKey)

      if (storedZkIDStatus) {
        const parsed = JSON.parse(storedZkIDStatus)
        return parsed.zkIDValue || null
      }

      return null
    } catch (e) {
      console.error("Error getting zkID value from storage:", e)
      return null
    }
  }

  public async clear() {
    await this.storage.removeItem(ZK_ID_STORAGE_KEY)
  }
}
