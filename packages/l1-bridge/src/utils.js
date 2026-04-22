/**
 * Convert a bigint to a byte array (big-endian)
 */
export function bigIntToBytes(value, length) {
    const bytes = new Uint8Array(length);
    let remaining = value;
    for (let i = length - 1; i >= 0; i--) {
        bytes[i] = Number(remaining & 0xffn);
        remaining >>= 8n;
    }
    return bytes;
}
/**
 * Convert a bigint to a 32-byte big-endian Uint8Array
 */
export function bigIntToBytes32(value) {
    return bigIntToBytes(value, 32);
}
//# sourceMappingURL=utils.js.map