/**
 * Contract ABIs for the L1 bridge.
 */

/**
 * Subset of the vendored oxide `TEEPortal` ABI used by the test harness and
 * ABI-parity checks. Full Solidity ABI lives at
 * `vendor/oxide/l1-contracts/out/TEEPortal.sol/TEEPortal.json` after
 * `forge build`; we mirror just the entries we actually call.
 */
export const TEEPortalAbi = [
  // Constants
  {
    name: "CONSTANT_SECRET_HASH",
    type: "function",
    inputs: [],
    outputs: [{ name: "", type: "bytes32" }],
    stateMutability: "view",
  },

  // State views matching `TEEPortal.sol` public immutables / storage slots.
  {
    name: "UNDERLYING",
    type: "function",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
  },
  {
    name: "INBOX",
    type: "function",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
  },
  {
    name: "OUTBOX",
    type: "function",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
  },
  {
    name: "ROLLUP",
    type: "function",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
  },
  {
    name: "REGISTRY",
    type: "function",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
  },
  {
    name: "ROLLUP_VERSION",
    type: "function",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    name: "$l2Portal",
    type: "function",
    inputs: [],
    outputs: [{ name: "", type: "bytes32" }],
    stateMutability: "view",
  },
  {
    name: "$initialized",
    type: "function",
    inputs: [],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
  },
  {
    name: "$frozen",
    type: "function",
    inputs: [],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
  },

  // Lifecycle.
  {
    name: "initialize",
    type: "function",
    inputs: [{ name: "_l2Portal", type: "bytes32" }],
    outputs: [],
    stateMutability: "nonpayable",
  },

  // L1 -> L2 deposit. Matches `ITEEPortal.deposit(bytes32,uint256)`.
  {
    name: "deposit",
    type: "function",
    inputs: [
      { name: "_recipientHash", type: "bytes32" },
      { name: "_amount", type: "uint256" },
    ],
    outputs: [
      { name: "key", type: "bytes32" },
      { name: "index", type: "uint256" },
    ],
    stateMutability: "nonpayable",
  },

  // L2 -> L1 withdrawal. Matches `ITEEPortal.withdraw(WithdrawArgs)`:
  //   WithdrawArgs { WithdrawContent content; uint256 epochNumber; uint256 leafIndex;
  //                  bytes32[] path; uint256 checkpointNumber; bytes32 withdrawalId;
  //                  bytes teeSignature }
  //   WithdrawContent { address recipient; uint256 amount; uint256 processorTip;
  //                     uint256 proverTip; uint256 randomness }
  // `withdrawalId` is the TEE-attested id L1 records to prevent replay; `teeSignature`
  // is the ECDSA over the final digest. The call is driven via oxide's
  // `withdrawPublished`; this hand-written entry mirrors the shape for the typed
  // `getContract` handle and the ABI-parity checks.
  {
    name: "withdraw",
    type: "function",
    inputs: [
      {
        name: "_args",
        type: "tuple",
        components: [
          {
            name: "content",
            type: "tuple",
            components: [
              { name: "recipient", type: "address" },
              { name: "amount", type: "uint256" },
              { name: "processorTip", type: "uint256" },
              { name: "proverTip", type: "uint256" },
              { name: "randomness", type: "uint256" },
            ],
          },
          { name: "epochNumber", type: "uint256" },
          { name: "leafIndex", type: "uint256" },
          { name: "path", type: "bytes32[]" },
          { name: "checkpointNumber", type: "uint256" },
          { name: "withdrawalId", type: "bytes32" },
          { name: "teeSignature", type: "bytes" },
        ],
      },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },

  // TEE signer registration.
  // `approveTeePcr0` is admin-only (owner of the portal); the PCR0 allowlist is
  // append-only. `verifyTeeCACert` is permissionless but cached — the first call
  // walks the cabundle and stages the result; subsequent calls early-exit.
  // `registerTee` consumes a Nitro attestation that binds (tee, pubKeyX, pubKeyY,
  // encPubKeyX, encPubKeyY) to an approved PCR0 and a verified cert chain. On
  // success it emits `TEEAdded` and enqueues an L1->L2 `register_signer` message;
  // the L2 portal consumes that via `consume_signer_registration`.
  {
    name: "approveTeePcr0",
    type: "function",
    inputs: [{ name: "_pcr0Hash", type: "bytes32" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    name: "verifyTeeCACert",
    type: "function",
    inputs: [
      { name: "_caBundle", type: "bytes" },
      { name: "_parentCertHash", type: "bytes32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    // The portal derives the eth address on-chain from `(pubKeyX, pubKeyY)` via
    // keccak; the encryption key is a P-256 `(encPubKeyX, encPubKeyY)` pair.
    name: "registerTee",
    type: "function",
    inputs: [
      { name: "_attestationTbs", type: "bytes" },
      { name: "_signature", type: "bytes" },
      { name: "_teePubKeyX", type: "bytes32" },
      { name: "_teePubKeyY", type: "bytes32" },
      { name: "_encPubKeyX", type: "bytes32" },
      { name: "_encPubKeyY", type: "bytes32" },
    ],
    outputs: [
      { name: "key", type: "bytes32" },
      { name: "index", type: "uint256" },
    ],
    stateMutability: "nonpayable",
  },

  // Events
  {
    name: "Initialized",
    type: "event",
    inputs: [{ name: "l2Portal", type: "bytes32", indexed: false }],
  },
  {
    name: "Deposit",
    type: "event",
    inputs: [
      { name: "recipientHash", type: "bytes32", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
      { name: "key", type: "bytes32", indexed: false },
      { name: "index", type: "uint256", indexed: false },
    ],
  },
  {
    name: "WithdrawFromAztec",
    type: "event",
    inputs: [
      { name: "recipient", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  {
    name: "TEEAdded",
    type: "event",
    inputs: [
      { name: "tee", type: "address", indexed: true },
      { name: "pubKeyX", type: "bytes32", indexed: false },
      { name: "pubKeyY", type: "bytes32", indexed: false },
      { name: "encPubKeyX", type: "bytes32", indexed: false },
      { name: "encPubKeyY", type: "bytes32", indexed: false },
      { name: "messageKey", type: "bytes32", indexed: false },
      { name: "index", type: "uint256", indexed: false },
    ],
  },
  {
    name: "TEEPcr0Approved",
    type: "event",
    inputs: [{ name: "pcr0Hash", type: "bytes32", indexed: true }],
  },
  {
    name: "TEECACertVerified",
    type: "event",
    inputs: [
      { name: "certHash", type: "bytes32", indexed: true },
      { name: "parentCertHash", type: "bytes32", indexed: true },
    ],
  },

  // Errors. Names match oxide's shared `Errors.sol` libraries (the `Lib__Name`
  // convention) so viem decodes a revert by the correct 4-byte selector.
  { name: "TEEPortal__AlreadyInitialized", type: "error", inputs: [] },
  { name: "TEEPortal__Uninitialized", type: "error", inputs: [] },
  { name: "TEEPortal__WithdrawalAlreadyClaimed", type: "error", inputs: [] },
  { name: "TEEPortal__UnregisteredTEE", type: "error", inputs: [] },
  { name: "TEEPortal__FrozenPortal", type: "error", inputs: [] },
  {
    name: "TEERegistration__UnapprovedTEEPcr0",
    type: "error",
    inputs: [{ name: "pcr0Hash", type: "bytes32" }],
  },
  { name: "TEERegistration__AlreadyRegistered", type: "error", inputs: [] },
] as const

// Type exports
export type TEEPortalContract = typeof TEEPortalAbi
