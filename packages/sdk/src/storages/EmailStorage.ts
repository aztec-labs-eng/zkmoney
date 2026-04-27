import { EMAIL_STORAGE_KEY } from "./constants.js"
import { IStorageAdapter } from "./adapter.js"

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
