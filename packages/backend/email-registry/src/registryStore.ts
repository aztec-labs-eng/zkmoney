// Store by network ID to support multiple sandboxes/networks

import * as fs from "fs"
import * as path from "path"
import { Result, ok, err } from "neverthrow"
import { logger } from "./utils/logger"
import { hexString } from "./utils/registryStoreHelper"

type JwkId = {
  id: string // this is enforced to be a hex string
  lastUpdated: number
}

// Error types for registry operations
export type RegistryStoreError = {
  code: "SAVE_FAILED" | "INVALID_INPUT" | "NORMALIZATION_FAILED" | "NOT_FOUND"
  message: string
  cause?: unknown
}

//TODO: Remove the logging for prod

class RegistryStore {
  // Maps for each network ID
  private static jwkIdsByNetwork: Map<string, Set<JwkId>> = new Map()
  private static subHashMappingsByNetwork: Map<string, Map<string, SubHashMapping>> = new Map()
  private static dataDir = path.join(process.cwd(), "data")
  private static initialized = false

  private static saveToDisk(): Result<void, RegistryStoreError> {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true })
      }

      // Save JWK IDs
      const jwkIdsByNetworkData: Record<string, JwkId[]> = {}
      for (const [networkId, jwkIdSet] of this.jwkIdsByNetwork.entries()) {
        jwkIdsByNetworkData[networkId] = Array.from(jwkIdSet)
      }
      fs.writeFileSync(
        path.join(this.dataDir, "jwkIdsByNetwork.json"),
        JSON.stringify(jwkIdsByNetworkData, null, 2),
      )

      // Save SubHash Mappings
      const subHashMappingsByNetworkData: Record<string, Record<string, SubHashMapping>> = {}
      for (const [networkId, mappings] of this.subHashMappingsByNetwork.entries()) {
        subHashMappingsByNetworkData[networkId] = Object.fromEntries(mappings)
      }
      fs.writeFileSync(
        path.join(this.dataDir, "subHashMappingsByNetwork.json"),
        JSON.stringify(subHashMappingsByNetworkData, null, 2),
      )

      logger.log("Registry data saved to disk")
      return ok(undefined)
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Unknown error"
      logger.log("Failed to save registry data to disk:", errorMessage)
      return err({
        code: "SAVE_FAILED",
        message: `Failed to save registry data: ${errorMessage}`,
        cause: error,
      })
    }
  }

  // Load data from disk
  private static loadFromDisk() {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true })
        this.initialized = true
        return
      }

      // Load JWK IDs
      const jwkIdsPath = path.join(this.dataDir, "jwkIdsByNetwork.json")
      if (fs.existsSync(jwkIdsPath)) {
        const jwkIdsByNetworkData = JSON.parse(fs.readFileSync(jwkIdsPath, "utf8"))
        for (const [networkId, jwkIds] of Object.entries(jwkIdsByNetworkData)) {
          const jwkIdSet = new Set<JwkId>()
          ;(jwkIds as JwkId[]).forEach((jwkId) => jwkIdSet.add(jwkId))
          this.jwkIdsByNetwork.set(networkId, jwkIdSet)
        }
      }

      // Load SubHash Mappings
      const subHashPath = path.join(this.dataDir, "subHashMappingsByNetwork.json")
      if (fs.existsSync(subHashPath)) {
        const subHashMappingsData = JSON.parse(fs.readFileSync(subHashPath, "utf8"))
        for (const [networkId, mappings] of Object.entries(subHashMappingsData)) {
          const mappingsMap = new Map<string, SubHashMapping>()
          Object.entries(mappings as Record<string, unknown>).forEach(([emailHash, mapping]) => {
            mappingsMap.set(emailHash, mapping as SubHashMapping)
          })
          this.subHashMappingsByNetwork.set(networkId, mappingsMap)
        }
      }

      logger.log("Registry data loaded from disk")
      this.initialized = true
    } catch (error) {
      console.error("Error loading registry data from disk:", error)
      this.initialized = true
    }
  }


  // Strict hex string validator using Zod
  private static validateHexString(value: string): Result<string, RegistryStoreError> {
    const result = hexString.safeParse(value)
    if (!result.success) {
      const errorMessage = result.error.issues.map((issue: any) => issue.message).join(", ")
      return err({
        code: "INVALID_INPUT",
        message: `Invalid hex string: ${errorMessage}`,
      })
    }
    return ok(result.data.toLowerCase())
  }

  // Validate multiple hex strings at once - useful for result chaining
  private static validateHexStrings(strings: string[]): Result<string[], RegistryStoreError> {
    return Result.combine(strings.map((s) => this.validateHexString(s)))
  }

  // Helper to ensure a network has initialized storage
  private static initializeNetworkStorage(networkId: string) {
    if (!this.initialized) {
      this.loadFromDisk()
    }

    if (!this.jwkIdsByNetwork.has(networkId)) {
      this.jwkIdsByNetwork.set(networkId, new Set<JwkId>())
    }

    if (!this.subHashMappingsByNetwork.has(networkId)) {
      this.subHashMappingsByNetwork.set(networkId, new Map())
    }
  }

  static addJwkId(jwkId: string, networkId: string): Result<JwkId, RegistryStoreError> {
    this.initializeNetworkStorage(networkId)
    const validationResult = this.validateHexStrings([jwkId, networkId])
    if (validationResult.isErr()) return err(validationResult.error)

    const [validatedJwkId, validatedNetworkId] = validationResult.value

    const jwkIdSet = this.jwkIdsByNetwork.get(validatedNetworkId)

    if (!jwkIdSet) {
      return err({
        code: "INVALID_INPUT",
        message: `Network storage not initialized for networkId: ${networkId}`,
      })
    }

    // Check if this JWK ID already exists in the set
    const existingJwkId = Array.from(jwkIdSet).find((item) => item.id === validatedJwkId)

    const newJwkId: JwkId = {
      id: validatedJwkId,
      lastUpdated: Date.now(),
    }

    if (existingJwkId) {
      // Update timestamp for existing JWK ID
      jwkIdSet.delete(existingJwkId)
    }

    jwkIdSet.add(newJwkId)

    const saveResult = this.saveToDisk()
    if (saveResult.isErr()) {
      return err(saveResult.error)
    }

    return ok(newJwkId)
  }

  static removeJwkId(jwkId: string, networkId: string): Result<void, RegistryStoreError> {
    const validationResult = this.validateHexStrings([jwkId, networkId])
    if (validationResult.isErr()) return err(validationResult.error)

    const [validatedJwkId, validatedNetworkId] = validationResult.value

    this.initializeNetworkStorage(networkId)
    const jwkIdSet = this.jwkIdsByNetwork.get(validatedNetworkId)

    if (!jwkIdSet) {
      return err({
        code: "INVALID_INPUT",
        message: `Network storage not initialized for networkId: ${validatedNetworkId}`,
      })
    }

    // Find the JwkId object with matching id
    const jwkIdToRemove = Array.from(jwkIdSet).find((item) => item.id === validatedJwkId)

    if (!jwkIdToRemove) {
      // Not an error - JWK ID doesn't exist, nothing to remove
      return ok(undefined)
    }

    jwkIdSet.delete(jwkIdToRemove)

    const saveResult = this.saveToDisk()
    if (saveResult.isErr()) {
      return err(saveResult.error)
    }

    return ok(undefined)
  }

  static getJwkIds(networkId: string): JwkId[] {
    this.initializeNetworkStorage(networkId)
    return Array.from(this.jwkIdsByNetwork.get(networkId)!)
  }

  static addSubHashMapping(
    emailHash: string,
    subHash: string,
    networkId: string,
  ): Result<SubHashMapping, RegistryStoreError> {
    // Initialize network storage
    this.initializeNetworkStorage(networkId)

    // Validate inputs - strict format enforcement
    const validationResult = this.validateHexStrings([emailHash, subHash, networkId])
    if (validationResult.isErr()) return err(validationResult.error)

    const [validatedEmailHash, validatedSubHash, validatedNetworkId] = validationResult.value

    logger.log(`Adding subHash mapping to store for network ${validatedNetworkId.slice(0, 8)}:`, {
      emailHash: validatedEmailHash,
      subHash: validatedSubHash,
      networkId: validatedNetworkId,
    })

    const networkMappings = this.subHashMappingsByNetwork.get(validatedNetworkId)
    if (!networkMappings) {
      return err({
        code: "INVALID_INPUT",
        message: `Network storage not initialized for networkId: ${validatedNetworkId}`,
      })
    }

    const existingMapping = networkMappings.get(validatedEmailHash)
    if (existingMapping) {
      logger.log("Updating existing mapping:", {
        oldSubHash: existingMapping.subHash,
        newSubHash: validatedSubHash,
      })
    }

    const newMapping: SubHashMapping = {
      emailHash: validatedEmailHash,
      subHash: validatedSubHash,
      timestamp: Date.now(),
    }

    networkMappings.set(validatedEmailHash, newMapping)
    logger.log(`Current store size for network ${validatedNetworkId.slice(0, 8)}:`, networkMappings.size)

    // Save to disk and propagate any errors
    const saveResult = this.saveToDisk()
    if (saveResult.isErr()) {
      return err(saveResult.error)
    }

    return ok(newMapping)
  }

  static getSubHashMapping(
    emailHash: string,
    networkId: string,
  ): Result<SubHashMapping, RegistryStoreError> {
    this.initializeNetworkStorage(networkId)

    // Validate inputs
    const validationResult = this.validateHexStrings([emailHash, networkId])
    if (validationResult.isErr()) return err(validationResult.error)

    const [validatedEmailHash, validatedNetworkId] = validationResult.value

    logger.log(
      `Looking up subHash mapping for emailHash on network ${validatedNetworkId.slice(0, 8)}:`,
      validatedEmailHash,
    )

    const networkMappings = this.subHashMappingsByNetwork.get(validatedNetworkId)
    if (!networkMappings) {
      return err({
        code: "INVALID_INPUT",
        message: `Network storage not initialized for networkId: ${validatedNetworkId}`,
      })
    }

    const mapping = networkMappings.get(validatedEmailHash)
    if (mapping) {
      logger.log("Found mapping:", mapping)
      return ok(mapping)
    } else {
      logger.log(
        `No mapping found for emailHash on network ${validatedNetworkId.slice(0, 8)}:`,
        validatedEmailHash,
      )
      return err({
        code: "NOT_FOUND",
        message: `No mapping found for emailHash: ${validatedEmailHash}`,
      })
    }
  }

  static hasEmailHash(
    emailHash: string,
    networkId: string,
  ): Result<boolean, RegistryStoreError> {
    this.initializeNetworkStorage(networkId)

    // Validate inputs
    const validationResult = this.validateHexStrings([emailHash, networkId])
    if (validationResult.isErr()) return err(validationResult.error)

    const [validatedEmailHash, validatedNetworkId] = validationResult.value

    logger.log(
      `Checking if emailHash exists on network ${validatedNetworkId.slice(0, 8)}:`,
      validatedEmailHash,
    )

    const networkMappings = this.subHashMappingsByNetwork.get(validatedNetworkId)
    if (!networkMappings) {
      return err({
        code: "INVALID_INPUT",
        message: `Network storage not initialized for networkId: ${validatedNetworkId}`,
      })
    }

    const exists = networkMappings.has(validatedEmailHash)
    logger.log(
      `EmailHash ${validatedEmailHash} ${
        exists ? "exists" : "does not exist"
      } on network ${validatedNetworkId.slice(0, 8)}`,
    )
    return ok(exists)
  }
}

interface SubHashMapping {
  emailHash: string
  subHash: string
  timestamp: number
}

export default RegistryStore
