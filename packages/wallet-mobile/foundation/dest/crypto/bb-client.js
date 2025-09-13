/**
 * BB Server Client Configuration
 *
 * This module provides a centralized BB server client that replaces BarretenbergSync
 * for all cryptographic operations in the foundation library.
 */
import { Buffer } from 'buffer';
export class BBServerClient {
    baseUrl;
    timeout;
    maxRetries;
    retryDelay;
    requestQueue = Promise.resolve();
    lastRequestTime = 0;
    minRequestInterval = 50; // Minimum 50ms between requests to avoid overwhelming the server
    cache = new Map();
    cacheTimeout = 60000; // 1 minute cache timeout
    constructor(config) {
        console.log("BBServerClient constructor", config);
        this.baseUrl = config.baseUrl.replace(/\/$/, ""); // Remove trailing slash
        this.timeout = config.timeout || 30000; // 30 second default timeout
        this.maxRetries = config.maxRetries || 5; // Default 5 retries
        this.retryDelay = config.retryDelay || 1000; // Default 1 second delay between retries
    }
    async sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
    getCacheKey(endpoint, data) {
        return `${endpoint}:${JSON.stringify(data || {})}`;
    }
    isCacheable(endpoint) {
        // Cache deterministic operations that don't change
        const cacheableEndpoints = [
            '/health',
            '/grumpkin/getRandomScalar', // These can be cached briefly
            '/secp256k1/getRandomScalar'
        ];
        return cacheableEndpoints.some(e => endpoint.startsWith(e));
    }
    async throttledRequest(endpoint, data) {
        // Check cache first for cacheable requests
        if (this.isCacheable(endpoint)) {
            const cacheKey = this.getCacheKey(endpoint, data);
            const cached = this.cache.get(cacheKey);
            if (cached && Date.now() - cached.timestamp < this.cacheTimeout) {
                return cached.result;
            }
        }
        // Queue requests to avoid overwhelming the server
        const currentRequest = this.requestQueue.then(async () => {
            // Ensure minimum time between requests
            const now = Date.now();
            const timeSinceLastRequest = now - this.lastRequestTime;
            if (timeSinceLastRequest < this.minRequestInterval) {
                await this.sleep(this.minRequestInterval - timeSinceLastRequest);
            }
            this.lastRequestTime = Date.now();
            const result = await this.executeRequest(endpoint, data);
            // Cache the result if it's cacheable
            if (this.isCacheable(endpoint)) {
                const cacheKey = this.getCacheKey(endpoint, data);
                this.cache.set(cacheKey, { result, timestamp: Date.now() });
            }
            return result;
        });
        this.requestQueue = currentRequest.catch(() => { }); // Don't let errors break the queue
        return currentRequest;
    }
    async executeRequest(endpoint, data) {
        let lastError = null;
        for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
            const url = `${this.baseUrl}${endpoint}`;
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), this.timeout);
            try {
                const response = await fetch(url, {
                    method: data ? "POST" : "GET",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: data ? JSON.stringify(data) : undefined,
                    signal: controller.signal,
                });
                clearTimeout(timeoutId);
                if (!response.ok) {
                    const error = await response.json().catch(() => ({ error: "Unknown error" }));
                    // Handle rate limiting with exponential backoff
                    if (response.status === 429) {
                        const retryAfter = response.headers.get('retry-after');
                        const delay = retryAfter ? parseInt(retryAfter) * 1000 : this.retryDelay * Math.pow(2, attempt);
                        if (attempt < this.maxRetries) {
                            console.warn(`BB Server rate limited, retrying in ${delay}ms (attempt ${attempt + 1}/${this.maxRetries + 1})`);
                            await this.sleep(delay);
                            continue;
                        }
                    }
                    // Handle server errors with retry
                    if (response.status >= 500 && attempt < this.maxRetries) {
                        const delay = this.retryDelay * Math.pow(2, attempt);
                        console.warn(`BB Server error ${response.status}, retrying in ${delay}ms (attempt ${attempt + 1}/${this.maxRetries + 1})`);
                        await this.sleep(delay);
                        continue;
                    }
                    throw new Error(`BB Server error: ${error.error || response.statusText}`);
                }
                return await response.json();
            }
            catch (error) {
                clearTimeout(timeoutId);
                lastError = error instanceof Error ? error : new Error(String(error));
                if (lastError.name === "AbortError") {
                    if (attempt < this.maxRetries) {
                        console.warn(`BB Server timeout, retrying (attempt ${attempt + 1}/${this.maxRetries + 1})`);
                        continue;
                    }
                    throw new Error("BB Server request timeout after retries");
                }
                // For network errors, retry with exponential backoff
                if (attempt < this.maxRetries) {
                    const delay = this.retryDelay * Math.pow(2, attempt);
                    console.warn(`BB Server network error, retrying in ${delay}ms (attempt ${attempt + 1}/${this.maxRetries + 1}):`, lastError.message);
                    await this.sleep(delay);
                    continue;
                }
                throw lastError;
            }
        }
        throw lastError || new Error("Maximum retries exceeded");
    }
    // Utility methods for hex conversion
    bufferToHex(buffer) {
        return "0x" + Buffer.from(buffer).toString("hex");
    }
    hexToBuffer(hex) {
        return Buffer.from(hex.replace("0x", ""), "hex");
    }
    // Clear the request cache
    clearCache() {
        this.cache.clear();
    }
    // Get cache stats
    getCacheStats() {
        return {
            size: this.cache.size,
            keys: Array.from(this.cache.keys())
        };
    }
    // Health check
    async health() {
        return this.throttledRequest("/health");
    }
    // AES128 methods
    async aesEncryptBufferCbc(data, iv, key, length) {
        const response = await this.throttledRequest("/aes128/encrypt", {
            data: this.bufferToHex(data),
            iv: this.bufferToHex(iv),
            key: this.bufferToHex(key),
            length,
        });
        return this.hexToBuffer(response.result);
    }
    async aesDecryptBufferCbc(data, iv, key, length) {
        const response = await this.throttledRequest("/aes128/decrypt", {
            data: this.bufferToHex(data),
            iv: this.bufferToHex(iv),
            key: this.bufferToHex(key),
            length,
        });
        return this.hexToBuffer(response.result);
    }
    // ECDSA methods
    async ecdsaComputePublicKey(privateKey, curve = "secp256k1") {
        const response = await this.throttledRequest("/ecdsa/computePublicKey", {
            privateKey: this.bufferToHex(privateKey),
            curve,
        });
        return this.hexToBuffer(response.result);
    }
    async ecdsaConstructSignature(message, privateKey, curve = "secp256k1") {
        const response = await this.throttledRequest("/ecdsa/constructSignature", {
            message: this.bufferToHex(message),
            privateKey: this.bufferToHex(privateKey),
            curve,
        });
        return {
            r: this.hexToBuffer(response.r),
            s: this.hexToBuffer(response.s),
            v: this.hexToBuffer(response.v),
        };
    }
    async ecdsaRecoverPublicKey(message, r, s, v, curve = "secp256k1") {
        const response = await this.throttledRequest("/ecdsa/recoverPublicKey", {
            message: this.bufferToHex(message),
            r: this.bufferToHex(r),
            s: this.bufferToHex(s),
            v: this.bufferToHex(v),
            curve,
        });
        return this.hexToBuffer(response.result);
    }
    async ecdsaVerifySignature(message, publicKey, r, s, v, curve = "secp256k1") {
        const response = await this.throttledRequest("/ecdsa/verifySignature", {
            message: this.bufferToHex(message),
            publicKey: this.bufferToHex(publicKey),
            r: this.bufferToHex(r),
            s: this.bufferToHex(s),
            v: this.bufferToHex(v),
            curve,
        });
        return response.result;
    }
    // Grumpkin methods
    async eccGrumpkinMul(point, scalar) {
        const response = await this.throttledRequest("/grumpkin/mul", {
            point: this.bufferToHex(point),
            scalar: this.bufferToHex(scalar),
        });
        return this.hexToBuffer(response.result);
    }
    async eccGrumpkinAdd(pointA, pointB) {
        const response = await this.throttledRequest("/grumpkin/add", {
            pointA: this.bufferToHex(pointA),
            pointB: this.bufferToHex(pointB),
        });
        return this.hexToBuffer(response.result);
    }
    async eccGrumpkinBatchMul(points, scalar) {
        const response = await this.throttledRequest("/grumpkin/batchMul", {
            points: points.map((p) => this.bufferToHex(p)),
            scalar: this.bufferToHex(scalar),
        });
        return response.result.map((hex) => this.hexToBuffer(hex));
    }
    async eccGrumpkinGetRandomScalarModCircuitModulus() {
        const response = await this.throttledRequest("/grumpkin/getRandomScalar");
        return this.hexToBuffer(response.result);
    }
    async eccGrumpkinReduce512BufferModCircuitModulus(buffer) {
        const response = await this.throttledRequest("/grumpkin/reduce512Buffer", {
            buffer: this.bufferToHex(buffer),
        });
        return this.hexToBuffer(response.result);
    }
    // Schnorr methods
    async schnorrComputePublicKey(privateKey) {
        const response = await this.throttledRequest("/schnorr/computePublicKey", {
            privateKey: this.bufferToHex(privateKey),
        });
        return this.hexToBuffer(response.result);
    }
    async schnorrConstructSignature(message, privateKey) {
        const response = await this.throttledRequest("/schnorr/constructSignature", {
            message: this.bufferToHex(message),
            privateKey: this.bufferToHex(privateKey),
        });
        return {
            s: this.hexToBuffer(response.s),
            e: this.hexToBuffer(response.e),
        };
    }
    async schnorrVerifySignature(message, publicKey, s, e) {
        const response = await this.throttledRequest("/schnorr/verifySignature", {
            message: this.bufferToHex(message),
            publicKey: this.bufferToHex(publicKey),
            s: this.bufferToHex(s),
            e: this.bufferToHex(e),
        });
        return response.result;
    }
    // Secp256k1 methods
    async eccSecp256k1Mul(point, scalar) {
        const response = await this.throttledRequest("/secp256k1/mul", {
            point: this.bufferToHex(point),
            scalar: this.bufferToHex(scalar),
        });
        return this.hexToBuffer(response.result);
    }
    async eccSecp256k1GetRandomScalarModCircuitModulus() {
        const response = await this.throttledRequest("/secp256k1/getRandomScalar");
        return this.hexToBuffer(response.result);
    }
    async eccSecp256k1Reduce512BufferModCircuitModulus(buffer) {
        const response = await this.throttledRequest("/secp256k1/reduce512Buffer", {
            buffer: this.bufferToHex(buffer),
        });
        return this.hexToBuffer(response.result);
    }
    // BN254 methods
    async bn254FrSqrt(field) {
        const response = await this.throttledRequest("/bn254/sqrt", {
            field: this.bufferToHex(field),
        });
        return response.success ? this.hexToBuffer(response.result) : null;
    }
    // ACIR methods
    async acirVkAsFieldsMegaHonk(input) {
        const response = await this.throttledRequest("/acir/vkAsFieldsMegaHonk", {
            input: this.bufferToHex(input),
        });
        return response.result.map((hex) => this.hexToBuffer(hex));
    }
    // Pedersen methods
    async pedersenCommit(input, offset = 0) {
        const response = await this.throttledRequest("/pedersen/commit", {
            input: input.map((buf) => this.bufferToHex(buf)),
            offset,
        });
        return {
            x: this.hexToBuffer(response.x),
            y: this.hexToBuffer(response.y),
        };
    }
    async pedersenHash(input, index = 0) {
        const response = await this.throttledRequest("/pedersen/hash", {
            input: input.map((buf) => this.bufferToHex(buf)),
            index,
        });
        return this.hexToBuffer(response.result);
    }
    async pedersenHashBuffer(input, index = 0) {
        const response = await this.throttledRequest("/pedersen/hashBuffer", {
            input: this.bufferToHex(input),
            index,
        });
        return this.hexToBuffer(response.result);
    }
    // Poseidon2 methods
    async poseidon2Hash(input) {
        const response = await this.throttledRequest("/poseidon2/hash", {
            input: input.map((buf) => this.bufferToHex(buf)),
        });
        return this.hexToBuffer(response.result);
    }
    async poseidon2HashWithSeparator(input, separator) {
        const response = await this.throttledRequest("/poseidon2/hashWithSeparator", {
            input: input.map((buf) => this.bufferToHex(buf)),
            separator,
        });
        return this.hexToBuffer(response.result);
    }
    async poseidon2HashAccumulate(input) {
        const response = await this.throttledRequest("/poseidon2/hashAccumulate", {
            input: input.map((buf) => this.bufferToHex(buf)),
        });
        return this.hexToBuffer(response.result);
    }
    async poseidon2Permutation(input) {
        const response = await this.throttledRequest("/poseidon2/permutation", {
            input: input.map((buf) => this.bufferToHex(buf)),
        });
        return response.result.map((hex) => this.hexToBuffer(hex));
    }
    async poseidon2HashBytes(input) {
        const response = await this.throttledRequest("/poseidon2/hashBytes", {
            input: this.bufferToHex(input),
        });
        return this.hexToBuffer(response.result);
    }
    // Random bytes
    async randomBytes(length) {
        const response = await this.throttledRequest("/randomBytes", {
            length,
        });
        return this.hexToBuffer(response.result);
    }
}
// Export a default client instance
export const createBBServerClient = (config) => new BBServerClient(config);
// Global BB server client instance
let bbClient = null;
/**
 * Get or create the BB server client instance
 * @returns BB server client instance
 */
