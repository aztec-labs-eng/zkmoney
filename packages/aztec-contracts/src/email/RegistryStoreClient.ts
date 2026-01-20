type JwkId = {
  id: `0x${string}`
  lastUpdated: number
}
export class EmailRegistryStoreClient {
  private backendUrl: string
  private networkId: string

  constructor(backendUrl: string, networkId: string) {
    this.backendUrl = backendUrl + "/api"
    this.networkId = networkId
  }

  async sendSubHashToBackend(emailHash: string | bigint, subHash: string | bigint) {
    try {
      // Convert to hex strings if they are BigInts, needed for the backend
      const emailHashHex = this.normalizeHashToHex(emailHash)
      const subHashHex = this.normalizeHashToHex(subHash)

      const response = await fetch(`${this.backendUrl}/email-registry/store-mapping`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          emailHash: emailHashHex,
          subHash: subHashHex,
          networkId: this.networkId,
        }),
      })

      if (!response.ok) {
        throw new Error("Failed to store mapping in backend")
      }
    } catch (error) {
      console.error("Failed to store mapping in backend:", error)
      throw error
    }
  }

  async getSubHashFromBackend(emailHash: bigint | string): Promise<string> {
    try {
      // Convert emailHash to 0x-prefixed hex string
      const emailHashHex = this.normalizeHashToHex(emailHash)

      console.log("Looking up subHash for emailHash:", emailHashHex)

      const response = await fetch(
        `${this.backendUrl}/email-registry/get-sub-hash/${emailHashHex}/${this.networkId}`,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
          },
        },
      )

      if (!response.ok) {
        throw new Error("Failed to retrieve subHash")
      }

      const data = await response.json()
      return data.subHash
    } catch (error) {
      console.error("Failed to retrieve subHash:", error)
      throw error
    }
  }

  async checkEmailHashExists(emailHash: bigint | string): Promise<boolean> {
    try {
      // Convert emailHash to 0x-prefixed hex string
      const emailHashHex = this.normalizeHashToHex(emailHash)

      console.log("Checking if emailHash exists:", emailHashHex)

      const response = await fetch(
        `${this.backendUrl}/email-registry/check-email-hash/${emailHashHex}/${this.networkId}`,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
          },
        },
      )

      if (!response.ok) {
        throw new Error("Failed to check emailHash existence")
      }

      const data = await response.json()
      return data.exists
    } catch (error) {
      console.error("Failed to check emailHash existence:", error)
      throw error
    }
  }

  async getJwksFromBackend(): Promise<JwkId[]> {
    const response = await fetch(`${this.backendUrl}/google/get-jwk/${this.networkId}`, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
    })

    if (!response.ok) {
      throw new Error("Failed to retrieve jwkId")
    }

    const data = await response.json()
    return data.jwkIds
  }

  async addJwtToBackend(jwkId: string) {
    const response = await fetch(`${this.backendUrl}/google/add-jwk`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jwkId, networkId: this.networkId }),
    })
    if (!response.ok) {
      throw new Error("Failed to add jwkId")
    }
  }

  async removeJwtFromBackend(jwkId: string) {
    const response = await fetch(`${this.backendUrl}/google/remove-jwk`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jwkId, networkId: this.networkId }),
    })
    if (!response.ok) {
      throw new Error("Failed to remove jwkId")
    }
  }

  /**
   * Normalizes a hash value to a 32-byte hex string (66 characters: 0x + 64 hex chars).
   * Ensures consistent formatting for backend API validation.
   *
   * @param hash - The hash value as a bigint or hex string
   * @returns Normalized hex string with 0x prefix and exactly 64 hex characters
   */
  private normalizeHashToHex(hash: string | bigint): string {
    if (typeof hash === "bigint") {
      return "0x" + hash.toString(16).padStart(64, "0")
    }
    // If it's already a string, ensure it's properly formatted
    const normalized = hash.toLowerCase().startsWith("0x")
      ? hash.toLowerCase()
      : "0x" + hash.toLowerCase()
    // Remove 0x, pad, then add it back to ensure 64 hex chars
    const hexPart = normalized.slice(2)
    return "0x" + hexPart.padStart(64, "0")
}
}
