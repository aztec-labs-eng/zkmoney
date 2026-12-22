import { readFileSync, writeFileSync, existsSync } from "fs"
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
const CIRCUIT_PATH = resolve(SDK_ROOT, "../contracts/src/artifacts/target/zkJWT/zkJWT.json")
const FIXTURE_PATH = resolve(__dirname, "../../fixtures/zkjwt/fixture.json")
const ZKJWT_PUBLIC_INPUT_COUNT = 7
const PROVE_TIMEOUT_MS = 10 * 60_000

function normalizeCaller(callerHex: string): string {
  return Fr.fromHexString(callerHex).toString()
}

const todaysIat = () => Math.floor(Date.now() / 86_400_000) * 86_400

const proofKey = (callerHex: string, iat: number) =>
  createHash("sha256")
    .update(`zkjwt:${normalizeCaller(callerHex)}:${iat}`)
    .digest()

const proofs = new Map<string, Promise<ZkJwtFixture>>()

async function buildJwtInputForCaller(callerHex: string, iatSeconds: number): Promise<JwtInput> {
  const callerBigInt = BigInt(callerHex)
  const preimage = BigInt(`0x${proofKey(callerHex, iatSeconds).toString("hex")}`) % Fr.MODULUS
  const nonce = computeNonce(preimage, callerBigInt)

  const payload = createJwtPayload(undefined, nonce, {
    iat: iatSeconds,
  })
  const { jwt } = setupJwtMocking(payload)

  const pkr = new PublicKeyRegistry()
  const { input } = await prepareJwtFromProvider(jwt, preimage, pkr, "google")
  return input
}

export async function generateZkJwtFixtureForCaller(
  callerHex: string,
  opts: { iatSeconds?: number; persist?: boolean } = {},
): Promise<ZkJwtFixture> {
  return proveForCaller(callerHex, opts)
}

async function proveForCaller(
  callerHex: string,
  { iatSeconds, persist = false }: { iatSeconds?: number; persist?: boolean },
): Promise<ZkJwtFixture> {
  const iat = iatSeconds ?? todaysIat()
  const key = `${normalizeCaller(callerHex)}:${iat}`
  if (!proofs.has(key)) proofs.set(key, proveWithDeadline(callerHex, iat))
  const fixture = await proofs.get(key)!
  if (persist) writeFileSync(FIXTURE_PATH, JSON.stringify(fixture, null, 2))
  return fixture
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

export async function regenerateZkJwtFixture(callerHex: string): Promise<ZkJwtFixture> {
  return generateZkJwtFixtureForCaller(callerHex, { persist: true })
}

const FIXTURE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60

export async function ensureZkJwtFixtureForCaller(callerHex: string): Promise<ZkJwtFixture> {
  return ensureUnlocked(callerHex)
}

async function ensureUnlocked(callerHex: string): Promise<ZkJwtFixture> {
  const want = normalizeCaller(callerHex)
  if (existsSync(FIXTURE_PATH)) {
    const existing = JSON.parse(readFileSync(FIXTURE_PATH, "utf-8")) as ZkJwtFixture
    if (existing.public_inputs.length !== ZKJWT_PUBLIC_INPUT_COUNT) {
      console.log(
        `[zkJWT fixture] public input layout changed (have=${existing.public_inputs.length}, want=${ZKJWT_PUBLIC_INPUT_COUNT}); regenerating`,
      )
      return proveForCaller(callerHex, {})
    }
    const have = normalizeCaller(existing.public_inputs[0]!)
    const iat = Number(BigInt(existing.public_inputs[4]!))
    const ageSeconds = Math.floor(Date.now() / 1000) - iat
    if (have === want && ageSeconds < FIXTURE_MAX_AGE_SECONDS) return existing
    if (have !== want) {
      console.log(`[zkJWT fixture] caller mismatch (have=${have}, want=${want}); regenerating`)
    } else {
      console.log(
        `[zkJWT fixture] iat stale (age=${ageSeconds}s >= ${FIXTURE_MAX_AGE_SECONDS}s); regenerating`,
      )
    }
  } else {
    console.log(`[zkJWT fixture] no fixture on disk; generating for ${want}`)
  }
  return proveForCaller(callerHex, {})
}
