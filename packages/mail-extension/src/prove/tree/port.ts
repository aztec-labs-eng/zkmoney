/**
 * The one thing the orchestrator needs from a proving system: witnesses in, proofs out.
 *
 * Behind this interface sits bb.js over WASM in a cross-origin-isolated document (`bbPort.ts`).
 * In front of it sits `orchestrate.ts`, which is ordinary TypeScript with no WASM, no workers and
 * no browser in it — so the tree's shape, its chaining and its fold rules are testable in Node and
 * measurable in a browser without two implementations of either.
 */

/** The four compiled circuits. Which one runs is never the prover's choice; the plan decides. */
export type CircuitId = "leaf" | "leafFinal" | "node" | "root"

/** Inputs as `abiEncode` takes them: Noir field names, integers as numbers, fields as `0x` hex. */
export type InputMap = Record<string, unknown>

export interface ProvedCircuit {
  /** The circuit's public inputs, in ABI order. For a leaf or node, the claim's 50 fields. */
  publicInputs: string[]
  /** The proof as a parent reads it: `CHILD_PROOF_SIZE` fields, public inputs not among them. */
  proofFields: string[]
  /** Wall time inside the port, split so a slow witness is not read as a slow proof. */
  executeMs: number
  proveMs: number
}

export interface VerificationKey {
  /** `VKEY_SIZE` fields, as `ChildProof.vkey` takes them. */
  fields: string[]
  /** What `ChildProof.vkey_hash` carries and `verify_child` matches against the admitted set. */
  hash: string
}

export interface ProvingPort {
  /** Cached per circuit: computing a VK is as expensive as a small proof. */
  vk(circuit: CircuitId): Promise<VerificationKey>
  prove(circuit: CircuitId, inputs: InputMap): Promise<ProvedCircuit>
  /**
   * Whether a proof holds.
   *
   * Not optional, and not hygiene. A recursive UltraHonk verification inside a circuit does not
   * decide anything at proving time: it reduces the child to a pairing check and defers it into the
   * parent's own accumulator. So a node proves happily over a child proof that does not verify, and
   * the lie only surfaces when somebody checks the parent. Measured: a node given the interior
   * leaf's proof against the FINAL leaf's key produced a proof, and that proof verified false.
   */
  verify(circuit: CircuitId, proof: ProvedCircuit): Promise<boolean>
  /** Worth calling: a backend holds its CRS and its worker pool until it is gone. */
  dispose(): Promise<void>
}
