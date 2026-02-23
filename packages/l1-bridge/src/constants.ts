/**
 * Domain magic for recipientHash computation
 * "OBSIDION_BRIDGE\0" = 16 bytes
 * Must match BridgePolicy.sol and L2 bridge contract
 */
export const DOMAIN_MAGIC = new Uint8Array([
  0x4f, 0x42, 0x53, 0x49, 0x44, 0x49, 0x4f, 0x4e, // "OBSIDION"
  0x5f, 0x42, 0x52, 0x49, 0x44, 0x47, 0x45, 0x00, // "_BRIDGE\0"
]);

/**
 * Domain magic as hex string for Solidity compatibility
 */
export const DOMAIN_MAGIC_HEX = "0x4f4253494449f4e5f4252494447450" as const;

/**
 * BIP-44 derivation path prefix for L1 deposit addresses
 * m/44'/60'/0'/0/{index}
 */
export const L1_DERIVATION_PATH_PREFIX = "m/44'/60'/0'/0/";
