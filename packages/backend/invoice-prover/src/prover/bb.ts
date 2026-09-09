/**
 * Proving through the compiled zkEmail artifact, on the same FFI path the shipped zkJWT prover
 * uses: noir_js for witness generation, bb.js UltraHonk for the proof.
 *
 * The toolchain is loaded by a runtime import rather than declared as a dependency of this package.
 * A prover host installs it; a machine that only builds witnesses does not, and there the service
 * still boots and refuses cleanly instead of failing to start. Every way this can go wrong — no
 * artifact, no toolchain, an artifact whose ABI is not this circuit, a circuit still returning stub
 * values — comes back as a 503 naming which, and never as a proof.
 */

import { readFile } from "node:fs/promises"

import { HttpError } from "../httpError.js"
import { log } from "../logging.js"
import {
  ABI_PARAMETER_NAMES,
  HEADER_MAX_LEN,
  MAX_CANDIDATES,
  SIGNED_MAX_LEN,
} from "../witness/circuit.js"
import type { ProveWitness } from "../witness/build.js"
import type { Proof, Prover } from "./index.js"

interface CompiledCircuit {
  bytecode: string
  abi: { parameters?: { name: string }[] }
}

interface NoirModule {
  Noir: new (circuit: CompiledCircuit) => {
    execute(input: unknown): Promise<{ witness: Uint8Array }>
  }
}

interface BackendModule {
  UltraHonkBackend: new (bytecode: string) => {
    generateProof(
      witness: Uint8Array,
      options?: { verifierTarget?: string },
    ): Promise<{ proof: Uint8Array; publicInputs: string[] }>
    destroy?(): Promise<void>
  }
}

/** Specifiers held in variables: the toolchain is resolved when a prover host has it, not before. */
const NOIR_JS = "@aztec/noir-noir_js"
const BB_JS = "@aztec/bb.js"

async function loadToolchain(): Promise<{ noir: NoirModule; backend: BackendModule }> {
  try {
    const [noir, backend] = await Promise.all([
      import(NOIR_JS) as Promise<NoirModule>,
      import(BB_JS) as Promise<BackendModule>,
    ])
    return { noir, backend }
  } catch {
    throw new HttpError(503, "the proving toolchain is not installed on this host", {
      details: { reason: "toolchain_unavailable" },
    })
  }
}

/** A `BoundedVec<T, MAX>` as noirc_abi reads it: storage padded to MAX, plus the live length. */
function boundedVec(values: (string | number)[], max: number): { storage: string[]; len: string } {
  if (values.length > max) throw new Error(`bounded vec of ${values.length} exceeds ${max}`)
  const storage = Array.from({ length: max }, (_, i) => String(values[i] ?? 0))
  return { storage, len: String(values.length) }
}

const sequence = (s: { index: number; length: number }) => ({
  index: String(s.index),
  length: String(s.length),
})

/** The circuit's `main` parameters as an ABI input map. Field names are the Noir struct's. */
export function inputMap(witness: ProveWitness): Record<string, unknown> {
  const { dkim, body, classify } = witness
  return {
    now: String(witness.now),
    dkim_witness: {
      header: boundedVec([...dkim.header], HEADER_MAX_LEN),
      signature: dkim.signature,
      pubkey: { modulus: dkim.pubkey.modulus, redc: dkim.pubkey.redc },
      dkim_field: sequence(dkim.anchors.dkimField),
      from_field: sequence(dkim.anchors.fromField),
      body_hash_index: String(dkim.anchors.bodyHashIndex),
      sdid: sequence(dkim.anchors.sdid),
      from_domain: sequence(dkim.anchors.fromDomain),
      expiry: String(dkim.anchors.expiry),
    },
    body_witness: {
      prefix_state: body.prefixState.map(String),
      prefix_blocks: String(body.prefixBlocks),
      tail: boundedVec([...body.tail], SIGNED_MAX_LEN),
    },
    classify_witness: {
      candidate_offsets: boundedVec(classify.candidateOffsets, MAX_CANDIDATES),
      weights_hash: `0x${classify.weightsHash.toString(16)}`,
    },
  }
}

