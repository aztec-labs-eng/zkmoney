/**
 * Domain magic for recipientHash computation.
 *
 * `"OXIDE_BRIDGE_V1\0"` = 16 bytes. Must stay byte-for-byte identical with
 * oxide's L1 portal, L2 Noir bridge (`content_hash.nr` `DOMAIN_MAGIC`), and
 * `oxide/yarn-project/tee/src/oxide/content_hash.ts`.
 */
export const DOMAIN_MAGIC = new Uint8Array([
  0x4f, 0x58, 0x49, 0x44, 0x45, 0x5f, 0x42, 0x52, 0x49, 0x44, 0x47, 0x45, 0x5f, 0x56, 0x31, 0x00,
])

/**
 * Domain magic as hex string (e.g. for Solidity comparisons).
 */
export const DOMAIN_MAGIC_HEX = "0x4f584944455f4252494447455f563100" as const

/**
 * BIP-44 derivation path prefix for L1 deposit addresses
 * m/44'/60'/0'/0/{index}
 */
export const L1_DERIVATION_PATH_PREFIX = "m/44'/60'/0'/0/"

/**
 * Matches oxide `TEEPortal.Deposit` event. Topic0:
 *   0x8154af7b1b360f500640de68c82af19c52c4ad4189d7a7c7a41506e19a1fdd6c
 */
export const DEPOSIT_EVENT = {
  type: "event",
  name: "Deposit",
  inputs: [
    { name: "recipientHash", type: "bytes32", indexed: true },
    { name: "amount", type: "uint256", indexed: false },
    { name: "nonce", type: "uint64", indexed: false },
    { name: "key", type: "bytes32", indexed: false },
    { name: "index", type: "uint256", indexed: false },
  ],
} as const

export const BALANCE_OF_ABI = [
  {
    name: "balanceOf",
    type: "function",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const
