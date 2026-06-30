/**
 * Contract ABIs for the L1 bridge
 * These should be generated from compiled contracts, but we define them manually here
 */
import type { Hex } from "viem"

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
] as const

/**
 * Subset of the vendored oxide `TEEPortal` ABI used by the relayer + SweepManager.
 * Full Solidity ABI lives at `vendor/oxide/l1-contracts/out/TEEPortal.sol/TEEPortal.json`
 * after `forge build`; we mirror just the entries we actually call.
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
] as const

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
] as const

/**
 * StealthDeposit creation bytecode, bundled as a constant so the CREATE2 derive
 * path works without `node:fs` (mobile / React Native cannot read the Foundry
 * artifact off disk; Metro mocks `fs`). This is the exact `bytecode.object` from
 * `out/StealthDeposit.sol/StealthDeposit.json`.
 *
 * SINGLE SOURCE OF TRUTH GUARD: `test/bytecode-constant.test.ts` asserts this
 * constant equals the freshly compiled Foundry artifact byte-for-byte. If the
 * contract changes and this constant is not regenerated, that test (and CI)
 * fails — a stale constant would otherwise silently break every derived CREATE2
 * address. To regenerate after a contract change:
 *
 *   forge build && node -e "process.stdout.write(require('./out/StealthDeposit.sol/StealthDeposit.json').bytecode.object)"
 *
 * Node-side callers should keep using `loadStealthDepositBytecode()` (it reads
 * the artifact directly); this constant is for environments without `node:fs`.
 */
export const StealthDepositBytecode =
  "0x60a060405234801561000f575f5ffd5b5060405161063038038061063083398101604081905261002e91610238565b6001600160a01b038381166080526040516370a0823160e01b815230600482015283915f91908316906370a0823190602401602060405180830381865afa15801561007b573d5f5f3e3d5ffd5b505050506040513d601f19601f8201168201806040525081019061009f9190610282565b9050801561012c576100bb6001600160a01b0383168483610137565b604051630ef1370b60e11b815260048101879052602481018290526001600160a01b03841690631de26e169060440160408051808303815f875af1158015610105573d5f5f3e3d5ffd5b505050506040513d601f19601f820116820180604052508101906101299190610299565b50505b5050505050506102bb565b6101438383835f6101bb565b6101b65761015483835f60016101bb565b61018157604051635274afe760e01b81526001600160a01b03841660048201526024015b60405180910390fd5b61018e83838360016101bb565b6101b657604051635274afe760e01b81526001600160a01b0384166004820152602401610178565b505050565b60405163095ea7b360e01b5f8181526001600160a01b038616600452602485905291602083604481808b5af1925060015f51148316610211578383151615610205573d5f823e3d81fd5b5f873b113d1516831692505b60405250949350505050565b80516001600160a01b0381168114610233575f5ffd5b919050565b5f5f5f5f6080858703121561024b575f5ffd5b8451935061025b6020860161021d565b92506102696040860161021d565b91506102776060860161021d565b905092959194509250565b5f60208284031215610292575f5ffd5b5051919050565b5f5f604083850312156102aa575f5ffd5b505080516020909101519092909150565b6080516103436102ed5f395f818160520152818160ae01528181610118015281816101d8015261024901526103435ff3fe608060405234801561000f575f5ffd5b506004361061003f575f3560e01c80630614117a146100435780630cb61f6c1461004d5780635705ae4314610090575b5f5ffd5b61004b6100a3565b005b6100747f000000000000000000000000000000000000000000000000000000000000000081565b6040516001600160a01b03909116815260200160405180910390f35b61004b61009e36600461030e565b6101cd565b336001600160a01b037f000000000000000000000000000000000000000000000000000000000000000016146101155760405162461bcd60e51b81526020600482015260126024820152716f6e6c7920726566756e644164647265737360701b60448201526064015b60405180910390fd5b5f7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b0316476040515f6040518083038185875af1925050503d805f811461017e576040519150601f19603f3d011682016040523d82523d5f602084013e610183565b606091505b50509050806101ca5760405162461bcd60e51b8152602060048201526013602482015272115512081d1c985b9cd9995c8819985a5b1959606a1b604482015260640161010c565b50565b336001600160a01b037f0000000000000000000000000000000000000000000000000000000000000000161461023a5760405162461bcd60e51b81526020600482015260126024820152716f6e6c7920726566756e644164647265737360701b604482015260640161010c565b61026e6001600160a01b0383167f000000000000000000000000000000000000000000000000000000000000000083610272565b5050565b61027f83838360016102ac565b6102a757604051635274afe760e01b81526001600160a01b038416600482015260240161010c565b505050565b60405163a9059cbb60e01b5f8181526001600160a01b038616600452602485905291602083604481808b5af1925060015f511483166103025783831516156102f6573d5f823e3d81fd5b5f873b113d1516831692505b60405250949350505050565b5f5f6040838503121561031f575f5ffd5b82356001600160a01b0381168114610335575f5ffd5b94602093909301359350505056" as Hex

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
] as const

// Type exports
export type BridgePolicyContract = typeof BridgePolicyAbi
export type TEEPortalContract = typeof TEEPortalAbi
export type StealthDepositFactoryContract = typeof StealthDepositFactoryAbi
export type StealthDepositContract = typeof StealthDepositAbi
export type ObsidionStealthResolverContract = typeof ObsidionStealthResolverAbi
