import { NetworkStorage } from "src/backend"

export const EMAIL_STORAGE_KEY = "obsidion_emails"

interface EmailEntry {
  email: string
  address: string
  timestamp: number
}

export class EmailStorage {
  public static saveEmailToCache(address: string, email: string) {
    let emailAccounts: EmailEntry[] = []
    const stored = localStorage.getItem(EMAIL_STORAGE_KEY)
    const normalizedAddress = address.toLowerCase()

    if (stored) {
      emailAccounts = JSON.parse(stored)
      // Update existing entry if address exists
      const existingIndex = emailAccounts.findIndex(
        (entry) => entry.address.toLowerCase() === normalizedAddress,
      )
      if (existingIndex !== -1) {
        emailAccounts[existingIndex] = {
          email,
          address: normalizedAddress,
          timestamp: Date.now(),
        }
      } else {
        // Add new entry
        emailAccounts.push({
          email,
          address: normalizedAddress,
          timestamp: Date.now(),
        })
      }
    } else {
      // Create first entry
      emailAccounts = [
        {
          email,
          address: normalizedAddress,
          timestamp: Date.now(),
        },
      ]
    }

    localStorage.setItem(EMAIL_STORAGE_KEY, JSON.stringify(emailAccounts))
  }

  public static getRegisteredEmail(address: string): string | null {
    try {
      const stored = localStorage.getItem(EMAIL_STORAGE_KEY)
      if (!stored) return null

      const emailAccounts: EmailEntry[] = JSON.parse(stored)
      const normalizedAddress = address.toLowerCase()
      const entry = emailAccounts.find((entry) => entry.address.toLowerCase() === normalizedAddress)
      return entry?.email || null
    } catch (error) {
      console.error("Failed to get email from local storage:", error)
      return null
    }
  }

  public static async removeEmailFromRegistry(walletAddress: string) {
    const stored = localStorage.getItem(EMAIL_STORAGE_KEY)
    if (!stored) return

    let emailAccounts: EmailEntry[] = JSON.parse(stored)
    emailAccounts = emailAccounts.filter((entry) => entry.address !== walletAddress)
    localStorage.setItem(EMAIL_STORAGE_KEY, JSON.stringify(emailAccounts))
  }

  public static clear() {
    localStorage.removeItem(EMAIL_STORAGE_KEY)
  }
}

export const LAST_JWK_ID_UPDATE_CHECK_KEY = "obsidion_last_jwk_id_update_check"

export class LastJwkIdUpdateStorage {
  public static async getLastJwkIdUpdateCheck(): Promise<number | null> {
    const network = await NetworkStorage.getNetwork()
    const stored = localStorage.getItem(LAST_JWK_ID_UPDATE_CHECK_KEY)
    if (!stored) return null

    const updateMap = JSON.parse(stored)
    return updateMap[network.id] || null
  }

  public static async setLastJwkIdUpdateCheck(timestamp: number) {
    const network = await NetworkStorage.getNetwork()
    const stored = localStorage.getItem(LAST_JWK_ID_UPDATE_CHECK_KEY)

    let updateMap: Record<string, number> = {}
    if (stored) {
      updateMap = JSON.parse(stored)
    }

    updateMap[network.id] = timestamp
    localStorage.setItem(LAST_JWK_ID_UPDATE_CHECK_KEY, JSON.stringify(updateMap))
  }

  public static clearForCurrentNetwork() {
    const network = NetworkStorage.getNetworkSync()
    const stored = localStorage.getItem(LAST_JWK_ID_UPDATE_CHECK_KEY)
    if (!stored) return

    const updateMap = JSON.parse(stored)
    delete updateMap[network.id]
    localStorage.setItem(LAST_JWK_ID_UPDATE_CHECK_KEY, JSON.stringify(updateMap))
  }
  public static clear() {
    localStorage.removeItem(LAST_JWK_ID_UPDATE_CHECK_KEY)
  }
}
