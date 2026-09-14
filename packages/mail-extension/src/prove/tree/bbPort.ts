/**
 * The proving port over bb.js and NoirJS.
 *
 * Where this runs is not negotiable, and it was measured: an extension page and an offscreen
 * document are cross-origin isolated and get every core; a content script has no
 * `SharedArrayBuffer` and gets one; a service worker has no `Worker` at all. So this module is only
 * ever loaded by `src/prove/offscreen/host.ts`, and it says so at the door rather than falling back
 * to a single thread and taking twenty times as long to fail.
 *
 * One `Barretenberg` for the whole run. It holds the CRS and the worker pool, and re-initialising
 * per circuit would re-download 64 MiB and re-spawn the pool between every proof.
 */

import {
  Barretenberg,
  deflattenFields,
  UltraHonkBackend,
  UltraHonkVerifierBackend,
} from "@aztec/bb.js"
import { Noir } from "@aztec/noir-noir_js"
import {
  assertArtifactAgrees,
  assertB64ArtifactAgrees,
  LEAF_PROOF_SIZE,
  LEAF_TARGET,
  SRS_POINTS,
  VKEY_SIZE,
} from "./constants"
import { flattenFields, flattenReturn, keyCommitment } from "./field"
import type { CircuitId, InputMap, ProvedCircuit, ProvingPort, VerificationKey } from "./port"

/** A compiled Noir program, as `nargo` writes it. */
export interface CompiledCircuit {
  bytecode: string
  abi: unknown
  debug_symbols?: string
  file_map?: unknown
}

export type CircuitSource = (circuit: CircuitId) => Promise<CompiledCircuit>

export interface BbPortOptions {
  artifacts: CircuitSource
  /** Defaults to `navigator.hardwareConcurrency`. Only worth setting to measure the effect. */
  threads?: number
  log?: (message: string) => void
}

/** What the environment offers, checked before anything expensive is started. */
export interface ProvingEnvironment {
  crossOriginIsolated: boolean
  hardwareConcurrency: number
  sharedArrayBuffer: boolean
  workers: boolean
}

export function provingEnvironment(): ProvingEnvironment {
  return {
    crossOriginIsolated: typeof crossOriginIsolated !== "undefined" && crossOriginIsolated,
    hardwareConcurrency: globalThis.navigator?.hardwareConcurrency ?? 1,
    sharedArrayBuffer: typeof SharedArrayBuffer !== "undefined",
    workers: typeof Worker !== "undefined",
  }
}

/**
 * Why a document cannot prove here, or null.
 *
 * Named separately from `createBbPort` so a page can say so before it downloads 64 MiB of CRS.
 */
export function provingBlocked(env: ProvingEnvironment = provingEnvironment()): string | null {
  if (!env.workers) return "no Worker — proving cannot run in a service worker"
  if (!env.sharedArrayBuffer || !env.crossOriginIsolated) {
    return "not cross-origin isolated — needs COEP require-corp and COOP same-origin"
  }
  return null
}

