const EMAIL_STORAGE_KEY = "obsidion_emails"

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

  public static removeEmailFromRegistry(walletAddress: string) {
    const stored = localStorage.getItem(EMAIL_STORAGE_KEY)
    if (!stored) return

    let emailAccounts: EmailEntry[] = JSON.parse(stored)
    emailAccounts = emailAccounts.filter((entry) => entry.address !== walletAddress)
    localStorage.setItem(EMAIL_STORAGE_KEY, JSON.stringify(emailAccounts))
  }
}
