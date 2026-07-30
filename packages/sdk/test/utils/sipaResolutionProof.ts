/**
 * Prove the sipa_user_resolution circuit for arbitrary inputs: write Prover.toml, witness via
 * aztec-nargo, prove via @aztec/bb.js UltraHonk (noir-recursive target — the settings ClaimFPC's
 * `verify_proof_with_type` expects). Same pipeline as the zkJWT fixture generator; mobile would
 * prove through bb-rn instead.
 */

import { execSync } from "child_process"
import { existsSync, readFileSync, writeFileSync } from "fs"
import { dirname, join, resolve } from "path"
import { fileURLToPath } from "url"
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js"
import { Fr } from "@aztec/aztec.js/fields"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import { k1PointLimbs, type SipaK1Point } from "@obsidion/sdk"

const __dirname = dirname(fileURLToPath(import.meta.url))
const CIRCUIT_DIR = resolve(__dirname, "../../../contracts/circuits/sipa_user_resolution")
const NARGO = process.env.NARGO ?? "aztec-nargo"

export const SIPA_RESOLUTION_PROOF_FIELDS = 458
export const SIPA_RESOLUTION_VKEY_FIELDS = 115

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
  timings: { witnessMs: number; vkMs: number; proveMs: number }
}

function hex128(value: bigint): string {
  return "0x" + value.toString(16).padStart(32, "0")
}

function proverToml(inputs: SipaResolutionProofInputs): string {
  const user = k1PointLimbs(inputs.userPublicKey)
  const resolver = k1PointLimbs(inputs.resolverPublicKey)
  const mask = (1n << 128n) - 1n
  return `day = ${inputs.day}
nonce = ${inputs.nonce}

[user_private_key]
scalar_hi = "${hex128(inputs.userPrivateKey >> 128n)}"
scalar_lo = "${hex128(inputs.userPrivateKey & mask)}"

[user_public_key]
xhi = "${hex128(user.xHi.toBigInt())}"
xlo = "${hex128(user.xLo.toBigInt())}"
yhi = "${hex128(user.yHi.toBigInt())}"
ylo = "${hex128(user.yLo.toBigInt())}"

[resolver_public_key]
xhi = "${hex128(resolver.xHi.toBigInt())}"
xlo = "${hex128(resolver.xLo.toBigInt())}"
yhi = "${hex128(resolver.yHi.toBigInt())}"
ylo = "${hex128(resolver.yLo.toBigInt())}"

[user_l2_address]
inner = "${inputs.userL2Address.toString()}"
`
}

export async function generateSipaResolutionProof(
  inputs: SipaResolutionProofInputs,
): Promise<SipaResolutionProof> {
  const bytecodeFile = join(CIRCUIT_DIR, "target/sipa_user_resolution.json")
  if (!existsSync(bytecodeFile)) {
    execSync(`${NARGO} compile`, { cwd: CIRCUIT_DIR, stdio: "inherit", timeout: 600_000 })
  }
  writeFileSync(join(CIRCUIT_DIR, "Prover.toml"), proverToml(inputs))
  const witnessStart = Date.now()
  execSync(`${NARGO} execute`, { cwd: CIRCUIT_DIR, stdio: "inherit", timeout: 600_000 })
  const witnessMs = Date.now() - witnessStart

  const acir = JSON.parse(readFileSync(bytecodeFile, "utf-8")) as { bytecode: string }
  const witness = readFileSync(join(CIRCUIT_DIR, "target/sipa_user_resolution.gz"))

  const api = await Barretenberg.new({})
  try {
    const backend = new UltraHonkBackend(acir.bytecode, api)
    const vkStart = Date.now()
    const vkBytes = await backend.getVerificationKey({ verifierTarget: "noir-recursive" })
    const vkMs = Date.now() - vkStart
    const vkey: Fr[] = []
    for (let i = 0; i < SIPA_RESOLUTION_VKEY_FIELDS; i++) {
      vkey.push(Fr.fromBuffer(Buffer.from(vkBytes.subarray(i * 32, (i + 1) * 32))))
    }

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
      vkey,
      vkeyHash: await poseidon2Hash(vkey),
      publicInputs: publicInputs.map((p) => Fr.fromHexString(p)),
      timings: { witnessMs, vkMs, proveMs },
    }
  } finally {
    await api.destroy().catch(() => {})
  }
}
