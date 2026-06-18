/**
 * Paylink freshness drift guard. Three checks over the paylink recompile
 * pipeline (Noir source → compiled artifacts → core constants → address
 * registry → live oxide manifest):
 *
 *   A. The one hardcoded address in the paylink Noir sources — TOKEN_ADDRESS
 *      in libs/paylink_note — matches the assertedToken testnet slot in
 *      address-registry/deployed-contracts.json. (The OIDC key registry and
 *      the zkJWT vkey hash used to be baked globals here too, but are now
 *      per-deposit note bindings — read from the note at claim, not embedded
 *      in the bytecode — so they no longer move any class id and sit outside
 *      this guard's scope.)
 *   C. Class ids recomputed from the locally built paylink artifacts match
 *      EXPECTED_PAYLINK_CLASS_IDS in @obsidion/core/constants. Artifacts
 *      under packages/contracts/src/artifacts/target/ are BUILD OUTPUTS
 *      (gitignored), so C is meaningful only where a contracts build has
 *      run — locally, or right after a recompile. In a clean checkout with
 *      zero artifacts, C is skipped with a loud notice; PARTIAL artifact
 *      presence is still drift (a half-built target dir is never right).
 *   B. (--oxide-manifest) The registry's assertedToken testnet address
 *      matches `l2Token` for the pinned stream in the live oxide manifest.
 *
 * Default mode runs A + C (repo-internal, deterministic). In CI, A and B
 * are the enforceable invariants (both sides committed/fetchable); C
 * self-skips on the clean checkout. `--oxide-manifest` runs B only
 * (network fetch — scheduled job).
 *
 * Guarantee scope: address/constants freshness ONLY. A non-address Noir
 * source edit without an artifact rebuild passes A + C by design (artifacts
 * and constants stay mutually consistent while both are stale vs source);
 * closing that requires compile-in-CI.
 *
 * Run from packages/backend:
 *   pnpm exec tsx scripts/check-paylink-freshness.ts [--oxide-manifest]
 */
import { readFileSync, existsSync } from "fs"
import { resolve } from "path"
import { fileURLToPath, pathToFileURL } from "url"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { Fr } from "@aztec/aztec.js/fields"
// Core constants is a leaf module (type-only @aztec imports), so importing
// the TS source directly works under tsx without building any package —
// required in CI, where no workspace dist/ exists after a bare install.
import {
  CONTRACT_SERVICE_VERSION,
  EXPECTED_PAYLINK_CLASS_IDS,
  Network,
  OXIDE_ENV_PROFILES,
  ZKJWT_VKEY_HASH,
} from "../../core/src/constants/index.js"

const repoRoot = resolve(fileURLToPath(import.meta.url), "../../../../")

const RECOMPILE_FIX =
  "cd packages/backend && pnpm run:deploy:testnet --version " +
  `${CONTRACT_SERVICE_VERSION} --recompilePaylinks`

// Remediation for manifest drift is the full chain — syncing only the
// registry JSON would immediately turn Check A red, because TOKEN_ADDRESS in
// paylink_note still embeds the old value.
const MANIFEST_FIX =
  "1. cd packages/backend/address-registry && pnpm sync\n" +
  `  2. ${RECOMPILE_FIX}\n` +
  "  3. Commit registry + patched Noir sources + regenerated artifacts/constants together."

/** Mirrors the four-entry table in deploy.ts (CONTRACT_DIR_TO_NAME /
 *  refreshPaylinkClassIdSnapshot). Enumerated in full on purpose — the
 *  paylinkZKPName casing bug class came from lazy name derivation. */
export const PAYLINK_ARTIFACTS: Array<{ dir: string; pascal: string; key: string }> = [
  { dir: "paylink_email", pascal: "PaylinkEmail", key: "paylinkEmail" },
  { dir: "paylink_direct", pascal: "PaylinkDirect", key: "paylinkDirect" },
  { dir: "paylink_twitter", pascal: "PaylinkTwitter", key: "paylinkTwitter" },
  { dir: "paylink_zkp_name", pascal: "PaylinkZKPName", key: "paylinkZKPName" },
]

/** Extraction pattern mirrors the patch regex in deploy.ts
 *  (`patchAndCompilePaylinks.patchAddress`), capturing the hex literal.
 *  TOKEN_ADDRESS is the only address still baked into a paylink artifact. */
export const TOKEN_ADDRESS_PATTERN =
  /pub global TOKEN_ADDRESS: AztecAddress = AztecAddress::from_field\(\s*(0x[0-9a-fA-F]+)\s*,?\s*\)/

