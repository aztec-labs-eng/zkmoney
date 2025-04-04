import { Fr } from "@aztec/aztec.js";

type JwkId = {
  id: `0x${string}`
  lastUpdated: number
}

type SubHashResponse = {
  subHash: string;
}

type InitHashResponse = {
  initHash: string;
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
      // Convert to hex strings if they are BigInts
      const emailHashHex = typeof emailHash === "bigint" ? "0x" + emailHash.toString(16) : emailHash
      const subHashHex = typeof subHash === "bigint" ? "0x" + subHash.toString(16) : subHash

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
        throw new Error("Failed to store email-to-subhash mapping in backend")
      }
    } catch (error) {
      console.error("Failed to store email-to-subhash mapping in backend:", error)
      throw error
    }
  }

  async sendInitHashToBackend(subHash: bigint | Fr, initHash: string | bigint) {
    try {
      // Convert to hex strings if they are BigInts
      const subHashHex = typeof subHash === "bigint" ? "0x" + subHash.toString(16) : subHash
      const initHashHex = typeof initHash === "bigint" ? "0x" + initHash.toString(16) : initHash

      const response = await fetch(`${this.backendUrl}/email-registry/store-init-hash`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          subHash: subHashHex,
          initHash: initHashHex,
          networkId: this.networkId,
        }),
      })

      if (!response.ok) {
        throw new Error("Failed to store subhash-to-inithash mapping in backend")
      }
    } catch (error) {
      console.error("Failed to store subhash-to-inithash mapping in backend:", error)
      throw error
    }
  }

  async getSubHashFromBackend(emailHash: bigint | string): Promise<string> {
    try {
      // Convert emailHash to 0x-prefixed hex string
      const emailHashHex =
        typeof emailHash === "bigint"
          ? "0x" + emailHash.toString(16)
          : emailHash.toString().toLowerCase().startsWith("0x")
          ? emailHash.toString().toLowerCase()
          : "0x" + emailHash.toString().toLowerCase()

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

  async getInitHashFromBackend(subHash: bigint | Fr): Promise<string | undefined> {
    try {
      // Convert subHash to 0x-prefixed hex string
      const subHashHex =
        typeof subHash === "bigint"
          ? "0x" + subHash.toString(16)
          : subHash.toString().toLowerCase().startsWith("0x")
          ? subHash.toString().toLowerCase()
          : "0x" + subHash.toString().toLowerCase()

      console.log("Looking up initHash for subHash:", subHashHex)

      const response = await fetch(
        `${this.backendUrl}/email-registry/get-init-hash/${subHashHex}/${this.networkId}`,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
          },
        },
      )

      if (!response.ok) {
        if (response.status === 404) {
          // No initialization hash found is a valid case
          return undefined;
        }
        throw new Error("Failed to retrieve initHash")
      }

      const data = await response.json()
      return data.initHash
    } catch (error) {
      console.error("Failed to retrieve initHash:", error)
      // Return undefined instead of throwing for this case
      return undefined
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
}
