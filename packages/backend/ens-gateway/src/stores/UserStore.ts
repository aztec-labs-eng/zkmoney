/**
 * UserStore — JSON-backed storage for username → stealth key mapping.
 *
 * Follows the PaylinkStore pattern (static class, lazy-loaded from disk).
 */

// TODO: Replace with DB

import * as fs from "fs"
import * as path from "path"

export interface UserRecord {
  /** Compressed secp256k1 spending public key (33 bytes, starts with 02 or 03) */
  spendingPublicKey: `0x${string}`
  /** Aztec L2 recipient address */
  l2Address: `0x${string}`
  /** HD extended private key (xpriv) for deterministic ephemeral key derivation */
  viewingKeyNodeXpriv: string
  /** Registration timestamp */
  registeredAt: number
}

class UserStore {
  private static users: Map<string, UserRecord> = new Map()
  private static dataDir = path.join(process.cwd(), "data")
  private static dataFile = path.join(this.dataDir, "users.json")
  private static initialized = false

  private static saveToDisk() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true })
    }

    const data: Record<string, UserRecord> = {}
    for (const [username, record] of this.users.entries()) {
      data[username] = record
    }

    fs.writeFileSync(this.dataFile, JSON.stringify(data, null, 2))
    console.log("User data saved to disk")
  }

  private static loadFromDisk() {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true })
        this.initialized = true
        return
      }

      if (fs.existsSync(this.dataFile)) {
        const fileData = JSON.parse(fs.readFileSync(this.dataFile, "utf8"))
        for (const [username, record] of Object.entries(fileData)) {
          this.users.set(username, record as UserRecord)
        }
        console.log(`Loaded ${this.users.size} users from disk`)
      }

      this.initialized = true
    } catch (error) {
      console.error("Error loading user data from disk:", error)
      this.initialized = true
    }
  }

  private static ensureInitialized() {
    if (!this.initialized) {
      this.loadFromDisk()
    }
  }

  static register(
    username: string,
    spendingPublicKey: `0x${string}`,
    l2Address: `0x${string}`,
    viewingKeyNodeXpriv: string,
  ): void {
    this.ensureInitialized()

    if (this.users.has(username)) {
      throw new Error(`Username "${username}" is already taken`)
    }

    this.users.set(username, {
      spendingPublicKey,
      l2Address,
      viewingKeyNodeXpriv,
      registeredAt: Date.now(),
    })

    this.saveToDisk()
    console.log(`Registered user: ${username}`)
  }

  static getUser(username: string): UserRecord | null {
    this.ensureInitialized()
    return this.users.get(username) ?? null
  }

  static hasUser(username: string): boolean {
    this.ensureInitialized()
    return this.users.has(username)
  }

  static getCount(): number {
    this.ensureInitialized()
    return this.users.size
  }

  static clearAll(): void {
    this.users.clear()
    this.initialized = false
    if (fs.existsSync(this.dataFile)) {
      fs.unlinkSync(this.dataFile)
    }
  }
}

export default UserStore