export class DriftError extends Error {}

/** Reject malformed values BEFORE any comparison — a malformed value is its
 *  own loud failure, never a comparison input. Strict 64-nibble form, matching
 *  the L2_ADDRESS validation in OxideEnvRegistryClient / sync-from-oxide:
 *  every producer in this pipeline (registry sync, deploy patcher,
 *  Fr.toString class ids, manifest) emits full-width addresses, so anything
 *  shorter is malformed input, not a candidate for comparison. */
export function assertHexAddress(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new DriftError(
      `${label} is not a 0x-prefixed 64-nibble hex address (got ${JSON.stringify(value)})`,
    )
  }
  return value
}

/** Field-element equality: case-insensitive, leading-zero tolerant. */
export function sameAddress(a: string, b: string): boolean {
  try {
    return BigInt(a) === BigInt(b)
  } catch {
    throw new DriftError(`sameAddress: invalid hex input — "${a}" / "${b}"`)
  }
}

export function extractAddress(source: string, pattern: RegExp, label: string): string {
  // Require exactly one match. A second match (e.g. a commented-out old
  // declaration) is the correlated-false-green vector: deploy.ts's patcher
  // replaces only the first occurrence, so patcher and checker could both
  // operate on the wrong one while the compiled bytecode embeds the other.
  const globalFlags = pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g"
  const matches = [...source.matchAll(new RegExp(pattern, globalFlags))]
  if (matches.length === 0) {
    throw new DriftError(
      `Could not find ${label} declaration. Expected pattern: ${pattern}. ` +
        "Did the Noir source format change? Update the pattern here AND in deploy.ts.",
    )
  }
  if (matches.length > 1) {
    throw new DriftError(
      `Found ${matches.length} ${label} declarations — expected exactly one. ` +
        "Remove the duplicate (a commented-out old declaration also matches and " +
        "would desync the patcher in deploy.ts from the compiled bytecode).",
    )
  }
  return assertHexAddress(matches[0][1], label)
}

export function registryAddress(
  registry: Record<string, any>,
  contractName: string,
  label: string,
): string {
  const value = registry?.[CONTRACT_SERVICE_VERSION]?.[contractName]?.address?.[Network.TESTNET]
  return assertHexAddress(value, label)
}

interface Drift {
  check: string
  message: string
  fix: string
}

/** Check A: the hardcoded TOKEN_ADDRESS in paylink_note vs the registry
 *  assertedToken testnet slot. It is the only address still baked into a
 *  paylink artifact, so it is the only one whose drift can move a class id. */
export function checkSourceAddresses(args: {
  tokenSource: string
  registry: Record<string, any>
}): Drift[] {
  const drifts: Drift[] = []
  const pairs = [
    {
      label: "TOKEN_ADDRESS (libs/paylink_note/src/lib.nr)",
      source: extractAddress(args.tokenSource, TOKEN_ADDRESS_PATTERN, "TOKEN_ADDRESS"),
      expected: registryAddress(args.registry, "assertedToken", "registry assertedToken.testnet"),
    },
  ]
  for (const { label, source, expected } of pairs) {
    if (!sameAddress(source, expected)) {
      drifts.push({
        check: "A",
        message: `${label} = ${source} but the registry says ${expected}`,
        fix: RECOMPILE_FIX,
      })
    }
  }
  return drifts
}

/** True when no artifact was found at all (clean checkout — build outputs
 *  are gitignored). Check C is skipped in that case; anything between
 *  zero and all-four present is drift, handled by checkArtifactClassIds. */
export function noArtifactsBuilt(artifactJsonByKey: Record<string, unknown | undefined>): boolean {
  return PAYLINK_ARTIFACTS.every(({ key }) => artifactJsonByKey[key] === undefined)
}

/** Check C: class ids recomputed from locally built artifacts vs the
 *  constants snapshot. Missing artifact (when any exist) or missing
 *  constants key is drift, not skip. */
