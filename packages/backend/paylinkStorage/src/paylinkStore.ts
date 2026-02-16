import * as fs from "fs"
import * as path from "path"

interface PaylinkData {
  encryptedData: string
  timestamp: number
}

class PaylinkStore {
  private static paylinks: Map<string, PaylinkData> = new Map()
  private static dataDir = path.join(process.cwd(), "data")
  private static dataFile = path.join(this.dataDir, "paylinks.json")
  private static initialized = false

  private static saveToDisk() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true })
    }

    const paylinkData: Record<string, PaylinkData> = {}
    for (const [hash, data] of this.paylinks.entries()) {
      paylinkData[hash] = data
    }

    fs.writeFileSync(
      this.dataFile,
      JSON.stringify(paylinkData, null, 2),
    )

    console.log("Paylink data saved to disk")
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
        for (const [hash, data] of Object.entries(fileData)) {
          this.paylinks.set(hash, data as PaylinkData)
        }
        console.log(`Loaded ${this.paylinks.size} paylinks from disk`)
      }

      this.initialized = true
    } catch (error) {
      console.error("Error loading paylink data from disk:", error)
      this.initialized = true
    }
  }

  private static ensureInitialized() {
    if (!this.initialized) {
      this.loadFromDisk()
    }
  }

  static storePaylink(hash: string, encryptedData: string): void {
    this.ensureInitialized()

    console.log(`Storing paylink with hash: ${hash}`)

    this.paylinks.set(hash, {
      encryptedData,
      timestamp: Date.now(),
    })

    this.saveToDisk()
  }

  static getPaylink(hash: string): string | null {
    this.ensureInitialized()

    console.log(`Retrieving paylink with hash: ${hash}`)

    const data = this.paylinks.get(hash)
    if (!data) {
      console.log(`No paylink found for hash: ${hash}`)
      return null
    }

    console.log(`Found paylink for hash: ${hash}`)
    return data.encryptedData
  }

  static hasPaylink(hash: string): boolean {
    this.ensureInitialized()
    return this.paylinks.has(hash)
  }

  static getCount(): number {
    this.ensureInitialized()
    return this.paylinks.size
  }

  // For testing: clear all paylinks
  static clearAll(): void {
    this.paylinks.clear()
    this.initialized = false

    // Also remove disk file if it exists
    if (fs.existsSync(this.dataFile)) {
      fs.unlinkSync(this.dataFile)
    }
  }

  // Optional: Clean up old paylinks (e.g., older than 30 days)
  static cleanupOldPaylinks(maxAgeMs: number = 30 * 24 * 60 * 60 * 1000): number {
    this.ensureInitialized()

    const now = Date.now()
    let deletedCount = 0

    for (const [hash, data] of this.paylinks.entries()) {
      if (now - data.timestamp > maxAgeMs) {
        this.paylinks.delete(hash)
        deletedCount++
      }
    }

    if (deletedCount > 0) {
      console.log(`Cleaned up ${deletedCount} old paylinks`)
      this.saveToDisk()
    }

    return deletedCount
  }
}

export default PaylinkStore
