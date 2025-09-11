/**
 * BB Server Client Configuration
 * 
 * This module provides a centralized BB server client that replaces BarretenbergSync
 * for all cryptographic operations in the foundation library.
 */

import { Buffer } from 'buffer';

// // @ts-ignore - bb-server import will be resolved at runtime
// import { createBBServerClient, type BBServerClient } from '../../../backend/bb-server/src/index.ts';

/**
 * BB Server Client
 *
 * A client library for communicating with the bb-server from the forked foundation library.
 * This replaces direct BarretenbergSync calls with HTTP requests.
 */

export interface BBServerConfig {
  baseUrl: string
  timeout?: number
}

export class BBServerClient {
  private baseUrl: string
  private timeout: number

  constructor(config: BBServerConfig) {
    console.log("BBServerClient constructor", config)
    this.baseUrl = config.baseUrl.replace(/\/$/, "") // Remove trailing slash
    this.timeout = config.timeout || 30000 // 30 second default timeout
  }

  private async request<T = any>(endpoint: string, data?: any): Promise<T> {
    const url = `${this.baseUrl}${endpoint}`
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), this.timeout)

    try {
      const response = await fetch(url, {
        method: data ? "POST" : "GET",
        headers: {
          "Content-Type": "application/json",
        },
        body: data ? JSON.stringify(data) : undefined,
        signal: controller.signal,
      })

      clearTimeout(timeoutId)

      if (!response.ok) {
        const error = await response.json().catch(() => ({ error: "Unknown error" }))
        throw new Error(`BB Server error: ${error.error || response.statusText}`)
      }

      return await response.json()
    } catch (error) {
      clearTimeout(timeoutId)
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error("BB Server request timeout")
      }
      throw error
    }
  }

  // Utility methods for hex conversion
  private bufferToHex(buffer: Buffer | Uint8Array): string {
    return "0x" + Buffer.from(buffer).toString("hex")
  }

  private hexToBuffer(hex: string): Buffer {
    return Buffer.from(hex.replace("0x", ""), "hex")
  }

  // Health check
  async health(): Promise<{ status: string; timestamp: string }> {
    return this.request("/health")
  }

  // AES128 methods
  async aesEncryptBufferCbc(
    data: Uint8Array,
    iv: Uint8Array,
    key: Uint8Array,
    length?: number,
  ): Promise<Buffer> {
    const response = await this.request("/aes128/encrypt", {
      data: this.bufferToHex(data),
      iv: this.bufferToHex(iv),
      key: this.bufferToHex(key),
      length,
    })
    return this.hexToBuffer(response.result)
  }

  async aesDecryptBufferCbc(
    data: Uint8Array,
    iv: Uint8Array,
    key: Uint8Array,
    length?: number,
  ): Promise<Buffer> {
    const response = await this.request("/aes128/decrypt", {
      data: this.bufferToHex(data),
      iv: this.bufferToHex(iv),
      key: this.bufferToHex(key),
      length,
    })
    return this.hexToBuffer(response.result)
  }

  // ECDSA methods
  async ecdsaComputePublicKey(
    privateKey: Buffer,
    curve: "secp256k1" | "secp256r1" = "secp256k1",
  ): Promise<Buffer> {
    const response = await this.request("/ecdsa/computePublicKey", {
      privateKey: this.bufferToHex(privateKey),
      curve,
    })
    return this.hexToBuffer(response.result)
  }

  async ecdsaConstructSignature(
    message: Uint8Array,
    privateKey: Buffer,
    curve: "secp256k1" | "secp256r1" = "secp256k1",
  ): Promise<{ r: Buffer; s: Buffer; v: Buffer }> {
    const response = await this.request("/ecdsa/constructSignature", {
      message: this.bufferToHex(message),
      privateKey: this.bufferToHex(privateKey),
      curve,
    })
    return {
      r: this.hexToBuffer(response.r),
      s: this.hexToBuffer(response.s),
      v: this.hexToBuffer(response.v),
    }
  }

  async ecdsaRecoverPublicKey(
    message: Uint8Array,
    r: Buffer,
    s: Buffer,
    v: Buffer,
    curve: "secp256k1" | "secp256r1" = "secp256k1",
  ): Promise<Buffer> {
    const response = await this.request("/ecdsa/recoverPublicKey", {
      message: this.bufferToHex(message),
      r: this.bufferToHex(r),
      s: this.bufferToHex(s),
      v: this.bufferToHex(v),
      curve,
    })
    return this.hexToBuffer(response.result)
  }

  async ecdsaVerifySignature(
    message: Uint8Array,
    publicKey: Buffer,
    r: Buffer,
    s: Buffer,
    v: Buffer,
    curve: "secp256k1" | "secp256r1" = "secp256k1",
  ): Promise<boolean> {
    const response = await this.request("/ecdsa/verifySignature", {
      message: this.bufferToHex(message),
      publicKey: this.bufferToHex(publicKey),
      r: this.bufferToHex(r),
      s: this.bufferToHex(s),
      v: this.bufferToHex(v),
      curve,
    })
    return response.result
  }

  // Grumpkin methods
  async eccGrumpkinMul(point: Buffer, scalar: Buffer): Promise<Buffer> {
    const response = await this.request("/grumpkin/mul", {
      point: this.bufferToHex(point),
      scalar: this.bufferToHex(scalar),
    })
    return this.hexToBuffer(response.result)
  }

  async eccGrumpkinAdd(pointA: Buffer, pointB: Buffer): Promise<Buffer> {
    const response = await this.request("/grumpkin/add", {
      pointA: this.bufferToHex(pointA),
      pointB: this.bufferToHex(pointB),
    })
    return this.hexToBuffer(response.result)
  }

  async eccGrumpkinBatchMul(points: Buffer[], scalar: Buffer): Promise<Buffer[]> {
    const response = await this.request("/grumpkin/batchMul", {
      points: points.map((p) => this.bufferToHex(p)),
      scalar: this.bufferToHex(scalar),
    })
    return response.result.map((hex: string) => this.hexToBuffer(hex))
  }

  async eccGrumpkinGetRandomScalarModCircuitModulus(): Promise<Buffer> {
    const response = await this.request("/grumpkin/getRandomScalar")
    return this.hexToBuffer(response.result)
  }

  async eccGrumpkinReduce512BufferModCircuitModulus(buffer: Buffer): Promise<Buffer> {
    const response = await this.request("/grumpkin/reduce512Buffer", {
      buffer: this.bufferToHex(buffer),
    })
    return this.hexToBuffer(response.result)
  }

  // Schnorr methods
  async schnorrComputePublicKey(privateKey: Buffer): Promise<Buffer> {
    const response = await this.request("/schnorr/computePublicKey", {
      privateKey: this.bufferToHex(privateKey),
    })
    return this.hexToBuffer(response.result)
  }

  async schnorrConstructSignature(
    message: Uint8Array,
    privateKey: Buffer,
  ): Promise<{ s: Buffer; e: Buffer }> {
    const response = await this.request("/schnorr/constructSignature", {
      message: this.bufferToHex(message),
      privateKey: this.bufferToHex(privateKey),
    })
    return {
      s: this.hexToBuffer(response.s),
      e: this.hexToBuffer(response.e),
    }
  }

  async schnorrVerifySignature(
    message: Uint8Array,
    publicKey: Buffer,
    s: Buffer,
    e: Buffer,
  ): Promise<boolean> {
    const response = await this.request("/schnorr/verifySignature", {
      message: this.bufferToHex(message),
      publicKey: this.bufferToHex(publicKey),
      s: this.bufferToHex(s),
      e: this.bufferToHex(e),
    })
    return response.result
  }

  // Secp256k1 methods
  async eccSecp256k1Mul(point: Uint8Array, scalar: Uint8Array): Promise<Buffer> {
    const response = await this.request("/secp256k1/mul", {
      point: this.bufferToHex(point),
      scalar: this.bufferToHex(scalar),
    })
    return this.hexToBuffer(response.result)
  }

  async eccSecp256k1GetRandomScalarModCircuitModulus(): Promise<Buffer> {
    const response = await this.request("/secp256k1/getRandomScalar")
    return this.hexToBuffer(response.result)
  }

  async eccSecp256k1Reduce512BufferModCircuitModulus(buffer: Buffer): Promise<Buffer> {
    const response = await this.request("/secp256k1/reduce512Buffer", {
      buffer: this.bufferToHex(buffer),
    })
    return this.hexToBuffer(response.result)
  }

  // BN254 methods
  async bn254FrSqrt(field: Buffer): Promise<Buffer | null> {
    const response = await this.request("/bn254/sqrt", {
      field: this.bufferToHex(field),
    })
    return response.success ? this.hexToBuffer(response.result) : null
  }

  // ACIR methods
  async acirVkAsFieldsMegaHonk(input: Buffer): Promise<Buffer[]> {
    const response = await this.request("/acir/vkAsFieldsMegaHonk", {
      input: this.bufferToHex(input),
    })
    return response.result.map((hex: string) => this.hexToBuffer(hex))
  }

  // Pedersen methods
  async pedersenCommit(input: Buffer[], offset = 0): Promise<{ x: Buffer; y: Buffer }> {
    const response = await this.request("/pedersen/commit", {
      input: input.map((buf) => this.bufferToHex(buf)),
      offset,
    })
    return {
      x: this.hexToBuffer(response.x),
      y: this.hexToBuffer(response.y),
    }
  }

  async pedersenHash(input: Buffer[], index = 0): Promise<Buffer> {
    const response = await this.request("/pedersen/hash", {
      input: input.map((buf) => this.bufferToHex(buf)),
      index,
    })
    return this.hexToBuffer(response.result)
  }

  async pedersenHashBuffer(input: Buffer, index = 0): Promise<Buffer> {
    const response = await this.request("/pedersen/hashBuffer", {
      input: this.bufferToHex(input),
      index,
    })
    return this.hexToBuffer(response.result)
  }

  // Poseidon2 methods
  async poseidon2Hash(input: Buffer[]): Promise<Buffer> {
    const response = await this.request("/poseidon2/hash", {
      input: input.map((buf) => this.bufferToHex(buf)),
    })
    return this.hexToBuffer(response.result)
  }

  async poseidon2HashWithSeparator(input: Buffer[], separator: number): Promise<Buffer> {
    const response = await this.request("/poseidon2/hashWithSeparator", {
      input: input.map((buf) => this.bufferToHex(buf)),
      separator,
    })
    return this.hexToBuffer(response.result)
  }

  async poseidon2HashAccumulate(input: Buffer[]): Promise<Buffer> {
    const response = await this.request("/poseidon2/hashAccumulate", {
      input: input.map((buf) => this.bufferToHex(buf)),
    })
    return this.hexToBuffer(response.result)
  }

  async poseidon2Permutation(input: Buffer[]): Promise<Buffer[]> {
    const response = await this.request("/poseidon2/permutation", {
      input: input.map((buf) => this.bufferToHex(buf)),
    })
    return response.result.map((hex: string) => this.hexToBuffer(hex))
  }

  async poseidon2HashBytes(input: Buffer): Promise<Buffer> {
    const response = await this.request("/poseidon2/hashBytes", {
      input: this.bufferToHex(input),
    })
    return this.hexToBuffer(response.result)
  }

  // Random bytes
  async randomBytes(length: number): Promise<Buffer> {
    const response = await this.request("/randomBytes", {
      length,
    })
    return this.hexToBuffer(response.result)
  }
}

// Export a default client instance
export const createBBServerClient = (config: BBServerConfig) => new BBServerClient(config)


// Global BB server client instance
let bbClient: any | null = null;

/**
 * Get or create the BB server client instance
 * @returns BB server client instance
 */
export function getBBClient(): any {
  if (!bbClient) {
    bbClient = createBBServerClient({
      baseUrl: (globalThis as any).process?.env?.BB_SERVER_URL || 'http://localhost:3001',
      timeout: 30000, // 30 second timeout
    });
  }
  return bbClient;
}

/**
 * Initialize the BB server client with custom configuration
 * @param baseUrl - BB server base URL
 * @param timeout - Request timeout in milliseconds
 */
export function initBBClient(baseUrl: string, timeout?: number): void {
  bbClient = createBBServerClient({
    baseUrl,
    timeout: timeout || 30000,
  });
}

/**
 * Reset the BB server client (mainly for testing)
 */
export function resetBBClient(): void {
  bbClient = null;
} 