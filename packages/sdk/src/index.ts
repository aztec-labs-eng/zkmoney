// Re-export everything from @obsidion/contracts so existing consumers don't break
export * from "@obsidion/contracts"

// SDK-specific exports
export * from "./oxide/publishDaLogs.js"
export * from "./oxide/publishedWithdrawal.js"
export * from "./oxide/withdrawalFinalization.js"
export * from "./oxide/withdrawFinalizationCall.js"
export * from "./email/index.js"
export * from "./feePaymentMethod/index.js"
export * from "./obsidion/index.js"
export * from "./services/index.js"
export * from "./utils/index.js"
export * from "./xmtp/index.js"
export * from "./node/createNode.js"

// RegistrationRecord + K1PointArg surface from both @obsidion/contracts (core's 7-field
// registration-by-deposit mirror) and services/sipaIntents (oxide's 8-field intent record with
// recipientCommitment). The intent record is canonical; re-export it explicitly to resolve the
// star-export ambiguity.
export type { RegistrationRecord, K1PointArg } from "./services/sipaIntents.js"
