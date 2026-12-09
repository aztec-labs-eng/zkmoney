/**
 * Regenerate the zkJWT fixture bound to a specific caller address.
 *
 * Pipeline:
 *   1. Build a Google-shaped JWT whose nonce = poseidon2(preimage, caller) using
 *      the repo's mocked JWKS (test/fixtures/jwks.json).
 *   2. Run it through `prepareJwtFromProvider` to produce a JwtInput.
 *   3. Solve the witness with noir_js over the pinned zkJWT artifact, and prove with
 *      bb.js UltraHonkBackend. Nothing is compiled.
 *   4. Pack {proof, public_inputs, vk_base64} into a fixture object.
 *
 * A test proves for its own caller as it runs: the proof stays in this process's memory, so no test writes anything
 * another reads.
 *
 * The helper installs a global fetch interceptor (setupJwtMocking) so that
 * PublicKeyRegistry resolves to the test JWKS — the same JWKS callers can then
 * register against the on-chain OidcKeyRegistry. Callers are responsible for
 * calling restoreFetch() in afterAll.
 */

import { readFileSync } from "fs"
import { createHash } from "crypto"
import { resolve, dirname } from "path"
import { fileURLToPath } from "url"
import { Barretenberg, UltraHonkBackend } from "@aztec-foundation/bb.js"
import { Noir } from "@aztec-foundation/noir-noir_js"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  computeNonce,
  prepareJwtFromProvider,
  zkJwtInputMap,
  type JwtInput,
} from "../../../src/email/utils.js"
import { PublicKeyRegistry } from "../../../src/email/PublicKeyRegistry.js"
import { createJwtPayload, setupJwtMocking } from "./email.js"
import type { ZkJwtFixture } from "./zkJwtFixtureHelpers.js"

const __dirname = dirname(fileURLToPath(import.meta.url))
const SDK_ROOT = resolve(__dirname, "../../..")
/** Extracted from `packages/contracts/pinned/` by `pnpm build-contracts`. */
const CIRCUIT_PATH = resolve(SDK_ROOT, "../contracts/src/artifacts/target/zkJWT/zkJWT.json")
/** bb.js has hung in `Barretenberg.new` and `getVerificationKey`; a hung prove fails the test. */
const PROVE_TIMEOUT_MS = 10 * 60_000

function normalizeCaller(callerHex: string): string {
  // Canonicalise to 0x-prefixed 64-char lowercase so string compare is meaningful.
  return Fr.fromHexString(callerHex).toString()
}

/** The default `iat`: the start of today (UTC), well inside PaylinkEmail's freshness gate, so a day's proofs repeat. */
const todaysIat = () => Math.floor(Date.now() / 86_400_000) * 86_400

/** A proof's inputs, from which its nonce preimage derives: the same caller and iat give the same proof. */
const proofKey = (callerHex: string, iat: number) =>
  createHash("sha256")
    .update(`zkjwt:${normalizeCaller(callerHex)}:${iat}`)
    .digest()

/** This process's proofs by caller and iat, so a file claiming twice for one caller proves once. */
const proofs = new Map<string, Promise<ZkJwtFixture>>()

async function buildJwtInputForCaller(callerHex: string, iatSeconds: number): Promise<JwtInput> {
  const callerBigInt = BigInt(callerHex)
  // Derived from the inputs rather than random, so the same caller and iat give the same proof.
  const preimage = BigInt(`0x${proofKey(callerHex, iatSeconds).toString("hex")}`) % Fr.MODULUS
  const nonce = computeNonce(preimage, callerBigInt)

  const payload = createJwtPayload(undefined, nonce, {
    iat: iatSeconds,
  })
  // setupJwtMocking installs a global fetch interceptor for Google + Apple certs
  // using the repo's local JWKS fixture. Leaving it in place matches the existing
  // test flow (pkr.getPublicKeys() in beforeAll resolves to the same mocked keys).
  const { jwt } = setupJwtMocking(payload)

  const pkr = new PublicKeyRegistry()
  const { input } = await prepareJwtFromProvider(jwt, preimage, pkr, "google")
  return input
}

/**
 * Prove the zkJWT circuit for `callerHex` and pack proof/public_inputs/vk into
 * a fixture object.
 *
 * @param iatSeconds  JWT `iat` to embed (defaults to the start of today, UTC). Backdate
 *                    it past PaylinkEmail's IAT_ALLOWED_DELAY to exercise the claim
 *                    freshness gate.
 */
export async function generateZkJwtFixtureForCaller(
  callerHex: string,
  { iatSeconds }: { iatSeconds?: number } = {},
): Promise<ZkJwtFixture> {
  const iat = iatSeconds ?? todaysIat()
  const key = `${normalizeCaller(callerHex)}:${iat}`
  if (!proofs.has(key)) proofs.set(key, proveWithDeadline(callerHex, iat))
  return proofs.get(key)!
}

async function proveWithDeadline(callerHex: string, iat: number): Promise<ZkJwtFixture> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`zkJWT fixture proving took over ${PROVE_TIMEOUT_MS / 60_000} min`)),
      PROVE_TIMEOUT_MS,
    )
  })
  try {
    return await Promise.race([prove(callerHex, iat), deadline])
  } finally {
    clearTimeout(timer)
  }
}

async function prove(callerHex: string, iat: number): Promise<ZkJwtFixture> {
  const input = await buildJwtInputForCaller(callerHex, iat)
  const circuit = JSON.parse(readFileSync(CIRCUIT_PATH, "utf-8")) as ConstructorParameters<
    typeof Noir
  >[0]
  const { witness } = await new Noir(circuit).execute(zkJwtInputMap(input, callerHex))

  // The settings PaylinkEmail's `verify_proof_with_type` expects.
  const target = { verifierTarget: "noir-recursive" } as const
  const api = await Barretenberg.new({})
  let proof: Uint8Array, publicInputs: string[], vkBytes: Uint8Array
  try {
    const backend = new UltraHonkBackend(circuit.bytecode, api)
    vkBytes = await backend.getVerificationKey(target)
    ;({ proof, publicInputs } = await backend.generateProof(witness, target))
    if (!(await backend.verifyProof({ proof, publicInputs }, target)))
      throw new Error("zkJWT fixture proof did not verify")
  } finally {
    await api.destroy()
  }

  return {
    proof: Array.from(
      { length: proof.length / 32 },
      (_, i) => "0x" + Buffer.from(proof.subarray(i * 32, (i + 1) * 32)).toString("hex"),
    ),
    public_inputs: publicInputs,
    vk_base64: Buffer.from(vkBytes).toString("base64"),
  }
}
