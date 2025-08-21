import { EMAIL_STORAGE_KEY, LAST_JWK_ID_UPDATE_CHECK_KEY, NetworkStorage } from "src/backend"
import { IStorageAdapter } from "./adapter"

interface EmailEntry {
  email: string
  address: string
  timestamp: number
}

export class EmailStorage {
  private static instance: EmailStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): EmailStorage {
    if (!EmailStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      EmailStorage.instance = new EmailStorage(storage)
      console.log("EmailStorage instance created")
    }
    return EmailStorage.instance
  }

  public async saveEmailToCache(address: string, email: string) {
    let emailAccounts: EmailEntry[] = []
    const stored = await this.storage.getItem(EMAIL_STORAGE_KEY)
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

    await this.storage.setItem(EMAIL_STORAGE_KEY, JSON.stringify(emailAccounts))
  }

  public async getRegisteredEmail(address: string): Promise<string | null> {
    try {
      const stored = await this.storage.getItem(EMAIL_STORAGE_KEY)
      if (!stored) return null

      const emailAccounts: EmailEntry[] = JSON.parse(stored)
      const normalizedAddress = address.toLowerCase()
      const entry = emailAccounts.find((entry) => entry.address.toLowerCase() === normalizedAddress)
      return entry?.email || null
    } catch (error) {
      console.error("Failed to get email from storage:", error)
      return null
    }
  }

  public async removeEmailFromRegistry(walletAddress: string) {
    const stored = await this.storage.getItem(EMAIL_STORAGE_KEY)
    if (!stored) return

    let emailAccounts: EmailEntry[] = JSON.parse(stored)
    emailAccounts = emailAccounts.filter((entry) => entry.address !== walletAddress)
    await this.storage.setItem(EMAIL_STORAGE_KEY, JSON.stringify(emailAccounts))
  }

  public async clear() {
    await this.storage.removeItem(EMAIL_STORAGE_KEY)
  }
}

export class LastJwkIdUpdateStorage {
  private static instance: LastJwkIdUpdateStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): LastJwkIdUpdateStorage {
    if (!LastJwkIdUpdateStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      LastJwkIdUpdateStorage.instance = new LastJwkIdUpdateStorage(storage)
      console.log("LastJwkIdUpdateStorage instance created")
    }
    return LastJwkIdUpdateStorage.instance
  }

  public async getLastJwkIdUpdateCheck(): Promise<number | null> {
    const network = await NetworkStorage.get().getNetwork()
    const stored = await this.storage.getItem(LAST_JWK_ID_UPDATE_CHECK_KEY)
    if (!stored) return null

    const updateMap = JSON.parse(stored)
    return updateMap[network.id] || null
  }

  public async setLastJwkIdUpdateCheck(timestamp: number) {
    const network = await NetworkStorage.get().getNetwork()
    const stored = await this.storage.getItem(LAST_JWK_ID_UPDATE_CHECK_KEY)

    let updateMap: Record<string, number> = {}
    if (stored) {
      updateMap = JSON.parse(stored)
    }

    updateMap[network.id] = timestamp
    await this.storage.setItem(LAST_JWK_ID_UPDATE_CHECK_KEY, JSON.stringify(updateMap))
  }

  public async clearForCurrentNetwork() {
    const network = await NetworkStorage.get().getNetworkSync()
    const stored = await this.storage.getItem(LAST_JWK_ID_UPDATE_CHECK_KEY)
    if (!stored) return

    const updateMap = JSON.parse(stored)
    delete updateMap[network.id]
    await this.storage.setItem(LAST_JWK_ID_UPDATE_CHECK_KEY, JSON.stringify(updateMap))
  }

  public async clear() {
    await this.storage.removeItem(LAST_JWK_ID_UPDATE_CHECK_KEY)
  }
}
