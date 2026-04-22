/**
 * Shared validation patterns for Zod schemas across all ENS gateway routes.
 */
/** Tag name: lowercase alphanumeric with hyphens, no leading/trailing hyphens */
export const TAG_REGEX = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
/** Aztec L2 address: 0x-prefixed, 64 hex chars (32 bytes) */
export const L2_ADDRESS_REGEX = /^0x[0-9a-fA-F]{64}$/;
/** Ethereum L1 address: 0x-prefixed, 40 hex chars (20 bytes) */
export const ETH_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;
/** Generic 0x-prefixed hex string (variable length) */
export const HEX_PREFIX_REGEX = /^0x[0-9a-fA-F]+$/;
/** Hex data with optional 0x prefix (used for CCIP-Read calldata) */
export const HEX_REGEX = /^(0x)?[a-fA-F0-9]+$/;
/** Standard base64 encoding */
export const BASE64_REGEX = /^[A-Za-z0-9+/]+=*$/;
//# sourceMappingURL=shared.js.map