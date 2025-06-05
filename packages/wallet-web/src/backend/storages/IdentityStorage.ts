const ZK_ID_STORAGE_KEY = "obsidion_zkid_"

interface IdentityEntry {
  hasZkID: boolean
  zkIDValue?: string
  timestamp: number
}

export class IdentityStorage {
  public static async getIdentity(address: string): Promise<IdentityEntry | null> {
    try {
      const storageKey = `${ZK_ID_STORAGE_KEY}${address}`
      const storedZkIDStatus = localStorage?.getItem(storageKey)

      if (storedZkIDStatus) {
        return JSON.parse(storedZkIDStatus)
      }

      return null
    } catch (e) {
      console.error("Error getting identity from localStorage:", e)
      return null
    }
  }

  public static saveIdentityToCache(address: string, hasZkID: boolean, zkIDValue?: bigint): void {
    try {
      if (typeof localStorage === "undefined") return

      const storageKey = `${ZK_ID_STORAGE_KEY}${address}`

      localStorage.setItem(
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

  public static clearIdentityCache(address: string): void {
    try {
      if (typeof localStorage === "undefined") return

      const storageKey = `${ZK_ID_STORAGE_KEY}${address}`
      localStorage.removeItem(storageKey)
      console.log(`Cleared zkID status for ${address}`)
    } catch (e) {
      console.error("Failed to clear localStorage:", e)
    }
  }

  public static hasIdentity(address: string): boolean {
    try {
      if (typeof localStorage === "undefined") return false

      const storageKey = `${ZK_ID_STORAGE_KEY}${address}`
      const storedZkIDStatus = localStorage?.getItem(storageKey)

      return !!storedZkIDStatus
    } catch (e) {
      console.error("Error checking identity in localStorage:", e)
      return false
    }
  }

  public static getZkIDValue(address: string): string | null {
    try {
      if (typeof localStorage === "undefined") return null

      const storageKey = `${ZK_ID_STORAGE_KEY}${address}`
      const storedZkIDStatus = localStorage?.getItem(storageKey)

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

  public static clear() {
    localStorage.removeItem(ZK_ID_STORAGE_KEY)
  }
}
