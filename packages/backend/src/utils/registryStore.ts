// TOODO: store this class in map of sandbox id -> registry store

class RegistryStore {
  private static contractAddress: string | null = null
  private static jwkIds: Set<`0x${string}`> = new Set()
  private static subHashMappings: Map<string, SubHashMapping> = new Map()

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

  static setAddress(address: string) {
    this.contractAddress = address
  }

  static getAddress(): string | null {
    return this.contractAddress
  }

  static addJwkId(jwkId: `0x${string}`) {
    this.jwkIds.add(jwkId)
  }

  static getJwkIds(): `0x${string}`[] {
    return Array.from(this.jwkIds)
  }

  static removeJwkId(jwkId: `0x${string}`) {
    this.jwkIds.delete(jwkId)
  }

  static addSubHashMapping(emailHash: string | number | bigint, subHash: string | number | bigint) {
    const normalizedEmailHash = this.normalizeToHexString(emailHash)
    const normalizedSubHash = this.normalizeToHexString(subHash)

    console.log("Adding subHash mapping to store:", {
      emailHash: normalizedEmailHash,
      subHash: normalizedSubHash,
    })

    const existingMapping = this.subHashMappings.get(normalizedEmailHash)
    if (existingMapping) {
      console.log("Updating existing mapping:", {
        oldSubHash: existingMapping.subHash,
        newSubHash: normalizedSubHash,
      })
    }

    this.subHashMappings.set(normalizedEmailHash, {
      emailHash: normalizedEmailHash,
      subHash: normalizedSubHash,
      timestamp: Date.now(),
    })
    console.log("Current store size:", this.subHashMappings.size)
  }

  static getSubHashMapping(emailHash: string | number | bigint): SubHashMapping | undefined {
    const normalizedEmailHash = this.normalizeToHexString(emailHash)
    console.log("Looking up subHash mapping for emailHash:", normalizedEmailHash)

    const mapping = this.subHashMappings.get(normalizedEmailHash)
    if (mapping) {
      console.log("Found mapping:", mapping)
    } else {
      console.log("No mapping found for emailHash:", normalizedEmailHash)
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
