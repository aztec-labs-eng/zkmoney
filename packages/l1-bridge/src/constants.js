/**
 * Domain magic for recipientHash computation
 * "OBSIDION_BRIDGE\0" = 16 bytes
 * Must match BridgePolicy.sol and L2 bridge contract
 */
export const DOMAIN_MAGIC = new Uint8Array([
    0x4f,
    0x42,
    0x53,
    0x49,
    0x44,
    0x49,
    0x4f,
    0x4e, // "OBSIDION"
    0x5f,
    0x42,
    0x52,
    0x49,
    0x44,
    0x47,
    0x45,
    0x00, // "_BRIDGE\0"
]);
/**
 * Domain magic as hex string for Solidity compatibility
 */
export const DOMAIN_MAGIC_HEX = "0x4f4253494449f4e5f4252494447450";
/**
 * BIP-44 derivation path prefix for L1 deposit addresses
 * m/44'/60'/0'/0/{index}
 */
export const L1_DERIVATION_PATH_PREFIX = "m/44'/60'/0'/0/";
export const DEPOSIT_TO_AZTEC_EVENT = {
    type: "event",
    name: "DepositToAztec",
    inputs: [
        { name: "recipientHash", type: "bytes32", indexed: true },
        { name: "amount", type: "uint256", indexed: false },
        { name: "key", type: "bytes32", indexed: false },
        { name: "index", type: "uint256", indexed: false },
    ],
};
export const BALANCE_OF_ABI = [
    {
        name: "balanceOf",
        type: "function",
        inputs: [{ name: "account", type: "address" }],
        outputs: [{ name: "", type: "uint256" }],
        stateMutability: "view",
    },
];
//# sourceMappingURL=constants.js.map