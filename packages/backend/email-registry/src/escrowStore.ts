import * as fs from "fs"
import * as path from "path"
import { logger } from "./utils/logger.js"

type EscrowRecord = {
  contractAddress: string
  txHash: string
  timestamp: number
}

class EscrowStore {
  private static escrowRecordsByNetwork: Map<string, Map<string, EscrowRecord>> = new Map()
  private static dataDir = path.join(process.cwd(), "data")
  private static initialized = false

  private static saveToDisk() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true })
    }

    // Save Escrow Records
    const escrowRecordsByNetworkData: Record<string, Record<string, EscrowRecord>> = {}
    for (const [networkId, records] of this.escrowRecordsByNetwork.entries()) {
      escrowRecordsByNetworkData[networkId] = Object.fromEntries(records)
    }
    fs.writeFileSync(
      path.join(this.dataDir, "escrowRecordsByNetwork.json"),
      JSON.stringify(escrowRecordsByNetworkData, null, 2),
    )

    logger.log("Escrow data saved to disk")
  }

  private static loadFromDisk() {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true })
        this.initialized = true
        return
      }

      // Load Escrow Records
      const escrowRecordsPath = path.join(this.dataDir, "escrowRecordsByNetwork.json")
      if (fs.existsSync(escrowRecordsPath)) {
        const escrowRecordsData = JSON.parse(fs.readFileSync(escrowRecordsPath, "utf8"))
        for (const [networkId, records] of Object.entries(escrowRecordsData)) {
          const recordsMap = new Map<string, EscrowRecord>()
          Object.entries(records as Record<string, unknown>).forEach(
            ([contractAddress, record]) => {
              recordsMap.set(contractAddress, record as EscrowRecord)
            },
          )
          this.escrowRecordsByNetwork.set(networkId, recordsMap)
        }
      }

      logger.log("Escrow data loaded from disk")
      this.initialized = true
    } catch (error) {
      console.error("Error loading escrow data from disk:", error)
      this.initialized = true
    }
  }

  private static initializeNetworkStorage(networkId: string) {
    if (!this.initialized) {
      this.loadFromDisk()
    }

    if (!this.escrowRecordsByNetwork.has(networkId)) {
      this.escrowRecordsByNetwork.set(networkId, new Map())
    }
  }

  static addEscrowRecord(contractAddress: string, txHash: string, networkId: string) {
    this.initializeNetworkStorage(networkId)
    const networkRecords = this.escrowRecordsByNetwork.get(networkId)!

    networkRecords.set(contractAddress, {
      contractAddress,
      txHash,
      timestamp: Date.now(),
    })

    this.saveToDisk()
  }

  static hasContractAddress(contractAddress: string, networkId: string): boolean {
    this.initializeNetworkStorage(networkId)
    const networkRecords = this.escrowRecordsByNetwork.get(networkId)!
    return networkRecords.has(contractAddress)
  }

  static getEscrowRecord(contractAddress: string, networkId: string): EscrowRecord | undefined {
    this.initializeNetworkStorage(networkId)
    const networkRecords = this.escrowRecordsByNetwork.get(networkId)!
    return networkRecords.get(contractAddress)
  }
}

export default EscrowStore
