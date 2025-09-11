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
    constructor(config) {
        console.log("BBServerClient constructor", config);
        this.baseUrl = config.baseUrl.replace(/\/$/, ""); // Remove trailing slash
        this.timeout = config.timeout || 30000; // 30 second default timeout
    }
    async request(endpoint, data) {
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
                throw new Error(`BB Server error: ${error.error || response.statusText}`);
            }
            return await response.json();
        }
        catch (error) {
            clearTimeout(timeoutId);
            if (error instanceof Error && error.name === "AbortError") {
                throw new Error("BB Server request timeout");
            }
            throw error;
        }
    }
    // Utility methods for hex conversion
    bufferToHex(buffer) {
        return "0x" + Buffer.from(buffer).toString("hex");
    }
    hexToBuffer(hex) {
        return Buffer.from(hex.replace("0x", ""), "hex");
    }
    // Health check
    async health() {
        return this.request("/health");
    }
    // AES128 methods
    async aesEncryptBufferCbc(data, iv, key, length) {
        const response = await this.request("/aes128/encrypt", {
            data: this.bufferToHex(data),
            iv: this.bufferToHex(iv),
            key: this.bufferToHex(key),
            length,
        });
        return this.hexToBuffer(response.result);
    }
    async aesDecryptBufferCbc(data, iv, key, length) {
        const response = await this.request("/aes128/decrypt", {
            data: this.bufferToHex(data),
            iv: this.bufferToHex(iv),
            key: this.bufferToHex(key),
            length,
        });
        return this.hexToBuffer(response.result);
    }
    // ECDSA methods
    async ecdsaComputePublicKey(privateKey, curve = "secp256k1") {
        const response = await this.request("/ecdsa/computePublicKey", {
            privateKey: this.bufferToHex(privateKey),
            curve,
        });
        return this.hexToBuffer(response.result);
    }
    async ecdsaConstructSignature(message, privateKey, curve = "secp256k1") {
        const response = await this.request("/ecdsa/constructSignature", {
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
        const response = await this.request("/ecdsa/recoverPublicKey", {
            message: this.bufferToHex(message),
            r: this.bufferToHex(r),
            s: this.bufferToHex(s),
            v: this.bufferToHex(v),
            curve,
        });
        return this.hexToBuffer(response.result);
    }
    async ecdsaVerifySignature(message, publicKey, r, s, v, curve = "secp256k1") {
        const response = await this.request("/ecdsa/verifySignature", {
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
        const response = await this.request("/grumpkin/mul", {
            point: this.bufferToHex(point),
            scalar: this.bufferToHex(scalar),
        });
        return this.hexToBuffer(response.result);
    }
    async eccGrumpkinAdd(pointA, pointB) {
        const response = await this.request("/grumpkin/add", {
            pointA: this.bufferToHex(pointA),
            pointB: this.bufferToHex(pointB),
        });
        return this.hexToBuffer(response.result);
    }
    async eccGrumpkinBatchMul(points, scalar) {
        const response = await this.request("/grumpkin/batchMul", {
            points: points.map((p) => this.bufferToHex(p)),
            scalar: this.bufferToHex(scalar),
        });
        return response.result.map((hex) => this.hexToBuffer(hex));
    }
    async eccGrumpkinGetRandomScalarModCircuitModulus() {
        const response = await this.request("/grumpkin/getRandomScalar");
        return this.hexToBuffer(response.result);
    }
    async eccGrumpkinReduce512BufferModCircuitModulus(buffer) {
        const response = await this.request("/grumpkin/reduce512Buffer", {
            buffer: this.bufferToHex(buffer),
        });
        return this.hexToBuffer(response.result);
    }
    // Schnorr methods
    async schnorrComputePublicKey(privateKey) {
        const response = await this.request("/schnorr/computePublicKey", {
            privateKey: this.bufferToHex(privateKey),
        });
        return this.hexToBuffer(response.result);
    }
    async schnorrConstructSignature(message, privateKey) {
        const response = await this.request("/schnorr/constructSignature", {
            message: this.bufferToHex(message),
            privateKey: this.bufferToHex(privateKey),
        });
        return {
            s: this.hexToBuffer(response.s),
            e: this.hexToBuffer(response.e),
        };
    }
    async schnorrVerifySignature(message, publicKey, s, e) {
        const response = await this.request("/schnorr/verifySignature", {
            message: this.bufferToHex(message),
            publicKey: this.bufferToHex(publicKey),
            s: this.bufferToHex(s),
            e: this.bufferToHex(e),
        });
        return response.result;
    }
    // Secp256k1 methods
    async eccSecp256k1Mul(point, scalar) {
        const response = await this.request("/secp256k1/mul", {
            point: this.bufferToHex(point),
            scalar: this.bufferToHex(scalar),
        });
        return this.hexToBuffer(response.result);
    }
    async eccSecp256k1GetRandomScalarModCircuitModulus() {
        const response = await this.request("/secp256k1/getRandomScalar");
        return this.hexToBuffer(response.result);
    }
    async eccSecp256k1Reduce512BufferModCircuitModulus(buffer) {
        const response = await this.request("/secp256k1/reduce512Buffer", {
            buffer: this.bufferToHex(buffer),
        });
        return this.hexToBuffer(response.result);
    }
    // BN254 methods
    async bn254FrSqrt(field) {
        const response = await this.request("/bn254/sqrt", {
            field: this.bufferToHex(field),
        });
        return response.success ? this.hexToBuffer(response.result) : null;
    }
    // ACIR methods
    async acirVkAsFieldsMegaHonk(input) {
        const response = await this.request("/acir/vkAsFieldsMegaHonk", {
            input: this.bufferToHex(input),
        });
        return response.result.map((hex) => this.hexToBuffer(hex));
    }
    // Pedersen methods
    async pedersenCommit(input, offset = 0) {
        const response = await this.request("/pedersen/commit", {
            input: input.map((buf) => this.bufferToHex(buf)),
            offset,
        });
        return {
            x: this.hexToBuffer(response.x),
            y: this.hexToBuffer(response.y),
        };
    }
    async pedersenHash(input, index = 0) {
        const response = await this.request("/pedersen/hash", {
            input: input.map((buf) => this.bufferToHex(buf)),
            index,
        });
        return this.hexToBuffer(response.result);
    }
    async pedersenHashBuffer(input, index = 0) {
        const response = await this.request("/pedersen/hashBuffer", {
            input: this.bufferToHex(input),
            index,
        });
        return this.hexToBuffer(response.result);
    }
    // Poseidon2 methods
    async poseidon2Hash(input) {
        const response = await this.request("/poseidon2/hash", {
            input: input.map((buf) => this.bufferToHex(buf)),
        });
        return this.hexToBuffer(response.result);
    }
    async poseidon2HashWithSeparator(input, separator) {
        const response = await this.request("/poseidon2/hashWithSeparator", {
            input: input.map((buf) => this.bufferToHex(buf)),
            separator,
        });
        return this.hexToBuffer(response.result);
    }
    async poseidon2HashAccumulate(input) {
        const response = await this.request("/poseidon2/hashAccumulate", {
            input: input.map((buf) => this.bufferToHex(buf)),
        });
        return this.hexToBuffer(response.result);
    }
    async poseidon2Permutation(input) {
        const response = await this.request("/poseidon2/permutation", {
            input: input.map((buf) => this.bufferToHex(buf)),
        });
        return response.result.map((hex) => this.hexToBuffer(hex));
    }
    async poseidon2HashBytes(input) {
        const response = await this.request("/poseidon2/hashBytes", {
            input: this.bufferToHex(input),
        });
        return this.hexToBuffer(response.result);
    }
    // Random bytes
    async randomBytes(length) {
        const response = await this.request("/randomBytes", {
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
        });
    }
    return bbClient;
}
/**
 * Initialize the BB server client with custom configuration
 * @param baseUrl - BB server base URL
 * @param timeout - Request timeout in milliseconds
 */
export function initBBClient(baseUrl, timeout) {
    bbClient = createBBServerClient({
        baseUrl,
        timeout: timeout || 30000,
    });
}
/**
 * Reset the BB server client (mainly for testing)
 */
export function resetBBClient() {
    bbClient = null;
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiYmItY2xpZW50LmpzIiwic291cmNlUm9vdCI6IiIsInNvdXJjZXMiOlsiLi4vLi4vc3JjL2NyeXB0by9iYi1jbGllbnQudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUE7Ozs7O0dBS0c7QUFFSCxPQUFPLEVBQUUsTUFBTSxFQUFFLE1BQU0sUUFBUSxDQUFDO0FBaUJoQyxNQUFNLE9BQU8sY0FBYztJQUNqQixPQUFPLENBQVE7SUFDZixPQUFPLENBQVE7SUFFdkIsWUFBWSxNQUFzQjtRQUNoQyxPQUFPLENBQUMsR0FBRyxDQUFDLDRCQUE0QixFQUFFLE1BQU0sQ0FBQyxDQUFBO1FBQ2pELElBQUksQ0FBQyxPQUFPLEdBQUcsTUFBTSxDQUFDLE9BQU8sQ0FBQyxPQUFPLENBQUMsS0FBSyxFQUFFLEVBQUUsQ0FBQyxDQUFBLENBQUMsd0JBQXdCO1FBQ3pFLElBQUksQ0FBQyxPQUFPLEdBQUcsTUFBTSxDQUFDLE9BQU8sSUFBSSxLQUFLLENBQUEsQ0FBQyw0QkFBNEI7SUFDckUsQ0FBQztJQUVPLEtBQUssQ0FBQyxPQUFPLENBQVUsUUFBZ0IsRUFBRSxJQUFVO1FBQ3pELE1BQU0sR0FBRyxHQUFHLEdBQUcsSUFBSSxDQUFDLE9BQU8sR0FBRyxRQUFRLEVBQUUsQ0FBQTtRQUN4QyxNQUFNLFVBQVUsR0FBRyxJQUFJLGVBQWUsRUFBRSxDQUFBO1FBQ3hDLE1BQU0sU0FBUyxHQUFHLFVBQVUsQ0FBQyxHQUFHLEVBQUUsQ0FBQyxVQUFVLENBQUMsS0FBSyxFQUFFLEVBQUUsSUFBSSxDQUFDLE9BQU8sQ0FBQyxDQUFBO1FBRXBFLElBQUksQ0FBQztZQUNILE1BQU0sUUFBUSxHQUFHLE1BQU0sS0FBSyxDQUFDLEdBQUcsRUFBRTtnQkFDaEMsTUFBTSxFQUFFLElBQUksQ0FBQyxDQUFDLENBQUMsTUFBTSxDQUFDLENBQUMsQ0FBQyxLQUFLO2dCQUM3QixPQUFPLEVBQUU7b0JBQ1AsY0FBYyxFQUFFLGtCQUFrQjtpQkFDbkM7Z0JBQ0QsSUFBSSxFQUFFLElBQUksQ0FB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