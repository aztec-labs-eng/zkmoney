import { StorageAdapter } from "./interfaces"
import { ZK_ID_STORAGE_KEY } from "./constants"

interface IdentityEntry {
  hasZkID: boolean
  zkIDValue?: string
  timestamp: number
}

export class IdentityStorage {
  private static instance: IdentityStorage | null = null
  private adapter: StorageAdapter

  private constructor(adapter: StorageAdapter) {
    this.adapter = adapter
  }

  public static getInstance(adapter: StorageAdapter): IdentityStorage {
    if (!IdentityStorage.instance) {
      IdentityStorage.instance = new IdentityStorage(adapter)
    }
    return IdentityStorage.instance
  }

  public async getIdentity(address: string): Promise<IdentityEntry | null> {
    try {
      const storageKey = `${ZK_ID_STORAGE_KEY}${address}`
      const storedZkIDStatus = this.adapter?.getItem(storageKey)

      if (storedZkIDStatus) {
        return JSON.parse(storedZkIDStatus)
      }

      return null
    } catch (e) {
      console.error("Error getting identity from localStorage:", e)
      return null
    }
  }

  public saveIdentityToCache(address: string, hasZkID: boolean, zkIDValue?: bigint): void {
    try {
      const storageKey = `${ZK_ID_STORAGE_KEY}${address}`

      this.adapter.setItem(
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
      console.error("Failed to set localStorage:", e)
    }
  }

  public clearIdentityCache(address: string): void {
    try {
      const storageKey = `${ZK_ID_STORAGE_KEY}${address}`
      this.adapter.removeItem(storageKey)
      console.log(`Cleared zkID status for ${address}`)
    } catch (e) {
      console.error("Failed to clear localStorage:", e)
    }
  }

  public hasIdentity(address: string): boolean {
    try {
      const storageKey = `${ZK_ID_STORAGE_KEY}${address}`
      const storedZkIDStatus = this.adapter?.getItem(storageKey)

      return !!storedZkIDStatus
    } catch (e) {
      console.error("Error checking identity in localStorage:", e)
      return false
    }
  }

  public getZkIDValue(address: string): string | null {
    try {
      const storageKey = `${ZK_ID_STORAGE_KEY}${address}`
      const storedZkIDStatus = this.adapter?.getItem(storageKey)

      if (storedZkIDStatus) {
        const parsed = JSON.parse(storedZkIDStatus)
        return parsed.zkIDValue || null
      }

      return null
    } catch (e) {
      console.error("Error getting zkID value from localStorage:", e)
      return null
    }
  }

  public clear() {
    this.adapter.removeItem(ZK_ID_STORAGE_KEY)
  }
}
