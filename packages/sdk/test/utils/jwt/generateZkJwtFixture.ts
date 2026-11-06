/**
 * Regenerate the zkJWT fixture bound to a specific caller address.
 *
 * Pipeline:
 *   1. Build a Google-shaped JWT whose nonce = poseidon2(preimage, caller) using
 *      the repo's mocked JWKS (test/fixtures/jwks.json).
 *   2. Run it through `prepareJwtFromProvider` to produce a JwtInput.
 *   3. Write Prover.toml for circuits/zkJWT and call the prove script
 *      (which uses @aztec-foundation/bb.js UltraHonkBackend).
 *   4. Pack {proof, public_inputs, vk_base64} into a fixture object.
 *
 * A test proves for its own caller as it runs: the proof stays in this process's memory and the work in a temporary
 * directory of its own, so no test writes anything another reads. Only regenerateZkJwtFixture, run by hand, rewrites
 * the committed test/fixtures/zkjwt/fixture.json.
 *
 * The helper installs a global fetch interceptor (setupJwtMocking) so that
 * PublicKeyRegistry resolves to the test JWKS — the same JWKS callers can then
 * register against the on-chain OidcKeyRegistry. Callers are responsible for
 * calling restoreFetch() in afterAll.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, cpSync, rmSync } from "fs"
import { createHash } from "crypto"
import { tmpdir } from "os"
import { resolve, dirname, join } from "path"
import { fileURLToPath } from "url"
import { execSync } from "child_process"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { computeNonce, prepareJwtFromProvider, type JwtInput } from "../../../src/email/utils.js"
import { PublicKeyRegistry } from "../../../src/email/PublicKeyRegistry.js"
import { createJwtPayload, setupJwtMocking } from "./email.js"
import { writeZkJwtProverInputs, writeZkJwtProverToml } from "./zkjwtProverToml.js"
import type { ZkJwtFixture } from "./zkJwtFixtureHelpers.js"

const __dirname = dirname(fileURLToPath(import.meta.url))
const SDK_ROOT = resolve(__dirname, "../../..")
const CIRCUIT_DIR = resolve(SDK_ROOT, "../contracts/circuits/zkJWT")
const FIXTURE_PATH = resolve(__dirname, "../../fixtures/zkjwt/fixture.json")
const COMPILED_ARTIFACT = resolve(SDK_ROOT, "../contracts/src/artifacts/target/zkJWT/zkJWT.json")
const PROVE_SCRIPT = resolve(SDK_ROOT, "scripts/jwt/generate-zkjwt-proof.mjs")
const ZKJWT_PUBLIC_INPUT_COUNT = 7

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
 * @param iatSeconds  JWT `iat` to embed (defaults to now). Backdate it past
 *                    PaylinkEmail's IAT_ALLOWED_DELAY to exercise the claim
 *                    freshness gate.
 * @param persist     When true the fixture is also written to the committed
 *                    fixture.json (regenerateZkJwtFixture, by hand). A test never
 *                    passes it.
 */
export async function generateZkJwtFixtureForCaller(
  callerHex: string,
  opts: { iatSeconds?: number; persist?: boolean } = {},
): Promise<ZkJwtFixture> {
  return proveForCaller(callerHex, opts)
}

/**
 * Where one proof's circuit work happens. With the circuit `pnpm build-contracts` compiled (CI3 restores it from its
 * cache), a temporary directory of its own holding it: the prove script executes it without nargo. Else a copy of the
 * circuit's sources beside the original, where nargo resolves its relative dependencies.
 */
function circuitWorkDir(): string {
  if (existsSync(COMPILED_ARTIFACT)) {
    const dir = mkdtempSync(join(tmpdir(), "obsidion-zkjwt-"))
    mkdirSync(resolve(dir, "target"))
    cpSync(COMPILED_ARTIFACT, resolve(dir, "target/zkJWT.json"))
    return dir
  }
  const dir = `${CIRCUIT_DIR}-run-${process.pid}-${Math.random().toString(16).slice(2, 10)}`
  mkdirSync(resolve(dir, "target"), { recursive: true })
  cpSync(resolve(CIRCUIT_DIR, "Nargo.toml"), resolve(dir, "Nargo.toml"))
  cpSync(resolve(CIRCUIT_DIR, "src"), resolve(dir, "src"), { recursive: true })
  return dir
}

async function proveForCaller(
  callerHex: string,
  { iatSeconds, persist = false }: { iatSeconds?: number; persist?: boolean },
): Promise<ZkJwtFixture> {
  const iat = iatSeconds ?? todaysIat()
  const key = `${normalizeCaller(callerHex)}:${iat}`
  if (!proofs.has(key)) proofs.set(key, prove(callerHex, iat))
  const fixture = await proofs.get(key)!
  if (persist) writeFileSync(FIXTURE_PATH, JSON.stringify(fixture, null, 2))
  return fixture
}

async function prove(callerHex: string, iat: number): Promise<ZkJwtFixture> {
  const input = await buildJwtInputForCaller(callerHex, iat)
  const dir = circuitWorkDir()
  try {
    writeZkJwtProverToml(resolve(dir, "Prover.toml"), input, callerHex)
    writeZkJwtProverInputs(resolve(dir, "Prover.json"), input, callerHex)
    // Use `aztec-nargo` (matches the project's contract-compile toolchain at
    // `noir_version: 1.0.0-beta.21`). Plain `nargo` from ~/.nargo/bin/ may be a
    // mismatched version (e.g. beta.12) and crashes with a Rust stack overflow
    // on the zkJWT circuit.
    execSync(`node ${JSON.stringify(PROVE_SCRIPT)} --prove`, {
      cwd: SDK_ROOT,
      stdio: "inherit",
      timeout: 600_000,
      env: {
        ...process.env,
        NARGO: process.env.NARGO ?? "aztec-nargo",
        ZKJWT_CIRCUIT_DIR: dir,
        ZKJWT_INPUTS: resolve(dir, "Prover.json"),
      },
    })
    const proofJson = JSON.parse(
      readFileSync(resolve(dir, "target/proof/proof.json"), "utf-8"),
    ) as {
      proof: string[]
    }
    const publicInputsJson = JSON.parse(
      readFileSync(resolve(dir, "target/proof/public_inputs.json"), "utf-8"),
    ) as { public_inputs: string[] }
    return {
      proof: proofJson.proof,
      public_inputs: publicInputsJson.public_inputs,
      vk_base64: readFileSync(resolve(dir, "target/vk/vk")).toString("base64"),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Regenerate the committed `test/fixtures/zkjwt/fixture.json` bound to `callerHex`: by hand, never from a test. */
export async function regenerateZkJwtFixture(callerHex: string): Promise<ZkJwtFixture> {
  return generateZkJwtFixtureForCaller(callerHex, { persist: true })
}

// A committed fixture's `iat` (public_inputs[4]) is frozen at generation time.
// PaylinkEmail::claim now rejects proofs whose iat is older than IAT_ALLOWED_DELAY
// (2 weeks), so a stale committed fixture fails every *successful*-claim test.
// Regenerate once the fixture ages past this threshold — kept well under the
// 2-week gate to leave margin for the sandbox clock drift + test-run duration.
const FIXTURE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60

/**
 * Returns a fixture whose `public_inputs[0]` equals `callerHex` AND whose `iat`
 * is fresh enough to pass PaylinkEmail's on-chain freshness gate: the committed
 * fixture when it is one, else a proof made now (proveForCaller).
 */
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
