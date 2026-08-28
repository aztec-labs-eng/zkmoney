// Internal-only barrel for SDK-vendored oxide types. NOT re-exported from
// `packages/sdk/src/index.ts` — external consumers go through
// `@oxide/oxide-client` directly. See R1/R2 + the file-level headers on
// the source files for what is vendored vs. re-exported and why.
export type { L2SubmitContext, Operation, SubmitResult } from "./l2_operations.js"

// The collector is upstream verbatim: oxide #555 carries the (typ, serialized
// length) accounting-shape filter, so no local patch is needed.
export {
  collectTokenEffects,
  buildTokenOperation,
  NoteStage,
} from "@oxide/oxide-client/token_operations_collector.js"

export { computeStealthRecipientHash } from "./contentHash.js"

export type {
  CollectedTokenEffects,
  SpendMetadata,
  SpendMetadataResolver,
  DepositSpendMetadata,
  DepositSpendMetadataResolver,
  NullificationEffectData,
  InsertionEffectData,
} from "@oxide/oxide-client/token_operations_collector.js"
