/**
 * Prove the sipa_user_resolution circuit for arbitrary inputs: witness via noir_js, prove via
 * @aztec/bb.js UltraHonk (noir-recursive target — the settings ClaimFPC's `verify_proof_with_type`
 * expects). Mobile would prove through bb-rn instead.
 *
 * The compiled circuit is consumed as a build output, exactly like a contract artifact:
 * `pnpm build-contracts` runs aztec-nargo over `circuits/` and copies the result into
 * `contracts/src/artifacts/target/`, the directory CI caches on the `.nr` sources and hands to every
 * consumer job. That is what keeps circuit compilation out of the test run — `nargo execute`
 * recompiles on every invocation (~17s of its ~18s), so shelling out to it per proof re-paid for a
 * compile the build had already done.
 *
 * The vkey is the shipped `SIPA_RESOLUTION_VK_BASE64`, the same key production clients send and a
 * deploy pins; `test/services/sipaResolutionVkey.test.ts` guards it against the circuit's committed
 * vk fixture.
 */

import { existsSync, readFileSync } from "fs"
import { dirname, resolve } from "path"
import { fileURLToPath } from "url"
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js"
import { Noir } from "@aztec/noir-noir_js"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import {
  computeSipaResolutionVkeyHash,
  getSipaResolutionVkey,
  k1PointLimbs,
  type SipaK1Point,
} from "@obsidion/sdk"

const __dirname = dirname(fileURLToPath(import.meta.url))
const CIRCUIT = "sipa_user_resolution"
/** The build's central artifact copy, then a bare `aztec-nargo compile` left in the circuit dir. */
const ARTIFACT_PATHS = [
  resolve(__dirname, `../../../contracts/src/artifacts/target/${CIRCUIT}/${CIRCUIT}.json`),
  resolve(__dirname, `../../../contracts/circuits/${CIRCUIT}/target/${CIRCUIT}.json`),
]

export const SIPA_RESOLUTION_PROOF_FIELDS = 458

export interface SipaResolutionProofInputs {
  day: number
  nonce: number
  userPrivateKey: bigint
  userPublicKey: SipaK1Point
  resolverPublicKey: SipaK1Point
  userL2Address: AztecAddress
}

export interface SipaResolutionProof {
  proof: Fr[]
  vkey: Fr[]
  vkeyHash: Fr
  publicInputs: Fr[]
  /** Wall-clock legs of local proof generation. */
  timings: { witnessMs: number; proveMs: number }
}

type CompiledCircuit = ConstructorParameters<typeof Noir>[0]

let compiled: CompiledCircuit | undefined

function loadCircuit(): CompiledCircuit {
  if (!compiled) {
    const path = ARTIFACT_PATHS.find(existsSync)
    if (!path) {
      throw new Error(
        `no compiled ${CIRCUIT} circuit — build it with \`pnpm build-contracts -c ${CIRCUIT}\` ` +
          `(looked in ${ARTIFACT_PATHS.join(", ")})`,
      )
    }
    compiled = JSON.parse(readFileSync(path, "utf-8")) as CompiledCircuit
  }
  return compiled
}

function hex128(value: bigint): string {
  return "0x" + value.toString(16).padStart(32, "0")
}

function pointLimbs(point: SipaK1Point) {
  const limbs = k1PointLimbs(point)
  return {
    xhi: hex128(limbs.xHi.toBigInt()),
    xlo: hex128(limbs.xLo.toBigInt()),
    yhi: hex128(limbs.yHi.toBigInt()),
    ylo: hex128(limbs.yLo.toBigInt()),
  }
}

/** The circuit's `main` parameters, by name. */
function circuitInputs(inputs: SipaResolutionProofInputs) {
  const mask = (1n << 128n) - 1n
  return {
    day: inputs.day,
    nonce: inputs.nonce,
    user_private_key: {
      scalar_hi: hex128(inputs.userPrivateKey >> 128n),
      scalar_lo: hex128(inputs.userPrivateKey & mask),
    },
    user_public_key: pointLimbs(inputs.userPublicKey),
    resolver_public_key: pointLimbs(inputs.resolverPublicKey),
    user_l2_address: { inner: inputs.userL2Address.toString() },
  }
}

export async function generateSipaResolutionProof(
  inputs: SipaResolutionProofInputs,
): Promise<SipaResolutionProof> {
  const circuit = loadCircuit()

  const witnessStart = Date.now()
  const { witness } = await new Noir(circuit).execute(circuitInputs(inputs))
  const witnessMs = Date.now() - witnessStart

  const api = await Barretenberg.new({})
  try {
    const backend = new UltraHonkBackend(circuit.bytecode, api)
    const proveStart = Date.now()
    const { proof, publicInputs } = await backend.generateProof(witness, {
      verifierTarget: "noir-recursive",
    })
    const proveMs = Date.now() - proveStart
    if (proof.length !== SIPA_RESOLUTION_PROOF_FIELDS * 32) {
      throw new Error(`unexpected proof size: ${proof.length / 32} fields`)
    }
    const proofFields: Fr[] = []
    for (let i = 0; i < proof.length; i += 32) {
      proofFields.push(Fr.fromBuffer(Buffer.from(proof.subarray(i, i + 32))))
    }

    return {
      proof: proofFields,
      vkey: getSipaResolutionVkey(),
      vkeyHash: await computeSipaResolutionVkeyHash(),
      publicInputs: publicInputs.map((p) => Fr.fromHexString(p)),
      timings: { witnessMs, proveMs },
    }
  } finally {
    await api.destroy().catch(() => {})
  }
}