const toFields = (proof: Uint8Array): string[] => {
  const fields: string[] = []
  for (let i = 0; i < proof.length; i += 32) {
    fields.push(`0x${Buffer.from(proof.subarray(i, i + 32)).toString("hex")}`)
  }
  return fields
}

/** The circuit's own assert text out of the toolchain's wrapping, or the whole line. */
function assertionIn(message: string): string {
  return /Assertion failed: (.+?)(?:\n|$)/.exec(message)?.[1]?.trim() ?? message.split("\n")[0]!
}

export function bbProver(artifactPath: string, verifierTarget?: string): Prover {
  let loading: Promise<{
    circuit: CompiledCircuit
    noir: NoirModule
    backend: BackendModule
  }> | null = null

  const load = () => {
    loading ??= (async () => {
      const raw = await readFile(artifactPath, "utf8").catch(() => {
        throw new HttpError(503, "the compiled circuit is not on disk", {
          details: { reason: "artifact_missing" },
        })
      })
      const circuit = JSON.parse(raw) as CompiledCircuit
      const names = (circuit.abi?.parameters ?? []).map((p) => p.name)
      if (names.join(",") !== ABI_PARAMETER_NAMES.join(",")) {
        throw new HttpError(503, "the compiled circuit is not zkEmail", {
          details: { reason: "circuit_abi_mismatch" },
        })
      }
      return { circuit, ...(await loadToolchain()) }
    })().catch((err) => {
      loading = null
      throw err
    })
    return loading
  }

  return {
    circuit: artifactPath,
    async prove(witness: ProveWitness): Promise<Proof> {
      const { circuit, noir, backend } = await load()
      const started = Date.now()

      // `invoice_destination::finalize` refuses a body naming neither an IBAN nor a whole UK
      // pair, so one is unprovable. Refusing here costs nothing; letting it through costs a
      // multi-million-gate proof first.
      if (witness.destination === null) {
        throw new HttpError(422, "the signed body names no payout destination", {
          details: { reason: "no_destination_in_signed_body" },
        })
      }

      let solved: Uint8Array
      try {
        solved = (await new noir.Noir(circuit).execute(inputMap(witness))).witness
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        // The skeleton's placeholders assert against a sentinel, so an unfinished lane says so here
        // rather than producing a proof of nothing.
        if (message.includes("is a stub")) {
          throw new HttpError(503, "the compiled circuit is still a skeleton", {
            details: { reason: "circuit_stubbed" },
          })
        }
        // A circuit the toolchain cannot load is the host's problem, not the message's, and 422
        // would tell a payer their invoice is bad for it. This is what a monolithic circuit does:
        // acvm_js runs in wasm32, and zkEmail's bytecode is an order of magnitude past the tree's.
        if (message.includes("Failed to deserialize circuit")) {
          throw new HttpError(503, "the compiled circuit is too large for this prover", {
            details: { reason: "circuit_undeserialisable" },
          })
        }
        // Which assertion refused. A Noir assert message is a compile-time string from the
        // circuit's own source, so it names a constraint and never carries the message's content —
        // and without it every refusal is the same sentence with no way to tell them apart.
        throw new HttpError(422, "the circuit rejected this message", {
          details: { reason: "unsatisfiable_witness", assertion: assertionIn(message) },
        })
      }

      const honk = new backend.UltraHonkBackend(circuit.bytecode)
      try {
        const { proof, publicInputs } = await honk.generateProof(
          solved,
          verifierTarget ? { verifierTarget } : undefined,
        )
        log("proved", { ms: Date.now() - started, publicInputs: publicInputs.length })
        return { proof: toFields(proof), publicInputs }
      } finally {
        await honk.destroy?.().catch(() => {})
      }
    },
  }
}
