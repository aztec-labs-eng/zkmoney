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
  {
    name: "initRecipientHash",
    type: "function",
    inputs: [
      { name: "_recipient", type: "bytes32" },
      { name: "_derivationIndex", type: "uint64" },
      { name: "_portal", type: "address" },
      { name: "_token", type: "address" },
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
] as const;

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
] as const;

// Type exports
export type BridgePolicyContract = typeof BridgePolicyAbi;
export type ObsidionTokenPortalContract = typeof ObsidionTokenPortalAbi;
