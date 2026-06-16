import * as fs from "fs"
import * as path from "path"

interface PaylinkData {
  encryptedData: string
  timestamp: number
}

// This is simple MVP before we commit to a DB.
//
// CONCURRENCY NOTE (flat-file): this store is an in-memory Map mirrored to a
// JSON file. Node runs our handlers on a single thread, so individual store /
// get operations do not interleave at the JS level (no torn Map state). The
// remaining risk is purely at the *disk* layer: two near-simultaneous writes
// both call `saveToDisk()`, and the later write wins (last-writer-wins on the
// whole file). Because the in-memory Map is always the source of truth within a
// process and every mutation re-serializes the full Map, a crash mid-write is
// the only way to lose a record — and on restart we simply reload whatever last
// landed. For a single-process dev tier this is acceptable. DO NOT rely on this
// for a multi-process / multi-instance deployment: that needs the DB backing
// (see README "Tier divergence").

class PaylinkStore {
  private static paylinks: Map<string, PaylinkData> = new Map()
  private static network = process.env.NETWORK || "sandbox"
  private static dataDir = path.join(process.cwd(), "data", PaylinkStore.network)
  private static dataFile = path.join(PaylinkStore.dataDir, "paylinks.json")
  private static initialized = false

  private static saveToDisk() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true })
    }

    const paylinkData: Record<string, PaylinkData> = {}
    for (const [hash, data] of this.paylinks.entries()) {
      paylinkData[hash] = data
    }

    fs.writeFileSync(this.dataFile, JSON.stringify(paylinkData, null, 2))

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

    // Also remove the disk file if it exists. Use `force` so a concurrent
    // clearAll() (parallel test workers share one process + data dir) that
    // already removed the file doesn't trip a TOCTOU ENOENT race between the
    // existence check and the unlink.
    fs.rmSync(this.dataFile, { force: true })
  }
}

export default PaylinkStore
