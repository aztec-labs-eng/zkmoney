import * as fs from "fs"
import * as path from "path"
import { logger } from "./utils/logger.js"
import { Result, ok, err } from "neverthrow"
import { z } from "zod"
import { aztecAddressSchema, txHashSchema, hexString } from "./utils/validationHelper"

type EscrowRecord = {
  contractAddress: string
  txHash: string
  timestamp: number
}

export type { EscrowRecord }

// Validation schemas
const addEscrowRecordSchema = z.object({
  contractAddress: aztecAddressSchema,
  txHash: txHashSchema,
  networkId: hexString,
})

const getEscrowRecordSchema = z.object({
  contractAddress: aztecAddressSchema,
  networkId: hexString,
})


class EscrowStore {
  private static escrowRecordsByNetwork: Map<string, Map<string, EscrowRecord>> = new Map()
  private static dataDir = path.join(process.cwd(), "data")
  private static initialized = false

  private static saveToDisk(): Result<void, string> {
    try {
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
      return ok(undefined)
    } catch (error) {
      console.error("Error saving escrow data to disk:", error)
      return err(error instanceof Error ? error.message : "Failed to save escrow data")
    }
  }

  private static loadFromDisk(): Result<void, string> {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true })
        this.initialized = true
        return ok(undefined)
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
      return ok(undefined)
    } catch (error) {
      console.error("Error loading escrow data from disk:", error)
      this.initialized = true
      return err(error instanceof Error ? error.message : "Failed to load escrow data")
    }
  }

  private static initializeNetworkStorage(networkId: string): Map<string, EscrowRecord> {
    if (!this.initialized) {
      this.loadFromDisk()
    }

    if (!this.escrowRecordsByNetwork.has(networkId)) {
      this.escrowRecordsByNetwork.set(networkId, new Map())
    }

    return this.escrowRecordsByNetwork.get(networkId)!
  }

  static addEscrowRecord(
    contractAddress: string,
    txHash: string,
    networkId: string,
  ): Result<void, string> {
    // Validate inputs
    const validationResult = addEscrowRecordSchema.safeParse({
      contractAddress,
      txHash,
      networkId,
    })

    if (!validationResult.success) {
      return err(validationResult.error.issues[0].message)
    }

    const { contractAddress: validatedContractAddress, txHash: validatedTxHash, networkId: validatedNetworkId } = validationResult.data

    const networkRecords = this.initializeNetworkStorage(validatedNetworkId)

    networkRecords.set(validatedContractAddress, {
      contractAddress: validatedContractAddress,
      txHash: validatedTxHash,
      timestamp: Date.now(),
    })

    return this.saveToDisk()
  }

  static hasContractAddress(contractAddress: string, networkId: string): Result<boolean, string> {
    // Validate inputs
    const validationResult = getEscrowRecordSchema.safeParse({
      contractAddress,
      networkId,
    })

    if (!validationResult.success) {
      return err(validationResult.error.issues[0].message)
    }

    const { contractAddress: validatedContractAddress, networkId: validatedNetworkId } = validationResult.data

    const networkRecords = this.initializeNetworkStorage(validatedNetworkId)
    return ok(networkRecords.has(validatedContractAddress))
  }

  static getEscrowRecord(
    contractAddress: string,
    networkId: string,
  ): Result<EscrowRecord, string> {
    // Validate inputs
    const validationResult = getEscrowRecordSchema.safeParse({
      contractAddress,
      networkId,
    })

    if (!validationResult.success) {
      return err(validationResult.error.issues[0].message)
    }

    const { contractAddress: validatedContractAddress, networkId: validatedNetworkId } = validationResult.data

    const networkRecords = this.initializeNetworkStorage(validatedNetworkId)
    const record = networkRecords.get(validatedContractAddress)

    if (!record) {
      return err("Escrow record not found")
    }

    return ok(record)
  }
}

export default EscrowStore
