/**
 * Paylink freshness drift guard. Checks over the paylink compile pipeline
 * (Noir source → compiled artifacts → core constants → address registry →
 * live oxide manifest):
 *
 *   C. Class ids recomputed from the locally built paylink artifacts match
 *      EXPECTED_PAYLINK_CLASS_IDS in @obsidion/core/constants. Artifacts
 *      under packages/contracts/src/artifacts/target/ are BUILD OUTPUTS
 *      (gitignored), so C is meaningful only where a contracts build has
 *      run — locally, or right after a recompile. In a clean checkout with
 *      zero artifacts, C is skipped with a loud notice; PARTIAL artifact
 *      presence is still drift (a half-built target dir is never right).
 *   D. ZKJWT_VKEY_HASH constant matches the Poseidon2 hash of the committed
 *      zkJWT verification key (the email deposit binds vkey_hash from this
 *      constant). Both sides are committed, so D runs in a clean checkout.
 *   B. (--oxide-manifest) The registry's assertedToken testnet address
 *      matches `l2Token` for the pinned stream in the live oxide manifest.
 *
 * No paylink address is baked into bytecode — the token, OIDC key registry,
 * and zkJWT vkey hash are all per-deposit note bindings read at claim — so a
 * token redeploy never moves a paylink class id and there is no hardcoded
 * Noir address to check.
 *
 * Default mode runs C + D (repo-internal, deterministic). In a clean CI
 * checkout C self-skips, leaving D as the enforceable repo-internal
 * invariant; B is enforced by the scheduled `--oxide-manifest` job (network
 * fetch).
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
  ZKJWT_VK_BASE64,
} from "../../core/src/constants/index.js"

const repoRoot = resolve(fileURLToPath(import.meta.url), "../../../../")

const RECOMPILE_FIX = "cd packages/backend && pnpm recompile:paylinks"

// The token address is not baked into paylink bytecode (it is a per-deposit
// runtime arg), so a manifest drift is fixed by syncing the registry JSON
// alone — no recompile needed.
const MANIFEST_FIX =
  "1. cd packages/backend/address-registry && pnpm sync\n" + "  2. Commit the updated registry."

/** Mirrors the table in deploy.ts (CONTRACT_DIR_TO_NAME /
 *  refreshPaylinkClassIdSnapshot). Enumerated in full on purpose — deriving the
 *  names from the dirs is how casing bugs get in. */
export const PAYLINK_ARTIFACTS: Array<{ dir: string; pascal: string; key: string }> = [
  { dir: "paylink_email", pascal: "PaylinkEmail", key: "paylinkEmail" },
  { dir: "paylink_direct", pascal: "PaylinkDirect", key: "paylinkDirect" },
  { dir: "paylink_split", pascal: "PaylinkSplit", key: "paylinkSplit" },
  { dir: "paylink_group", pascal: "PaylinkGroup", key: "paylinkGroup" },
]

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
 *  paylink_email (caught by Check C via the class id); it is a
 *  per-deposit note binding sourced from this constant, so it no longer moves
 *  any class id. A zkJWT circuit change that regenerates the vk without
 *  refreshing the constant strands every email-paylink deposit on a stale key (claim fails). Both
 *  the constant and circuits/zkJWT/target/vk/vk are committed, so — unlike Check C — this runs in a
 *  clean CI checkout.
 *
 *  Mirrors deploy.ts `refreshZkJwtVkeyHash`: the vk file is the raw
 *  concatenation of 32-byte big-endian field elements (the same array bb
 *  emits as `--output_format json`), and the hash is PLAIN Poseidon2 over
 *  those fields — NOT poseidon2HashWithSeparator, which would prepend the
 *  field count and produce a different value. */
export async function checkVkeyHash(args: {
  vkBuffer: Buffer
  expected: string
  /** ZKJWT_VK_BASE64 pin; when supplied it must be exactly the vk file's bytes. */
  vkBase64?: string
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
  const drifts: Drift[] = []
  if (!sameAddress(computed, expected)) {
    drifts.push({
      check: "D",
      message:
        `ZKJWT_VKEY_HASH = ${expected} but the committed zkJWT vk hashes to ${computed} — ` +
        "the circuit changed and the ZKJWT_VKEY_HASH constant was not refreshed",
      fix: RECOMPILE_FIX,
    })
  }
  // The pinned vk fields (what claims send on-chain) must be the SAME bytes as the committed
  // file — a refreshed vk with a stale base64 pin fails every email claim on vkey-hash mismatch.
  if (args.vkBase64 !== undefined && args.vkBase64 !== vkBuffer.toString("base64")) {
    drifts.push({
      check: "D",
      message:
        "ZKJWT_VK_BASE64 does not match the committed circuits/zkJWT/target/vk/vk bytes — " +
        "the vk was regenerated without refreshing the constant",
      fix: RECOMPILE_FIX,
    })
  }
  return drifts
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
    ...(await checkVkeyHash({ vkBuffer, expected: ZKJWT_VKEY_HASH, vkBase64: ZKJWT_VK_BASE64 })),
  ]
  if (noArtifactsBuilt(artifactJsonByKey)) {
    // Build outputs are gitignored — a clean checkout (CI) legitimately has
    // none. Loud notice, never a silent skip; Check D above and Check B in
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
