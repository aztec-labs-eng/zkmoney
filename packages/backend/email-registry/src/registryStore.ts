// Store by network ID to support multiple sandboxes/networks

import * as fs from "fs"
import * as path from "path"

type JwkId = {
  id: `0x${string}`
  lastUpdated: number
}

interface SubHashMapping {
  emailHash: string
  subHash: string
  timestamp: number
}

interface InitHashMapping {
  subHash: string
  initHash: string
  timestamp: number
}

class RegistryStore {
  // Maps for each network ID
  private static jwkIdsByNetwork: Map<string, Set<JwkId>> = new Map()
  private static subHashMappingsByNetwork: Map<string, Map<string, SubHashMapping>> = new Map()
  private static initHashMappingsByNetwork: Map<string, Map<string, InitHashMapping>> = new Map()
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

    // Save InitHash Mappings
    const initHashMappingsByNetworkData: Record<string, Record<string, InitHashMapping>> = {}
    for (const [networkId, mappings] of this.initHashMappingsByNetwork.entries()) {
      initHashMappingsByNetworkData[networkId] = Object.fromEntries(mappings)
    }
    fs.writeFileSync(
      path.join(this.dataDir, "initHashMappingsByNetwork.json"),
      JSON.stringify(initHashMappingsByNetworkData, null, 2),
    )

    console.log("Registry data saved to disk")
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

      // Load InitHash Mappings
      const initHashPath = path.join(this.dataDir, "initHashMappingsByNetwork.json")
      if (fs.existsSync(initHashPath)) {
        const initHashMappingsData = JSON.parse(fs.readFileSync(initHashPath, "utf8"))
        for (const [networkId, mappings] of Object.entries(initHashMappingsData)) {
          const mappingsMap = new Map<string, InitHashMapping>()
          Object.entries(mappings as Record<string, unknown>).forEach(([subHash, mapping]) => {
            mappingsMap.set(subHash, mapping as InitHashMapping)
          })
          this.initHashMappingsByNetwork.set(networkId, mappingsMap)
        }
      }

      console.log("Registry data loaded from disk")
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

    if (!this.initHashMappingsByNetwork.has(networkId)) {
      this.initHashMappingsByNetwork.set(networkId, new Map())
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
    
    console.log(`Adding subHash mapping to store for network ${networkId.slice(0, 8)}:`, {
      emailHash: normalizedEmailHash,
      subHash: normalizedSubHash,
    })

    const networkMappings = this.subHashMappingsByNetwork.get(networkId)!
    const existingMapping = networkMappings.get(normalizedEmailHash)
    if (existingMapping) {
      console.log("Updating existing mapping:", {
        oldSubHash: existingMapping.subHash,
        newSubHash: normalizedSubHash,
      })
    }

    networkMappings.set(normalizedEmailHash, {
      emailHash: normalizedEmailHash,
      subHash: normalizedSubHash,
      timestamp: Date.now(),
    })
    console.log(`Current store size for network ${networkId.slice(0, 8)}:`, networkMappings.size)

    this.saveToDisk()
  }

  static addInitHashMapping(
    subHash: string | number | bigint,
    initHash: string | number | bigint,
    networkId: string,
  ) {
    this.initializeNetworkStorage(networkId)
    const normalizedSubHash = this.normalizeToHexString(subHash)
    const normalizedInitHash = this.normalizeToHexString(initHash)
    
    console.log(`Adding initHash mapping to store for network ${networkId.slice(0, 8)}:`, {
      subHash: normalizedSubHash,
      initHash: normalizedInitHash,
    })

    const networkMappings = this.initHashMappingsByNetwork.get(networkId)!
    const existingMapping = networkMappings.get(normalizedSubHash)
    if (existingMapping) {
      console.log("Updating existing initHash mapping:", {
        subHash: normalizedSubHash,
        oldInitHash: existingMapping.initHash,
        newInitHash: normalizedInitHash,
      })
    }

    networkMappings.set(normalizedSubHash, {
      subHash: normalizedSubHash,
      initHash: normalizedInitHash,
      timestamp: Date.now(),
    })
    console.log(`Current initHash store size for network ${networkId.slice(0, 8)}:`, networkMappings.size)

    this.saveToDisk()
  }

  static getSubHashMapping(
    emailHash: string | number | bigint,
    networkId: string,
  ): SubHashMapping | undefined {
    this.initializeNetworkStorage(networkId)
    const normalizedEmailHash = this.normalizeToHexString(emailHash)
    console.log(
      `Looking up subHash mapping for emailHash on network ${networkId.slice(0, 8)}:`,
      normalizedEmailHash,
    )

    const networkMappings = this.subHashMappingsByNetwork.get(networkId)!
    const mapping = networkMappings.get(normalizedEmailHash)
    if (mapping) {
      console.log("Found mapping:", mapping)
    } else {
      console.log(
        `No mapping found for emailHash on network ${networkId.slice(0, 8)}:`,
        normalizedEmailHash,
      )
    }
    return mapping
  }

  static getInitHashMapping(
    subHash: string | number | bigint,
    networkId: string,
  ): InitHashMapping | undefined {
    this.initializeNetworkStorage(networkId)
    const normalizedSubHash = this.normalizeToHexString(subHash)
    console.log(
      `Looking up initHash mapping for subHash on network ${networkId.slice(0, 8)}:`,
      normalizedSubHash,
    )

    const networkMappings = this.initHashMappingsByNetwork.get(networkId)!
    const mapping = networkMappings.get(normalizedSubHash)
    if (mapping) {
      console.log("Found initHash mapping:", mapping)
    } else {
      console.log(
        `No initHash mapping found for subHash on network ${networkId.slice(0, 8)}:`,
        normalizedSubHash,
      )
    }
    return mapping
  }
}

export default RegistryStore
