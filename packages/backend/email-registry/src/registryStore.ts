// Store by network ID to support multiple sandboxes/networks

import * as fs from "fs"
import * as path from "path"
import { logger } from "./utils/logger"

type JwkId = {
  id: `0x${string}`
  lastUpdated: number
}

class RegistryStore {
  // Maps for each network ID
  private static jwkIdsByNetwork: Map<string, Set<JwkId>> = new Map()
  private static subHashMappingsByNetwork: Map<string, Map<string, SubHashMapping>> = new Map()
  private static dataDir = path.join(process.cwd(), "data")
  private static initialized = false

  private static saveToDisk() {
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

  // Helper function to ensure consistent 0x hex string format
  private static normalizeToHexString(value: string | number | bigint): string {
    // If it's a number or bigint, convert to hex
    if (typeof value === "number" || typeof value === "bigint") {
      return "0x" + BigInt(value).toString(16)
    }
    // If it's a string, ensure it has 0x prefix
    const hexString = value.toLowerCase()
    return hexString.startsWith("0x") ? hexString : `0x${hexString}`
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

  static addJwkId(jwkId: `0x${string}`, networkId: string) {
    this.initializeNetworkStorage(networkId)
    const jwkIdSet = this.jwkIdsByNetwork.get(networkId)!

    // Check if this JWK ID already exists in the set
    const existingJwkId = Array.from(jwkIdSet).find((item) => item.id === jwkId)

    if (existingJwkId) {
      // Update timestamp for existing JWK ID
      jwkIdSet.delete(existingJwkId)
      jwkIdSet.add({
        id: jwkId,
        lastUpdated: Date.now(),
      })
    } else {
      // Add new JWK ID
      jwkIdSet.add({
        id: jwkId,
        lastUpdated: Date.now(),
      })
    }

    this.saveToDisk()
  }

  static removeJwkId(jwkId: `0x${string}`, networkId: string) {
    this.initializeNetworkStorage(networkId)
    const jwkIdSet = this.jwkIdsByNetwork.get(networkId)!
    // Find the JwkId object with matching id
    const jwkIdToRemove = Array.from(jwkIdSet).find((item) => item.id === jwkId)

    if (jwkIdToRemove) {
      jwkIdSet.delete(jwkIdToRemove)
      this.saveToDisk()
    }
  }

  static getJwkIds(networkId: string): JwkId[] {
    this.initializeNetworkStorage(networkId)
    return Array.from(this.jwkIdsByNetwork.get(networkId)!)
  }

  static addSubHashMapping(
    emailHash: string | number | bigint,
    subHash: string | number | bigint,
    networkId: string,
  ) {
    this.initializeNetworkStorage(networkId)
    const normalizedEmailHash = this.normalizeToHexString(emailHash)
    const normalizedSubHash = this.normalizeToHexString(subHash)

    logger.log(`Adding subHash mapping to store for network ${networkId.slice(0, 8)}:`, {
      emailHash: normalizedEmailHash,
      subHash: normalizedSubHash,
    })

    const networkMappings = this.subHashMappingsByNetwork.get(networkId)!
    const existingMapping = networkMappings.get(normalizedEmailHash)
    if (existingMapping) {
      logger.log("Updating existing mapping:", {
        oldSubHash: existingMapping.subHash,
        newSubHash: normalizedSubHash,
      })
    }

    networkMappings.set(normalizedEmailHash, {
      emailHash: normalizedEmailHash,
      subHash: normalizedSubHash,
      timestamp: Date.now(),
    })
    logger.log(`Current store size for network ${networkId.slice(0, 8)}:`, networkMappings.size)

    this.saveToDisk()
  }

  static getSubHashMapping(
    emailHash: string | number | bigint,
    networkId: string,
  ): SubHashMapping | undefined {
    this.initializeNetworkStorage(networkId)
    const normalizedEmailHash = this.normalizeToHexString(emailHash)
    logger.log(
      `Looking up subHash mapping for emailHash on network ${networkId.slice(0, 8)}:`,
      normalizedEmailHash,
    )

    const networkMappings = this.subHashMappingsByNetwork.get(networkId)!
    const mapping = networkMappings.get(normalizedEmailHash)
    if (mapping) {
      logger.log("Found mapping:", mapping)
    } else {
      logger.log(
        `No mapping found for emailHash on network ${networkId.slice(0, 8)}:`,
        normalizedEmailHash,
      )
    }
    return mapping
  }

  static hasEmailHash(emailHash: string | number | bigint, networkId: string): boolean {
    this.initializeNetworkStorage(networkId)
    const normalizedEmailHash = this.normalizeToHexString(emailHash)
    logger.log(
      `Checking if emailHash exists on network ${networkId.slice(0, 8)}:`,
      normalizedEmailHash,
    )

    const networkMappings = this.subHashMappingsByNetwork.get(networkId)!
    const exists = networkMappings.has(normalizedEmailHash)
    logger.log(
      `EmailHash ${normalizedEmailHash} ${
        exists ? "exists" : "does not exist"
      } on network ${networkId.slice(0, 8)}`,
    )
    return exists
  }
}

interface SubHashMapping {
  emailHash: string
  subHash: string
  timestamp: number
}

export default RegistryStore
