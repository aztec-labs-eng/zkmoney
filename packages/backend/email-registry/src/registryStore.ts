// Store by network ID to support multiple sandboxes/networks

// todo:
// if its devnet network id, better to store it in json file instead of in memory
// so then we can avoid the risk of losing all the data after the server restarts / crashes

class RegistryStore {
  // Maps for each network ID
  private static jwkIdsByNetwork: Map<string, Set<`0x${string}`>> = new Map()
  private static subHashMappingsByNetwork: Map<string, Map<string, SubHashMapping>> = new Map()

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
    if (!this.jwkIdsByNetwork.has(networkId)) {
      this.jwkIdsByNetwork.set(networkId, new Set())
    }

    if (!this.subHashMappingsByNetwork.has(networkId)) {
      this.subHashMappingsByNetwork.set(networkId, new Map())
    }
  }

  static addJwkId(jwkId: `0x${string}`, networkId: string) {
    this.initializeNetworkStorage(networkId)
    this.jwkIdsByNetwork.get(networkId)!.add(jwkId)
  }

  static getJwkIds(networkId: string): `0x${string}`[] {
    this.initializeNetworkStorage(networkId)
    return Array.from(this.jwkIdsByNetwork.get(networkId)!)
  }

  static removeJwkId(jwkId: `0x${string}`, networkId: string) {
    this.initializeNetworkStorage(networkId)
    this.jwkIdsByNetwork.get(networkId)!.delete(jwkId)
  }

  static addSubHashMapping(
    emailHash: string | number | bigint,
    subHash: string | number | bigint,
    networkId: string,
  ) {
    this.initializeNetworkStorage(networkId)
    const normalizedEmailHash = this.normalizeToHexString(emailHash)
    const normalizedSubHash = this.normalizeToHexString(subHash)

    console.log(`Adding subHash mapping to store for network ${networkId}:`, {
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
    console.log(`Current store size for network ${networkId}:`, networkMappings.size)
  }

  static getSubHashMapping(
    emailHash: string | number | bigint,
    networkId: string,
  ): SubHashMapping | undefined {
    this.initializeNetworkStorage(networkId)
    const normalizedEmailHash = this.normalizeToHexString(emailHash)
    console.log(
      `Looking up subHash mapping for emailHash on network ${networkId}:`,
      normalizedEmailHash,
    )

    const networkMappings = this.subHashMappingsByNetwork.get(networkId)!
    const mapping = networkMappings.get(normalizedEmailHash)
    if (mapping) {
      console.log("Found mapping:", mapping)
    } else {
      console.log(`No mapping found for emailHash on network ${networkId}:`, normalizedEmailHash)
    }
    return mapping
  }
}

interface SubHashMapping {
  emailHash: string
  subHash: string
  timestamp: number
}

export default RegistryStore
