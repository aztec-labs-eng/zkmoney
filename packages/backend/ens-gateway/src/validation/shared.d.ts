/**
 * Shared validation patterns for Zod schemas across all ENS gateway routes.
 */
/** Tag name: lowercase alphanumeric with hyphens, no leading/trailing hyphens */
export declare const TAG_REGEX: RegExp;
/** Aztec L2 address: 0x-prefixed, 64 hex chars (32 bytes) */
export declare const L2_ADDRESS_REGEX: RegExp;
/** Ethereum L1 address: 0x-prefixed, 40 hex chars (20 bytes) */
export declare const ETH_ADDRESS_REGEX: RegExp;
/** Generic 0x-prefixed hex string (variable length) */
export declare const HEX_PREFIX_REGEX: RegExp;
/** Hex data with optional 0x prefix (used for CCIP-Read calldata) */
export declare const HEX_REGEX: RegExp;
/** Standard base64 encoding */
export declare const BASE64_REGEX: RegExp;
//# sourceMappingURL=shared.d.ts.map