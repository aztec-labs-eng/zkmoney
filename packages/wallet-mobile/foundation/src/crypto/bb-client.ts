/**
 * BB Server Client Configuration
 * 
 * This module provides a centralized BB server client that replaces BarretenbergSync
 * for all cryptographic operations in the foundation library.
 */

import { Buffer } from 'buffer';

export interface BBServerConfig {
  baseUrl: string
  timeout?: number
  maxRetries?: number
  retryDelay?: number
}

export class BBServerClient {
  private baseUrl: string
  private timeout: number
  private maxRetries: number
  private retryDelay: number
  private requestQueue: Promise<any> = Promise.resolve()
  private lastRequestTime = 0
  private minRequestInterval = 50 // Minimum 50ms between requests to avoid overwhelming the server
  private cache = new Map<string, { result: any; timestamp: number }>()
  private cacheTimeout = 60000 // 1 minute cache timeout

  constructor(config: BBServerConfig) {
    console.log("BBServerClient constructor", config)
    this.baseUrl = config.baseUrl.replace(/\/$/, "") // Remove trailing slash
    this.timeout = config.timeout || 30000 // 30 second default timeout
    this.maxRetries = config.maxRetries || 5 // Default 5 retries
    this.retryDelay = config.retryDelay || 1000 // Default 1 second delay between retries
  }

