// Re-export everything from @obsidion/contracts so existing consumers don't break
export * from "@obsidion/contracts"

// Canonical stealth-deposit derivation from @obsidion/l1-bridge, surfaced through
// the SDK so front-core can derive client-side addresses without taking a direct
// l1-bridge dependency (front-core already depends on the SDK).
export {
  deriveStealthDepositAddress,
  StealthDepositBytecode,
  type StealthDepositDerivationInput,
  type StealthDepositDerivation,
} from "@obsidion/l1-bridge"

// SDK-specific exports
export * from "./email/index.js"
export * from "./feePaymentMethod/index.js"
export * from "./identity/index.js"
export * from "./obsidion/index.js"
export * from "./services/index.js"
export * from "./twitter/att_verifier_parsing/src/index.js"
export * from "./utils/index.js"
export * from "./xmtp/index.js"