export async function checkArtifactClassIds(args: {
  artifactJsonByKey: Record<string, unknown | undefined>
  expected: Record<string, string | undefined>
}): Promise<Drift[]> {
  const drifts: Drift[] = []
  for (const { dir, key } of PAYLINK_ARTIFACTS) {
    const artifactJson = args.artifactJsonByKey[key]
    if (artifactJson === undefined) {
      drifts.push({
        check: "C",
        message: `Committed artifact for ${dir} is missing`,
        fix: RECOMPILE_FIX,
      })
      continue
    }
    const expected = args.expected[key]
    if (!expected) {
      drifts.push({
        check: "C",
        message: `EXPECTED_PAYLINK_CLASS_IDS has no entry for ${key}`,
        fix: RECOMPILE_FIX,
      })
      continue
    }
    const artifact = loadContractArtifact(artifactJson as any)
    const contractClass = await getContractClassFromArtifact(artifact)
    const computed = contractClass.id.toString()
    if (!sameAddress(computed, assertHexAddress(expected, `EXPECTED_PAYLINK_CLASS_IDS.${key}`))) {
      drifts.push({
        check: "C",
        message: `${key}: committed artifact computes class id ${computed} but EXPECTED_PAYLINK_CLASS_IDS says ${expected}`,
        fix: RECOMPILE_FIX,
      })
    }
  }
  return drifts
}

/** Check D: ZKJWT_VKEY_HASH constant vs the Poseidon2 hash of the committed
 *  zkJWT verification key. The vkey hash used to be a baked global in
 *  paylink_email (caught by Check C via the class id); post-ULT-79 it is a
 *  per-deposit note binding sourced from this constant, so it no longer moves
 *  any class id. A zkJWT circuit change that regenerates the vk without
 *  refreshing the constant strands every email-paylink deposit on a stale key
 *  (claim fails). Both the constant and circuits/zkJWT/target/vk/vk are
 *  committed, so — unlike Check C — this runs in a clean CI checkout.
 *
 *  Mirrors deploy.ts `refreshZkJwtVkeyHash`: the vk file is the raw
 *  concatenation of 32-byte big-endian field elements (the same array bb
 *  emits as `--output_format json`), and the hash is PLAIN Poseidon2 over
 *  those fields — NOT poseidon2HashWithSeparator, which would prepend the
 *  field count and produce a different value. */
export async function checkVkeyHash(args: {
  vkBuffer: Buffer
  expected: string
}): Promise<Drift[]> {
  const { vkBuffer } = args
  if (vkBuffer.length === 0 || vkBuffer.length % 32 !== 0) {
    // Malformed input is its own loud failure, never a comparison input —
    // same philosophy as assertHexAddress. A non-multiple-of-32 vk means the
    // committed file is not a field-element array at all.
    throw new DriftError(
      `zkJWT vk is ${vkBuffer.length} bytes — expected a non-empty multiple of 32 ` +
        "(concatenated 32-byte big-endian field elements). The committed vk is malformed.",
    )
  }
  const expected = assertHexAddress(args.expected, "ZKJWT_VKEY_HASH")
  const { poseidon2Hash } = await import("@aztec/foundation/crypto/poseidon")
  const fields: Fr[] = []
  for (let i = 0; i < vkBuffer.length; i += 32) {
    fields.push(Fr.fromBuffer(vkBuffer.subarray(i, i + 32)))
  }
  const computed = (await poseidon2Hash(fields)).toString()
  if (!sameAddress(computed, expected)) {
    return [
      {
        check: "D",
        message:
          `ZKJWT_VKEY_HASH = ${expected} but the committed zkJWT vk hashes to ${computed} — ` +
          "the circuit changed and the ZKJWT_VKEY_HASH constant was not refreshed",
        fix: RECOMPILE_FIX,
      },
    ]
  }
  return []
}

/** Check B: registry assertedToken vs the live oxide manifest's `l2Token`
 *  for the pinned stream. Validation mirrors OxideEnvRegistryClient /
 *  sync-from-oxide: a malformed manifest is a loud error, not an inequality. */
export function checkManifestToken(args: {
  manifest: any
  stream: string
  registry: Record<string, any>
}): Drift[] {
  const { manifest, stream } = args
  if (!manifest || typeof manifest !== "object" || manifest.schemaVersion === undefined) {
    throw new DriftError("Oxide manifest is malformed: missing schemaVersion")
  }
  const current = manifest.versions?.[stream]?.current
  if (!current) {
    throw new DriftError(`Oxide manifest has no versions["${stream}"].current entry`)
  }
  // NOTE: `current.token` is the L1 ERC-20; the L2 asserted token is `l2Token`.
  const manifestToken = assertHexAddress(current.l2Token, `manifest ${stream}.current.l2Token`)
  const registryToken = registryAddress(
    args.registry,
    "assertedToken",
    "registry assertedToken.testnet",
  )
  if (!sameAddress(manifestToken, registryToken)) {
    return [
      {
        check: "B",
        message:
          `Oxide manifest ${stream}.current.l2Token = ${manifestToken} but the committed registry ` +
          `says ${registryToken} — oxide redeployed and the repo has not been synced`,
        fix: MANIFEST_FIX,
      },
    ]
  }
  return []
}

