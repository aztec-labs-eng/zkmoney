/**
 * Contract ABIs for the L1 bridge
 * These should be generated from compiled contracts, but we define them manually here
 */
export const BridgePolicyAbi = [
    // State variables
    {
        name: "recipientHash",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "bytes32" }],
        stateMutability: "view",
    },
    {
        name: "initialized",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "bool" }],
        stateMutability: "view",
    },
    {
        name: "policyAddress",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "address" }],
        stateMutability: "view",
    },
    {
        name: "admin",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "address" }],
        stateMutability: "view",
    },
    {
        name: "allowedPortals",
        type: "function",
        inputs: [{ name: "", type: "address" }],
        outputs: [{ name: "", type: "bool" }],
        stateMutability: "view",
    },
    // Admin functions
    {
        name: "setPortalAllowed",
        type: "function",
        inputs: [
            { name: "portal", type: "address" },
            { name: "allowed", type: "bool" },
        ],
        outputs: [],
        stateMutability: "nonpayable",
    },
    // Helper functions
    {
        name: "computeRecipientHash",
        type: "function",
        inputs: [
            { name: "_portal", type: "address" },
            { name: "_recipient", type: "bytes32" },
            { name: "_derivationIndex", type: "uint64" },
        ],
        outputs: [{ name: "", type: "bytes32" }],
        stateMutability: "view",
    },
    // EOA functions
    // PRIVACY: Only recipientHash is passed on-chain, L2 address never revealed
    {
        name: "initRecipientHash",
        type: "function",
        inputs: [
            { name: "_recipientHash", type: "bytes32" },
            { name: "userSignature", type: "bytes" },
        ],
        outputs: [],
        stateMutability: "nonpayable",
    },
    {
        name: "sweepToAztec",
        type: "function",
        inputs: [{ name: "portal", type: "address" }],
        outputs: [],
        stateMutability: "nonpayable",
    },
    // Events
    {
        name: "Initialized",
        type: "event",
        inputs: [
            { name: "eoa", type: "address", indexed: true },
            { name: "recipientHash", type: "bytes32", indexed: false },
        ],
    },
    {
        name: "SweptToAztec",
        type: "event",
        inputs: [
            { name: "eoa", type: "address", indexed: true },
            { name: "portal", type: "address", indexed: true },
            { name: "amount", type: "uint256", indexed: false },
            { name: "recipientHash", type: "bytes32", indexed: false },
        ],
    },
    {
        name: "PortalAllowlistUpdated",
        type: "event",
        inputs: [
            { name: "portal", type: "address", indexed: true },
            { name: "allowed", type: "bool", indexed: false },
        ],
    },
];
export const ObsidionTokenPortalAbi = [
    // Constants
    {
        name: "CONSTANT_SECRET_HASH",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "bytes32" }],
        stateMutability: "view",
    },
    // State variables
    {
        name: "registry",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "address" }],
        stateMutability: "view",
    },
    {
        name: "underlying",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "address" }],
        stateMutability: "view",
    },
    {
        name: "l2Bridge",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "bytes32" }],
        stateMutability: "view",
    },
    {
        name: "rollup",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "address" }],
        stateMutability: "view",
    },
    {
        name: "inbox",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "address" }],
        stateMutability: "view",
    },
    {
        name: "rollupVersion",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "uint256" }],
        stateMutability: "view",
    },
    // Functions
    {
        name: "depositToAztec",
        type: "function",
        inputs: [
            { name: "recipientHash", type: "bytes32" },
            { name: "amount", type: "uint256" },
        ],
        outputs: [
            { name: "key", type: "bytes32" },
            { name: "index", type: "uint256" },
        ],
        stateMutability: "nonpayable",
    },
    // State
    {
        name: "initialized",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "bool" }],
        stateMutability: "view",
    },
    {
        name: "paused",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "bool" }],
        stateMutability: "view",
    },
    // Events
    {
        name: "DepositToAztec",
        type: "event",
        inputs: [
            { name: "recipientHash", type: "bytes32", indexed: true },
            { name: "amount", type: "uint256", indexed: false },
            { name: "key", type: "bytes32", indexed: false },
            { name: "index", type: "uint256", indexed: false },
        ],
    },
    // Errors
    {
        name: "AlreadyInitialized",
        type: "error",
        inputs: [],
    },
    {
        name: "NotInitialized",
        type: "error",
        inputs: [],
    },
    {
        name: "NotAdmin",
        type: "error",
        inputs: [],
    },
];
export const StealthDepositFactoryAbi = [
    // Functions
    {
        name: "deploy",
        type: "function",
        inputs: [
            { name: "salt", type: "bytes32" },
            { name: "recipientHash", type: "bytes32" },
            { name: "refundAddress", type: "address" },
            { name: "token", type: "address" },
            { name: "portal", type: "address" },
        ],
        outputs: [{ name: "addr", type: "address" }],
        stateMutability: "nonpayable",
    },
    {
        name: "computeAddress",
        type: "function",
        inputs: [
            { name: "salt", type: "bytes32" },
            { name: "recipientHash", type: "bytes32" },
            { name: "refundAddress", type: "address" },
            { name: "token", type: "address" },
            { name: "portal", type: "address" },
        ],
        outputs: [{ name: "", type: "address" }],
        stateMutability: "view",
    },
    {
        name: "computeSalt",
        type: "function",
        inputs: [
            { name: "recipientHash", type: "bytes32" },
            { name: "refundAddress", type: "address" },
            { name: "token", type: "address" },
        ],
        outputs: [{ name: "", type: "bytes32" }],
        stateMutability: "pure",
    },
    // Events
    {
        name: "StealthDepositDeployed",
        type: "event",
        inputs: [
            { name: "depositAddress", type: "address", indexed: true },
            { name: "recipientHash", type: "bytes32", indexed: true },
            { name: "refundAddress", type: "address", indexed: false },
            { name: "token", type: "address", indexed: false },
            { name: "portal", type: "address", indexed: false },
        ],
    },
];
export const StealthDepositAbi = [
    {
        name: "refundAddress",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "address" }],
        stateMutability: "view",
    },
    {
        name: "recover",
        type: "function",
        inputs: [
            { name: "_token", type: "address" },
            { name: "_amount", type: "uint256" },
        ],
        outputs: [],
        stateMutability: "nonpayable",
    },
    {
        name: "recoverETH",
        type: "function",
        inputs: [],
        outputs: [],
        stateMutability: "nonpayable",
    },
];
export const ObsidionStealthResolverAbi = [
    // resolve — always reverts with OffchainLookup
    {
        name: "resolve",
        type: "function",
        inputs: [
            { name: "name", type: "bytes" },
            { name: "data", type: "bytes" },
        ],
        outputs: [{ name: "", type: "bytes" }],
        stateMutability: "view",
    },
    // resolveWithProof — CCIP-Read callback
    {
        name: "resolveWithProof",
        type: "function",
        inputs: [
            { name: "response", type: "bytes" },
            { name: "extraData", type: "bytes" },
        ],
        outputs: [{ name: "", type: "bytes" }],
        stateMutability: "view",
    },
    // Admin
    {
        name: "admin",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "address" }],
        stateMutability: "view",
    },
    {
        name: "signer",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "address" }],
        stateMutability: "view",
    },
    {
        name: "maxResponseAge",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "uint256" }],
        stateMutability: "view",
    },
    {
        name: "getGatewayURLs",
        type: "function",
        inputs: [],
        outputs: [{ name: "", type: "string[]" }],
        stateMutability: "view",
    },
    {
        name: "setSigner",
        type: "function",
        inputs: [{ name: "_signer", type: "address" }],
        outputs: [],
        stateMutability: "nonpayable",
    },
    {
        name: "setGatewayURLs",
        type: "function",
        inputs: [{ name: "_urls", type: "string[]" }],
        outputs: [],
        stateMutability: "nonpayable",
    },
    {
        name: "setMaxResponseAge",
        type: "function",
        inputs: [{ name: "_maxAge", type: "uint256" }],
        outputs: [],
        stateMutability: "nonpayable",
    },
    {
        name: "transferAdmin",
        type: "function",
        inputs: [{ name: "_newAdmin", type: "address" }],
        outputs: [],
        stateMutability: "nonpayable",
    },
    // ERC-165
    {
        name: "supportsInterface",
        type: "function",
        inputs: [{ name: "interfaceId", type: "bytes4" }],
        outputs: [{ name: "", type: "bool" }],
        stateMutability: "pure",
    },
    // Events
    {
        name: "SignerUpdated",
        type: "event",
        inputs: [
            { name: "oldSigner", type: "address", indexed: true },
            { name: "newSigner", type: "address", indexed: true },
        ],
    },
    {
        name: "GatewayURLsUpdated",
        type: "event",
        inputs: [{ name: "urls", type: "string[]", indexed: false }],
    },
    {
        name: "MaxResponseAgeUpdated",
        type: "event",
        inputs: [
            { name: "oldAge", type: "uint256", indexed: false },
            { name: "newAge", type: "uint256", indexed: false },
        ],
    },
    {
        name: "AdminTransferred",
        type: "event",
        inputs: [
            { name: "oldAdmin", type: "address", indexed: true },
            { name: "newAdmin", type: "address", indexed: true },
        ],
    },
    // Errors
    {
        name: "OffchainLookup",
        type: "error",
        inputs: [
            { name: "sender", type: "address" },
            { name: "urls", type: "string[]" },
            { name: "callData", type: "bytes" },
            { name: "callbackFunction", type: "bytes4" },
            { name: "extraData", type: "bytes" },
        ],
    },
    {
        name: "InvalidSignature",
        type: "error",
        inputs: [],
    },
    {
        name: "ResponseExpired",
        type: "error",
        inputs: [],
    },
    {
        name: "NotAdmin",
        type: "error",
        inputs: [],
    },
];
//# sourceMappingURL=index.js.map