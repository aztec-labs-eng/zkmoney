/**
 * The Node entry: what `@obsidion/invoice-prover` imports to prove the same leaves and lanes the
 * proving document proves, through the same pipeline over the Node port. Nothing here is bundled
 * into the extension.
 */

export {
  createNodePort,
  CIRCUITS_DIR,
  missingCircuits,
  type NodePortOptions,
} from "./tree/nodePort"
export {
  leafCount,
  proveInvoice,
  type InvoiceProgress,
  type InvoiceProof,
  type InvoiceProofOptions,
} from "./pipeline"
export { STAGES, type ProveStage } from "./offscreen/protocol"
export type {
  CircuitId,
  InputMap,
  ProvedCircuit,
  ProveHooks,
  ProvingPort,
  VerificationKey,
} from "./tree/port"
export type {
  RemoteInvoiceJob,
  RemoteInvoiceRequest,
  RemoteInvoiceStatus,
  RemoteInvoiceStage,
} from "./remote"