export async function createBbPort(options: BbPortOptions): Promise<ProvingPort> {
  const blocked = provingBlocked()
  if (blocked !== null) throw new Error(`cannot prove here: ${blocked}`)
  const log = options.log ?? (() => {})

  const threads = options.threads ?? navigator.hardwareConcurrency
  log(`bb.js: ${threads} threads, ${SRS_POINTS} SRS points`)
  const api = await Barretenberg.new({ threads, srsSize: SRS_POINTS, logger: log }).catch(
    (error: unknown) => {
      // The setup downloads the CRS from bb.js's own CDN. Chrome refuses a cross-origin fetch an
      // extension has no host permission for, and reports it as a bare "Failed to fetch" that
      // names neither the host nor the manifest.
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(
        /fetch/i.test(detail)
          ? `${detail} — the CRS download was refused. Check host_permissions covers bb.js's CRS host.`
          : detail,
      )
    },
  )

  const verifier = new UltraHonkVerifierBackend(api)
  const loaded = new Map<CircuitId, { noir: Noir; backend: UltraHonkBackend; abi: unknown }>()
  const keys = new Map<CircuitId, Promise<VerificationKey>>()
  const keyBytes = new Map<CircuitId, Promise<Uint8Array>>()

  async function load(circuit: CircuitId) {
    const existing = loaded.get(circuit)
    if (existing) return existing
    const artifact = await options.artifacts(circuit)
    const entry = {
      noir: new Noir(artifact as never),
      backend: new UltraHonkBackend(artifact.bytecode, api),
      abi: artifact.abi,
    }
    loaded.set(circuit, entry)
    return entry
  }

  // The mirrored constants against what the compiler emitted, once, before any witness is built.
  // A drifted mirror is otherwise a failed assertion minutes into a proof.
  assertArtifactAgrees((await load("leaf")).abi)
  assertB64ArtifactAgrees((await load("leafB64")).abi)

  // Computing a key costs as much as a small proof, and bb.js recomputes it inside every
  // `verifyProof`, so the bytes are made once per circuit and every verification takes them.
  const bytesOf = (circuit: CircuitId): Promise<Uint8Array> => {
    let pending = keyBytes.get(circuit)
    if (!pending) {
      pending = load(circuit).then(({ backend }) =>
        backend.getVerificationKey({ verifierTarget: LEAF_TARGET }),
      )
      keyBytes.set(circuit, pending)
    }
    return pending
  }

  return {
    vk(circuit) {
      let pending = keys.get(circuit)
      if (!pending) {
        pending = (async () => {
          const started = Date.now()
          const fields = deflattenFields(await bytesOf(circuit))
          if (fields.length !== VKEY_SIZE) {
            throw new Error(`${circuit} vk is ${fields.length} fields, expected ${VKEY_SIZE}`)
          }
          const hash = await keyCommitment(api, fields)
          log(`vk ${circuit}: ${hash} in ${Date.now() - started}ms`)
          return { fields, hash }
        })()
        keys.set(circuit, pending)
      }
      return pending
    },

    async prove(circuit, inputs: InputMap, hooks): Promise<ProvedCircuit> {
      const { noir, backend, abi } = await load(circuit)
      const executeStart = Date.now()
      const { witness, returnValue } = await noir.execute(inputs as never)
      const executeMs = Date.now() - executeStart
      hooks?.onSolved?.(
        flattenReturn(
          (abi as { return_type?: { abi_type: unknown } }).return_type?.abi_type,
          returnValue,
        ),
      )

      const proveStart = Date.now()
      const proof = await backend.generateProof(witness, { verifierTarget: LEAF_TARGET })
      const proveMs = Date.now() - proveStart
      log(`prove ${circuit}: execute ${executeMs}ms, prove ${proveMs}ms`)

      const proofFields = deflattenFields(proof.proof)
      // The escrow's `leaf_proofs` is a fixed-length array, and bb refuses a mismatched pairing with
      // `create_honk_recursion_constraints: ACIR proof size mismatch` from inside it. Saying it here
      // names the circuit that produced the wrong length.
      if (proofFields.length !== LEAF_PROOF_SIZE) {
        throw new Error(
          `${circuit} proof is ${proofFields.length} fields, expected ${LEAF_PROOF_SIZE}`,
        )
      }

      return { publicInputs: proof.publicInputs, proofFields, executeMs, proveMs }
    },

    async verify(circuit, proof) {
      return verifier.verifyProof(
        {
          proof: flattenFields(proof.proofFields),
          publicInputs: proof.publicInputs,
          verificationKey: await bytesOf(circuit),
        },
        { verifierTarget: LEAF_TARGET },
      )
    },

    async dispose() {
      loaded.clear()
      keys.clear()
      keyBytes.clear()
      await api.destroy()
    },
  }
}
