/**
 * The one thing the orchestrator needs from a proving system: witnesses in, proofs out.
 *
 * Behind this interface sits bb.js over WASM in a cross-origin-isolated document (`bbPort.ts`).
 * In front of it sits `orchestrate.ts`, which is ordinary TypeScript with no WASM, no workers and
 * no browser in it — so the split, its chaining and its seam rules are testable in Node and
 * measurable in a browser without two implementations of either.
 */

/** The compiled circuits a port proves. The three leaves are one per `invoice_claim::KIND_*`: which
 *  runs is never the prover's choice; the plan decides, and the claim's own `kind` is what the escrow
 *  verifies it against. `inflate` is the attachment lane's proof over one content stream;
 *  `pageFigures` one leaf of a page, `pageNode` two page leaves or nodes folded. The `objects*`
 *  circuits are the objects walk's three leaf kinds and its node; `objects` is its root. */
export type CircuitId =
  | "leaf"
  | "leafFinal"
  | "leafB64"
  | "leafB64Bound"
  | "leafBound"
  | "leafFinalBound"
  | "leafB64BoundV2"
  | "bodyNode"
  | "inflate"
  | "pageFigures"
  | "pageNode"
  | "objectsFile"
  | "objectsXref"
  | "objectsOpen"
  | "objectsVisit"
  | "objectsDraws"
  | "objectsFont"
  | "objectsNode"
  | "objects"

/** Inputs as `abiEncode` takes them: Noir field names, integers as numbers, fields as `0x` hex. */
export type InputMap = Record<string, unknown>

export interface ProvedCircuit {
  /** The circuit's public inputs, in ABI order — the claim's `CLAIM_FIELDS` fields. */
  publicInputs: string[]
  /** The proof as the escrow reads it: `LEAF_PROOF_SIZE` fields, public inputs not among them. */
  proofFields: string[]
  /** Wall time inside the port, split so a slow witness is not read as a slow proof. */
  executeMs: number
  proveMs: number
}

/** What a port says mid-proof. */
export interface ProveHooks {
  /**
   * The circuit's return value, flattened as its public inputs, the moment the witness is solved and
   * before the proof starts. A leaf whose inputs are the previous leaf's outputs can be solved off
   * this while that proof is still running; the proof's own public inputs remain what every seam
   * check reads.
   */
  onSolved?: (publicInputs: string[]) => void
}

export interface VerificationKey {
  /** `VKEY_SIZE` fields, as `invoice_claim::recursion::LeafKeys` takes them. */
  fields: string[]
  /**
   * `invoice_claim::recursion::commit` over those fields, which is what the escrow's proof-tier
   * registry admits.
   *
   * NOT the hash bb reports beside a recursive proof. That one is carried and ignored by the Honk
   * recursion constraint, so admitting it would constrain nothing; the escrow recomputes this one
   * in-circuit from the key it actually verifies against.
   */
  hash: string
}

export interface ProvingPort {
  /** Cached per circuit: computing a VK is as expensive as a small proof. */
  vk(circuit: CircuitId): Promise<VerificationKey>
  prove(circuit: CircuitId, inputs: InputMap, hooks?: ProveHooks): Promise<ProvedCircuit>
  /**
   * Whether a proof holds.
   *
   * Not optional, and not hygiene. A recursive verification inside a circuit does not decide
   * anything at proving time: it reduces the proof to a pairing check and defers it into the
   * verifier's own accumulator. So the escrow would build a transaction over a leaf proof that does
   * not verify, and the lie would surface only when somebody checked the transaction's own proof.
   */
  verify(circuit: CircuitId, proof: ProvedCircuit): Promise<boolean>
  /** Worth calling: a backend holds its CRS and its worker pool until it is gone. */
  dispose(): Promise<void>
}
