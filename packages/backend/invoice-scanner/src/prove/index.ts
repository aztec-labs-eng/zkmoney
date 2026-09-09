/** The proving lane's public surface, so a composition root needs one import. */
export { createProverClient, ProveFailure } from "./proverClient.js"
export type {
  ProofResponse,
  ProveAnchors,
  ProverClient,
  ProverClientOptions,
} from "./proverClient.js"
export { candidateAnchors } from "./anchors.js"
export { messageForProving } from "./message.js"
export type { ProvableMessage, RawMessageSource } from "./message.js"
export { proofReference, provenTotal } from "./publicInputs.js"
export { createProofRunner, jsonProofReporter, memoryProofHolder } from "./runner.js"
export type {
  HeldProof,
  ProofHolder,
  ProofJobStore,
  ProofRunner,
  ProofRunnerDeps,
  ProofRunnerEvent,
} from "./runner.js"
