import { NetworkStorage } from "src/backend"
import { StorageAdapter } from "./interfaces"
import { EMAIL_STORAGE_KEY, LAST_JWK_ID_UPDATE_CHECK_KEY } from "./constants"

interface EmailEntry {
  email: string
  address: string
  timestamp: number
}

export class EmailStorage {
  private static instance: EmailStorage | null = null
  private adapter: StorageAdapter

  private constructor(adapter: StorageAdapter) {
    this.adapter = adapter
  }

  public static getInstance(adapter: StorageAdapter): EmailStorage {
    if (!EmailStorage.instance) {
      EmailStorage.instance = new EmailStorage(adapter)
    }
    return EmailStorage.instance
  }

  public saveEmailToCache(address: string, email: string) {
    let emailAccounts: EmailEntry[] = []
    const stored = this.adapter.getItem(EMAIL_STORAGE_KEY)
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

    this.adapter.setItem(EMAIL_STORAGE_KEY, JSON.stringify(emailAccounts))
  }

  public getRegisteredEmail(address: string): string | null {
    try {
      const stored = this.adapter.getItem(EMAIL_STORAGE_KEY)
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

  public async removeEmailFromRegistry(walletAddress: string) {
    const stored = this.adapter.getItem(EMAIL_STORAGE_KEY)
    if (!stored) return

    let emailAccounts: EmailEntry[] = JSON.parse(stored)
    emailAccounts = emailAccounts.filter((entry) => entry.address !== walletAddress)
    this.adapter.setItem(EMAIL_STORAGE_KEY, JSON.stringify(emailAccounts))
  }

  public clear() {
    this.adapter.removeItem(EMAIL_STORAGE_KEY)
  }
}

export class LastJwkIdUpdateStorage {
  private static instance: LastJwkIdUpdateStorage | null = null
  private adapter: StorageAdapter
  private networkStorage: NetworkStorage

  private constructor(adapter: StorageAdapter, networkStorage: NetworkStorage) {
    this.adapter = adapter
    this.networkStorage = networkStorage
  }

  public static getInstance(
    adapter: StorageAdapter,
    networkStorage: NetworkStorage,
  ): LastJwkIdUpdateStorage {
    if (!LastJwkIdUpdateStorage.instance) {
      LastJwkIdUpdateStorage.instance = new LastJwkIdUpdateStorage(adapter, networkStorage)
    }
    return LastJwkIdUpdateStorage.instance
  }

  public async getLastJwkIdUpdateCheck(): Promise<number | null> {
    const network = await this.networkStorage.getNetwork()
    const stored = this.adapter.getItem(LAST_JWK_ID_UPDATE_CHECK_KEY)
    if (!stored) return null

    const updateMap = JSON.parse(stored)
    return updateMap[network.id] || null
  }

  public async setLastJwkIdUpdateCheck(timestamp: number) {
    const network = await this.networkStorage.getNetwork()
    const stored = this.adapter.getItem(LAST_JWK_ID_UPDATE_CHECK_KEY)

    let updateMap: Record<string, number> = {}
    if (stored) {
      updateMap = JSON.parse(stored)
    }

    updateMap[network.id] = timestamp
    this.adapter.setItem(LAST_JWK_ID_UPDATE_CHECK_KEY, JSON.stringify(updateMap))
  }

  public clearForCurrentNetwork() {
    const network = this.networkStorage.getNetworkSync()
    const stored = this.adapter.getItem(LAST_JWK_ID_UPDATE_CHECK_KEY)
    if (!stored) return

    const updateMap = JSON.parse(stored)
    delete updateMap[network.id]
    this.adapter.setItem(LAST_JWK_ID_UPDATE_CHECK_KEY, JSON.stringify(updateMap))
  }

  public clear() {
    this.adapter.removeItem(LAST_JWK_ID_UPDATE_CHECK_KEY)
  }
}