  private async sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms))
  }

  private getCacheKey(endpoint: string, data?: any): string {
    return `${endpoint}:${JSON.stringify(data || {})}`
  }

  private isCacheable(endpoint: string): boolean {
    // Cache deterministic operations that don't change
    const cacheableEndpoints = [
      '/health',
      '/grumpkin/getRandomScalar', // These can be cached briefly
      '/secp256k1/getRandomScalar'
    ]
    return cacheableEndpoints.some(e => endpoint.startsWith(e))
  }

  private async throttledRequest<T = any>(endpoint: string, data?: any): Promise<T> {
    // Check cache first for cacheable requests
    if (this.isCacheable(endpoint)) {
      const cacheKey = this.getCacheKey(endpoint, data)
      const cached = this.cache.get(cacheKey)
      if (cached && Date.now() - cached.timestamp < this.cacheTimeout) {
        return cached.result
      }
    }

    // Queue requests to avoid overwhelming the server
    const currentRequest = this.requestQueue.then(async () => {
      // Ensure minimum time between requests
      const now = Date.now()
      const timeSinceLastRequest = now - this.lastRequestTime
      if (timeSinceLastRequest < this.minRequestInterval) {
        await this.sleep(this.minRequestInterval - timeSinceLastRequest)
      }
      this.lastRequestTime = Date.now()
      
      const result = await this.executeRequest<T>(endpoint, data)
      
      // Cache the result if it's cacheable
      if (this.isCacheable(endpoint)) {
        const cacheKey = this.getCacheKey(endpoint, data)
        this.cache.set(cacheKey, { result, timestamp: Date.now() })
      }
      
      return result
    })
    
    this.requestQueue = currentRequest.catch(() => {}) // Don't let errors break the queue
    return currentRequest
  }

  private async executeRequest<T = any>(endpoint: string, data?: any): Promise<T> {
    let lastError: Error | null = null
    
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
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
          
          // Handle rate limiting with exponential backoff
          if (response.status === 429) {
            const retryAfter = response.headers.get('retry-after')
            const delay = retryAfter ? parseInt(retryAfter) * 1000 : this.retryDelay * Math.pow(2, attempt)
            
            if (attempt < this.maxRetries) {
              console.warn(`BB Server rate limited, retrying in ${delay}ms (attempt ${attempt + 1}/${this.maxRetries + 1})`)
              await this.sleep(delay)
              continue
            }
          }
          
          // Handle server errors with retry
          if (response.status >= 500 && attempt < this.maxRetries) {
            const delay = this.retryDelay * Math.pow(2, attempt)
            console.warn(`BB Server error ${response.status}, retrying in ${delay}ms (attempt ${attempt + 1}/${this.maxRetries + 1})`)
            await this.sleep(delay)
            continue
          }
          
          throw new Error(`BB Server error: ${error.error || response.statusText}`)
        }

        return await response.json()
      } catch (error) {
        clearTimeout(timeoutId)
        lastError = error instanceof Error ? error : new Error(String(error))
        
        if (lastError.name === "AbortError") {
          if (attempt < this.maxRetries) {
            console.warn(`BB Server timeout, retrying (attempt ${attempt + 1}/${this.maxRetries + 1})`)
            continue
          }
          throw new Error("BB Server request timeout after retries")
        }
        
        // For network errors, retry with exponential backoff
        if (attempt < this.maxRetries) {
          const delay = this.retryDelay * Math.pow(2, attempt)
          console.warn(`BB Server network error, retrying in ${delay}ms (attempt ${attempt + 1}/${this.maxRetries + 1}):`, lastError.message)
          await this.sleep(delay)
          continue
        }
        
        throw lastError
      }
    }
    
    throw lastError || new Error("Maximum retries exceeded")
  }

  // Utility methods for hex conversion
  private bufferToHex(buffer: Buffer | Uint8Array): string {
    return "0x" + Buffer.from(buffer).toString("hex")
  }

  private hexToBuffer(hex: string): Buffer {
    return Buffer.from(hex.replace("0x", ""), "hex")
  }

  // Clear the request cache
  clearCache(): void {
    this.cache.clear()
  }

  // Get cache stats
  getCacheStats(): { size: number; keys: string[] } {
    return {
      size: this.cache.size,
      keys: Array.from(this.cache.keys())
    }
  }

  // Health check
  async health(): Promise<{ status: string; timestamp: string }> {
    return this.throttledRequest("/health")
  }

  // AES128 methods
  async aesEncryptBufferCbc(
    data: Uint8Array,
    iv: Uint8Array,
    key: Uint8Array,
    length?: number,
  ): Promise<Buffer> {
    const response = await this.throttledRequest("/aes128/encrypt", {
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
    const response = await this.throttledRequest("/aes128/decrypt", {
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
    const response = await this.throttledRequest("/ecdsa/computePublicKey", {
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
    const response = await this.throttledRequest("/ecdsa/constructSignature", {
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
    const response = await this.throttledRequest("/ecdsa/recoverPublicKey", {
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
    const response = await this.throttledRequest("/ecdsa/verifySignature", {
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
    const response = await this.throttledRequest("/grumpkin/mul", {
      point: this.bufferToHex(point),
      scalar: this.bufferToHex(scalar),
    })
    return this.hexToBuffer(response.result)
  }

  async eccGrumpkinAdd(pointA: Buffer, pointB: Buffer): Promise<Buffer> {
    const response = await this.throttledRequest("/grumpkin/add", {
      pointA: this.bufferToHex(pointA),
      pointB: this.bufferToHex(pointB),
    })
    return this.hexToBuffer(response.result)
  }

  async eccGrumpkinBatchMul(points: Buffer[], scalar: Buffer): Promise<Buffer[]> {
    const response = await this.throttledRequest("/grumpkin/batchMul", {
      points: points.map((p) => this.bufferToHex(p)),
      scalar: this.bufferToHex(scalar),
    })
    return response.result.map((hex: string) => this.hexToBuffer(hex))
  }

  async eccGrumpkinGetRandomScalarModCircuitModulus(): Promise<Buffer> {
    const response = await this.throttledRequest("/grumpkin/getRandomScalar")
    return this.hexToBuffer(response.result)
  }

  async eccGrumpkinReduce512BufferModCircuitModulus(buffer: Buffer): Promise<Buffer> {
    const response = await this.throttledRequest("/grumpkin/reduce512Buffer", {
      buffer: this.bufferToHex(buffer),
    })
    return this.hexToBuffer(response.result)
  }

  // Schnorr methods
  async schnorrComputePublicKey(privateKey: Buffer): Promise<Buffer> {
    const response = await this.throttledRequest("/schnorr/computePublicKey", {
      privateKey: this.bufferToHex(privateKey),
    })
    return this.hexToBuffer(response.result)
  }

  async schnorrConstructSignature(
    message: Uint8Array,
    privateKey: Buffer,
  ): Promise<{ s: Buffer; e: Buffer }> {
    const response = await this.throttledRequest("/schnorr/constructSignature", {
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
    const response = await this.throttledRequest("/schnorr/verifySignature", {
      message: this.bufferToHex(message),
      publicKey: this.bufferToHex(publicKey),
      s: this.bufferToHex(s),
      e: this.bufferToHex(e),
    })
    return response.result
  }

  // Secp256k1 methods
  async eccSecp256k1Mul(point: Uint8Array, scalar: Uint8Array): Promise<Buffer> {
    const response = await this.throttledRequest("/secp256k1/mul", {
      point: this.bufferToHex(point),
      scalar: this.bufferToHex(scalar),
    })
    return this.hexToBuffer(response.result)
  }

  async eccSecp256k1GetRandomScalarModCircuitModulus(): Promise<Buffer> {
    const response = await this.throttledRequest("/secp256k1/getRandomScalar")
    return this.hexToBuffer(response.result)
  }

  async eccSecp256k1Reduce512BufferModCircuitModulus(buffer: Buffer): Promise<Buffer> {
    const response = await this.throttledRequest("/secp256k1/reduce512Buffer", {
      buffer: this.bufferToHex(buffer),
    })
    return this.hexToBuffer(response.result)
  }

  // BN254 methods
  async bn254FrSqrt(field: Buffer): Promise<Buffer | null> {
    const response = await this.throttledRequest("/bn254/sqrt", {
      field: this.bufferToHex(field),
    })
    return response.success ? this.hexToBuffer(response.result) : null
  }

  // ACIR methods
  async acirVkAsFieldsMegaHonk(input: Buffer): Promise<Buffer[]> {
    const response = await this.throttledRequest("/acir/vkAsFieldsMegaHonk", {
      input: this.bufferToHex(input),
    })
    return response.result.map((hex: string) => this.hexToBuffer(hex))
  }

  // Pedersen methods
  async pedersenCommit(input: Buffer[], offset = 0): Promise<{ x: Buffer; y: Buffer }> {
    const response = await this.throttledRequest("/pedersen/commit", {
      input: input.map((buf) => this.bufferToHex(buf)),
      offset,
    })
    return {
      x: this.hexToBuffer(response.x),
      y: this.hexToBuffer(response.y),
    }
  }

  async pedersenHash(input: Buffer[], index = 0): Promise<Buffer> {
    const response = await this.throttledRequest("/pedersen/hash", {
      input: input.map((buf) => this.bufferToHex(buf)),
      index,
    })
    return this.hexToBuffer(response.result)
  }

  async pedersenHashBuffer(input: Buffer, index = 0): Promise<Buffer> {
    const response = await this.throttledRequest("/pedersen/hashBuffer", {
      input: this.bufferToHex(input),
      index,
    })
    return this.hexToBuffer(response.result)
  }

  // Poseidon2 methods
  async poseidon2Hash(input: Buffer[]): Promise<Buffer> {
    const response = await this.throttledRequest("/poseidon2/hash", {
      input: input.map((buf) => this.bufferToHex(buf)),
    })
    return this.hexToBuffer(response.result)
  }

  async poseidon2HashWithSeparator(input: Buffer[], separator: number): Promise<Buffer> {
    const response = await this.throttledRequest("/poseidon2/hashWithSeparator", {
      input: input.map((buf) => this.bufferToHex(buf)),
      separator,
    })
    return this.hexToBuffer(response.result)
  }

  async poseidon2HashAccumulate(input: Buffer[]): Promise<Buffer> {
    const response = await this.throttledRequest("/poseidon2/hashAccumulate", {
      input: input.map((buf) => this.bufferToHex(buf)),
    })
    return this.hexToBuffer(response.result)
  }

  async poseidon2Permutation(input: Buffer[]): Promise<Buffer[]> {
    const response = await this.throttledRequest("/poseidon2/permutation", {
      input: input.map((buf) => this.bufferToHex(buf)),
    })
    return response.result.map((hex: string) => this.hexToBuffer(hex))
  }

  async poseidon2HashBytes(input: Buffer): Promise<Buffer> {
    const response = await this.throttledRequest("/poseidon2/hashBytes", {
      input: this.bufferToHex(input),
    })
    return this.hexToBuffer(response.result)
  }

  // Random bytes
  async randomBytes(length: number): Promise<Buffer> {
    const response = await this.throttledRequest("/randomBytes", {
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
      maxRetries: 8, // More retries for rate limiting scenarios
      retryDelay: 500, // Start with shorter delay
    });
  }
  return bbClient;
}

/**
 * Initialize the BB server client with custom configuration
 * @param baseUrl - BB server base URL
 * @param timeout - Request timeout in milliseconds
 * @param maxRetries - Maximum number of retry attempts
 * @param retryDelay - Initial delay between retries in milliseconds
 */
export function initBBClient(baseUrl: string, timeout?: number, maxRetries?: number, retryDelay?: number): void {
  console.log('Initializing BB client with enhanced retry logic:', {
    baseUrl,
    timeout: timeout || 30000,
    maxRetries: maxRetries || 8,
    retryDelay: retryDelay || 500
  });
  
  bbClient = createBBServerClient({
    baseUrl,
    timeout: timeout || 30000,
    maxRetries: maxRetries || 8,
    retryDelay: retryDelay || 500,
  });
}

/**
 * Reset the BB server client (mainly for testing)
 */
export function resetBBClient(): void {
  bbClient = null;
}