/** Three attempts with backoff and a per-attempt timeout. The final failure
 *  message says "unreachable" explicitly so a red scheduled run is triageable
 *  from the log line alone (infra blip vs real drift). */
async function fetchManifestWithRetry(url: string, attempts = 3): Promise<unknown> {
  let lastError: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }
      return await response.json()
    } catch (err) {
      lastError = err
      if (i < attempts - 1) {
        await new Promise((r) => setTimeout(r, 2_000 * (i + 1)))
      }
    }
  }
  throw new DriftError(
    `Oxide manifest unreachable after ${attempts} attempts (${url}): ` +
      `${lastError instanceof Error ? lastError.message : lastError} — ` +
      "likely infra, not drift; retry or check CloudFront",
  )
}

function report(drifts: Drift[]): void {
  if (drifts.length === 0) {
    console.log("✅ paylink freshness checks passed")
    return
  }
  for (const d of drifts) {
    console.error(`❌ [Check ${d.check}] ${d.message}`)
    console.error(`   Fix: ${d.fix}\n`)
  }
  process.exit(1)
}

async function main(): Promise<void> {
  const oxideManifestMode = process.argv.includes("--oxide-manifest")

  const registry = JSON.parse(
    readFileSync(
      resolve(repoRoot, "packages/backend/address-registry/deployed-contracts.json"),
      "utf-8",
    ),
  )

  if (oxideManifestMode) {
    const profile = OXIDE_ENV_PROFILES[Network.TESTNET]
    if (!profile) {
      throw new DriftError("OXIDE_ENV_PROFILES has no testnet entry — nothing to check against")
    }
    // Retry transient fetch failures so an infra blip reads as "manifest
    // unreachable", not a drift-shaped red that trains people to ignore B.
    const manifest = await fetchManifestWithRetry(profile.manifestUrl)
    report(checkManifestToken({ manifest, stream: profile.version, registry }))
    return
  }

  const tokenSource = readFileSync(
    resolve(repoRoot, "packages/contracts/contracts/libs/paylink_note/src/lib.nr"),
    "utf-8",
  )

  // The zkJWT vk is committed (unlike the gitignored paylink artifacts), so a
  // missing file is a broken checkout — a loud error, never a skip.
  const vkPath = resolve(repoRoot, "packages/contracts/circuits/zkJWT/target/vk/vk")
  if (!existsSync(vkPath)) {
    throw new DriftError(
      `zkJWT vk not found at ${vkPath} — it is committed, so a missing file is a broken ` +
        "checkout, not a Check D skip.",
    )
  }
  const vkBuffer = readFileSync(vkPath)

  const artifactJsonByKey: Record<string, unknown | undefined> = {}
  for (const { dir, pascal, key } of PAYLINK_ARTIFACTS) {
    const path = resolve(
      repoRoot,
      `packages/contracts/src/artifacts/target/${dir}/${dir}-${pascal}.json`,
    )
    artifactJsonByKey[key] = existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : undefined
  }

  const drifts = [
    ...checkSourceAddresses({ tokenSource, registry }),
    ...(await checkVkeyHash({ vkBuffer, expected: ZKJWT_VKEY_HASH })),
  ]
  if (noArtifactsBuilt(artifactJsonByKey)) {
    // Build outputs are gitignored — a clean checkout (CI) legitimately has
    // none. Loud notice, never a silent skip; Check A above and Check B in
    // the scheduled job remain the CI-enforceable invariants.
    console.log(
      "ℹ️  Check C skipped: no paylink artifacts built in this checkout " +
        "(packages/contracts/src/artifacts/target/ is a gitignored build output). " +
        "Run `pnpm build-contracts` locally for full coverage.",
    )
  } else {
    drifts.push(
      ...(await checkArtifactClassIds({
        artifactJsonByKey,
        expected: EXPECTED_PAYLINK_CLASS_IDS as Record<string, string | undefined>,
      })),
    )
  }
  report(drifts)
}

// Only run as a CLI — the test file imports the helpers above.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`❌ ${err instanceof Error ? err.message : err}`)
    process.exit(1)
  })
}
