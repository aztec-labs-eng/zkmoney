/**
 * Normalize hex input for byte conversion.
 * Accepts values with or without 0x prefix.
 */
export function normalizeHex(input) {
    return input.startsWith("0x") || input.startsWith("0X") ? input.slice(2) : input;
}
export function hexToBuffer(input) {
    return Buffer.from(normalizeHex(input), "hex");
}
//# sourceMappingURL=hex.js.map