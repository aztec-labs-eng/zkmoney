/**
 * Build one zkJWT fixture per aztec pin from a single logical input.
 *
 * Pin must be the *only* difference between the two fixtures, so the JWT, caller, and `iat`
 * are chosen once here and the same Prover.toml bytes are fed to both builds. A random
 * preimage or wall-clock `iat` per build would leave two variables moving at once.
 *
 * `iat` comes from chain time, not the wall clock: PaylinkEmail rejects JWTs older than
 * IAT_ALLOWED_DELAY measured against the chain, and sandbox time can drift from the host.
 *
 * Both circuit directories are *tracked* paths that `git checkout` overwrites, so each pin's
 * outputs are copied into its own record directory the moment they exist — see
 * scripts/jwt/generate-zkjwt-proof-at-pin.mjs.
 *
 * Run with tsx from packages/sdk:
 *   pnpm exec tsx test/utils/toolchainFixtures.ts --pin 5.2.0 --out <dir>
 */

import { execFileSync } from "child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs"
import { dirname, join, resolve } from "path"
import { fileURLToPath } from "url"
import { createHash } from "crypto"

import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"

import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { SANDBOX_URL, SENDER_ACCOUNT_INDEX } from "./constants"
import { buildJwtInputForCaller } from "./generateZkJwtFixture"
import { writeZkJwtProverToml } from "./zkjwtProverToml"
import { restoreFetch } from "./customizableFetchInterceptor"

const __dirname = dirname(fileURLToPath(import.meta.url))
const SDK_ROOT = resolve(__dirname, "../..")
const CIRCUIT_DIR = resolve(SDK_ROOT, "../contracts/circuits/zkJWT")
const PIN_SCRIPT = resolve(SDK_ROOT, "scripts/jwt/generate-zkjwt-proof-at-pin.mjs")
const RECORDS_DIR = resolve(SDK_ROOT, "test/fixtures/toolchain/records")
/** Where the shared input lives — outside every checkout-controlled path. */
const INPUT_PATH = join(RECORDS_DIR, "logical-input.json")

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`)
  if (i === -1) {
    if (fallback !== undefined) return fallback
    throw new Error(`missing required --${name}`)
  }
  return process.argv[i + 1]!
}

/**
 * Caller address and chain time, without deploying anything.
 *
 * Deliberately not `setupTest()`: that publishes the standard contracts and sends a tx, which
 * U1 has no need for and which fails on a still-settling sandbox. Schnorr account addresses
 * are derived locally, so no tx is required to learn the recipient.
 */
async function chainContext(): Promise<{ caller: string; iat: number }> {
  const node = createAztecNodeClient(SANDBOX_URL)
  const blockNumber = await node.getBlockNumber()
  const block = await node.getBlock(blockNumber)
  if (!block) throw new Error(`sandbox returned no block at height ${blockNumber}`)
  const iat = Number(block.header.globalVariables.timestamp)

  const wallet = await ObsidionWalletTest.create(node)
  const accountsData = await getInitialTestAccountsData()
  const data = accountsData[SENDER_ACCOUNT_INDEX]
  if (!data) throw new Error(`no test account data at index ${SENDER_ACCOUNT_INDEX}`)
  const manager = await wallet.createSchnorrAccount(
    data.secret,
    data.salt,
    data.signingKey,
    data.type,
  )
  const caller = (await manager.getCompleteAddress()).address.toString()
  return { caller, iat }
}

/**
 * Choose the JWT, caller and `iat` once and persist them. Re-running reuses the stored
 * input so a second pin build cannot silently drift onto a fresh JWT.
 */
async function loadOrCreateLogicalInput() {
  mkdirSync(RECORDS_DIR, { recursive: true })
  if (existsSync(INPUT_PATH)) {
    const stored = JSON.parse(readFileSync(INPUT_PATH, "utf-8"))
    console.log(`[input] reusing ${INPUT_PATH} (caller=${stored.caller} iat=${stored.iat})`)
    return stored
  }

  const { caller, iat } = await chainContext()
  const input = await buildJwtInputForCaller(caller, iat)
  restoreFetch()

  const record = { caller, iat, input: JSON.parse(JSON.stringify(input, bigintReplacer)) }
  writeFileSync(INPUT_PATH, JSON.stringify(record, null, 2))
  console.log(`[input] created ${INPUT_PATH} (caller=${caller} iat=${iat})`)
  return record
}

function bigintReplacer(_key: string, value: unknown) {
  return typeof value === "bigint" ? value.toString() : value
}

/** JwtInput carries bigints that JSON round-tripping turns into strings; restore them. */
function reviveInput(raw: Record<string, unknown>) {
  return {
    ...raw,
    nonce_preimage: BigInt(raw.nonce_preimage as string),
  } as Parameters<typeof writeZkJwtProverToml>[1]
}

async function main() {
  const pin = arg("pin")
  const outDir = resolve(arg("out", join(RECORDS_DIR, `fixture-${pin}`)))

  const { caller, iat, input } = await loadOrCreateLogicalInput()

  // The identical Prover.toml bytes go to both pins. A `git checkout` of the circuit
  // directory restores the *committed* Prover.toml, so this must be rewritten after every
  // checkout and before every compile.
  writeZkJwtProverToml(join(CIRCUIT_DIR, "Prover.toml"), reviveInput(input), caller)
  const tomlSha = createHash("sha256")
    .update(readFileSync(join(CIRCUIT_DIR, "Prover.toml")))
    .digest("hex")
  console.log(`[input] Prover.toml written (sha256=${tomlSha.slice(0, 16)}… caller=${caller} iat=${iat})`)

  execFileSync(
    "node",
    [PIN_SCRIPT, "--aztec-version", pin, "--circuit-dir", CIRCUIT_DIR, "--out", outDir],
    { stdio: "inherit", timeout: 1_800_000 },
  )

  const provenance = JSON.parse(readFileSync(join(outDir, "provenance.json"), "utf-8"))
  if (provenance.prover_toml_sha256 !== tomlSha) {
    throw new Error(
      `pin ${pin} proved a different Prover.toml than was written ` +
        `(${provenance.prover_toml_sha256} != ${tomlSha}) — the checkout clobbered the input`,
    )
  }
  if (provenance.public_inputs[0] !== caller) {
    throw new Error(
      `pin ${pin} fixture is bound to ${provenance.public_inputs[0]}, expected caller ${caller}`,
    )
  }
  console.log(`[pin ${pin}] fixture OK — caller and Prover.toml both match the shared input`)
}

// Not top-level await: test/utils/email.ts uses CommonJS `__dirname`, and a top-level await
// here leaves tsx unable to decide the module format (ERR_AMBIGUOUS_MODULE_SYNTAX).
main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