export function getBBClient() {
    if (!bbClient) {
        bbClient = createBBServerClient({
            baseUrl: globalThis.process?.env?.BB_SERVER_URL || 'http://localhost:3001',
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
export function initBBClient(baseUrl, timeout, maxRetries, retryDelay) {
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
export function resetBBClient() {
    bbClient = null;
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiYmItY2xpZW50LmpzIiwic291cmNlUm9vdCI6IiIsInNvdXJjZXMiOlsiLi4vLi4vc3JjL2NyeXB0by9iYi1jbGllbnQudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUE7Ozs7O0dBS0c7QUFFSCxPQUFPLEVBQUUsTUFBTSxFQUFFLE1BQU0sUUFBUSxDQUFDO0FBU2hDLE1BQU0sT0FBTyxjQUFjO0lBQ2pCLE9BQU8sQ0FBUTtJQUNmLE9BQU8sQ0FBUTtJQUNmLFVBQVUsQ0FBUTtJQUNsQixVQUFVLENBQVE7SUFDbEIsWUFBWSxHQUFpQixPQUFPLENBQUMsT0FBTyxFQUFFLENBQUE7SUFDOUMsZUFBZSxHQUFHLENBQUMsQ0FBQTtJQUNuQixrQkFBa0IsR0FBRyxFQUFFLENBQUEsQ0FBQyxpRUFBaUU7SUFDekYsS0FBSyxHQUFHLElBQUksR0FBRyxFQUE4QyxDQUFBO0lBQzdELFlBQVksR0FBRyxLQUFLLENBQUEsQ0FBQyx5QkFBeUI7SUFFdEQsWUFBWSxNQUFzQjtRQUNoQyxPQUFPLENBQUMsR0FBRyxDQUFDLDRCQUE0QixFQUFFLE1BQU0sQ0FBQyxDQUFBO1FBQ2pELElBQUksQ0FBQyxPQUFPLEdBQUcsTUFBTSxDQUFDLE9BQU8sQ0FBQyxPQUFPLENBQUMsS0FBSyxFQUFFLEVBQUUsQ0FBQyxDQUFBLENBQUMsd0JBQXdCO1FBQ3pFLElBQUksQ0FBQyxPQUFPLEdBQUcsTUFBTSxDQUFDLE9BQU8sSUFBSSxLQUFLLENBQUEsQ0FBQyw0QkFBNEI7UUFDbkUsSUFBSSxDQUFDLFVBQVUsR0FBRyxNQUFNLENBQUMsVUFBVSxJQUFJLENBQUMsQ0FBQSxDQUFDLG9CQUFvQjtRQUM3RCxJQUFJLENBQUMsVUFBVSxHQUFHLE1BQU0sQ0FBQyxVQUFVLElBQUksSUFBSSxDQUFBLENBQUMseUNBQXlDO0lBQ3ZGLENBQUM7SUFFTyxLQUFLLENBQUMsS0FBSyxDQUFDLEVBQVU7UUFDNUIsT0FBTyxJQUFJLE9BQU8sQ0FBQyxPQUFPLENBQUMsRUFBRSxDQUFDLFVBQVUsQ0FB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